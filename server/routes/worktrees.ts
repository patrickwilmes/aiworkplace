import type { FastifyInstance, FastifyReply } from 'fastify';
import { z } from 'zod';
import { AttachWorktreeBody, DeleteWorktreeBody, BranchList, CreateWorktreeBody, LaunchBody, Link, LinkList } from '../../shared/schemas.ts';
import type { AppContext } from '../app.ts';
import { ExecError } from '../exec.ts';
import { buildLaunch, isDirectory } from '../launch.ts';
import { links } from '../db/schema.ts';
import { eq } from 'drizzle-orm';
import { buildDeleteWorktreePlan, deleteWorktree } from '../deleteWorktree.ts';
import { getWorkItem } from '../workItems.ts';
import { attachWorktree, createWorktree, deleteLink, listBranches, listLinks, WorktreeError } from '../worktrees.ts';

export function registerWorktreeRoutes(app: FastifyInstance, ctx: AppContext): void {
  const idOf = (req: { params: unknown }) => Number((req.params as { id: string }).id);
  const notFound = { error: 'not_found', message: 'Work Item not found' };
  const fail = (reply: FastifyReply, e: unknown) => {
    if (e instanceof WorktreeError) return reply.code(e.status).send({ error: e.code, message: e.message });
    throw e;
  };

  const links_ = (id: number, force = false) =>
    listLinks(ctx.db, ctx.runner, id, { cache: ctx.statusCache, bases: ctx.baseRefs, force });

  // `?refresh=1` bypasses the short status cache (the manual Refresh button).
  app.get('/api/work-items/:id/links', async (req, reply) => {
    if (!getWorkItem(ctx.db, idOf(req))) return reply.code(404).send(notFound);
    const refresh = (req.query as { refresh?: string }).refresh;
    return LinkList.parse(await links_(idOf(req), refresh === '1' || refresh === 'true'));
  });

  app.get('/api/links/:linkId', async (req, reply) => {
    const row = ctx.db.db.select().from(links).where(eq(links.id, Number((req.params as { linkId: string }).linkId))).get();
    if (!row) return reply.code(404).send({ error: 'not_found', message: 'Link not found' });
    const refresh = (req.query as { refresh?: string }).refresh;
    const all = await links_(row.workItemId, refresh === '1' || refresh === 'true');
    return Link.parse(all.find((l) => l.id === row.id));
  });

  app.get('/api/work-items/:id/branches', async (req, reply) => {
    if (!getWorkItem(ctx.db, idOf(req))) return reply.code(404).send(notFound);
    const { repoPath, fetch } = req.query as { repoPath?: string; fetch?: string };
    if (!repoPath) return reply.code(400).send({ error: 'invalid_request', message: 'repoPath is required' });
    try {
      return BranchList.parse(await listBranches(ctx.db, ctx.runner, idOf(req), repoPath, { fetch: fetch === '1' || fetch === 'true' }));
    } catch (e) {
      return fail(reply, e);
    }
  });

  app.post('/api/work-items/:id/worktrees', async (req, reply) => {
    const item = getWorkItem(ctx.db, idOf(req));
    if (!item) return reply.code(404).send(notFound);
    const parsed = CreateWorktreeBody.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: 'invalid_request', message: z.prettifyError(parsed.error) });
    try {
      await createWorktree(ctx.db, ctx.runner, item, parsed.data.repoPath, ctx.config.load().projectsRoot, parsed.data.branch, parsed.data.existingBranch);
    } catch (e) {
      return fail(reply, e);
    }
    ctx.scanner.invalidate();
    ctx.hub.publish({ type: 'work-items' });
    return reply.code(201).send(await links_(item.id));
  });

  app.post('/api/work-items/:id/links', async (req, reply) => {
    const item = getWorkItem(ctx.db, idOf(req));
    if (!item) return reply.code(404).send(notFound);
    const parsed = AttachWorktreeBody.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: 'invalid_request', message: z.prettifyError(parsed.error) });
    try {
      await attachWorktree(ctx.db, ctx.runner, item, parsed.data.repoPath, parsed.data.worktreePath);
    } catch (e) {
      return fail(reply, e);
    }
    ctx.hub.publish({ type: 'work-items' });
    return reply.code(201).send(await links_(item.id));
  });

  // Removes only the link; the worktree itself is untouched (retiring one is the Archive flow).
  app.delete('/api/links/:linkId', async (req, reply) => {
    if (!deleteLink(ctx.db, Number((req.params as { linkId: string }).linkId))) {
      return reply.code(404).send({ error: 'not_found', message: 'Link not found' });
    }
    ctx.hub.publish({ type: 'work-items' });
    return reply.code(204).send();
  });

  // Delete Worktree: removes one worktree's folder only. Branches, the Link and the Status stay.
  const linkRow = (req: { params: unknown }) =>
    ctx.db.db.select().from(links).where(eq(links.id, Number((req.params as { linkId: string }).linkId))).get();
  const archivedLink = (workItemId: number) => getWorkItem(ctx.db, workItemId)?.status === 'Archived';

  app.get('/api/links/:linkId/delete-worktree-plan', async (req, reply) => {
    const row = linkRow(req);
    if (!row) return reply.code(404).send({ error: 'not_found', message: 'Link not found' });
    if (archivedLink(row.workItemId)) return reply.code(409).send({ error: 'archived', message: 'This Work Item is archived and read-only.' });
    try {
      return await buildDeleteWorktreePlan(ctx, row.id);
    } catch (e) {
      return fail(reply, e);
    }
  });

  app.post('/api/links/:linkId/delete-worktree', async (req, reply) => {
    const row = linkRow(req);
    if (!row) return reply.code(404).send({ error: 'not_found', message: 'Link not found' });
    const parsed = DeleteWorktreeBody.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: 'confirmation_required', message: `Deleting a worktree needs the plan hash. ${z.prettifyError(parsed.error)}` });
    try {
      await deleteWorktree(ctx, row.id, parsed.data);
    } catch (e) {
      return fail(reply, e);
    }
    ctx.hub.publish({ type: 'work-items' });
    return reply.code(204).send();
  });

  // Open a linked worktree in VS Code, a terminal, or Claude Code. The path always comes from the
  // stored Link, never from the request.
  app.post('/api/links/:linkId/open', async (req, reply) => {
    const parsed = LaunchBody.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: 'invalid_request', message: 'target must be vscode, terminal or claude' });
    const link = ctx.db.db.select().from(links).where(eq(links.id, Number((req.params as { linkId: string }).linkId))).get();
    if (!link) return reply.code(404).send({ error: 'not_found', message: 'Link not found' });
    if (!link.worktreePath || !isDirectory(link.worktreePath)) {
      return reply.code(409).send({ error: 'worktree_missing', message: 'This worktree no longer exists on disk.' });
    }
    const [cmd, ...args] = buildLaunch(parsed.data.target, ctx.config.load(), link.worktreePath);
    try {
      await ctx.runner.launch(cmd!, args, { cwd: link.worktreePath });
    } catch (e) {
      if (e instanceof ExecError && e.kind === 'spawn') {
        const fix = parsed.data.target === 'vscode' ? 'Install the `code` command (see Setup).' : 'Check the launch command in Settings.';
        return reply.code(503).send({ error: 'launch_failed', message: `Could not start \`${cmd}\`. ${fix}` });
      }
      throw e;
    }
    return reply.code(204).send();
  });
}
