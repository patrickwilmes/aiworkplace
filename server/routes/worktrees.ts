import type { FastifyInstance, FastifyReply } from 'fastify';
import { z } from 'zod';
import { AttachWorktreeBody, CreateWorktreeBody, LaunchBody, LinkList } from '../../shared/schemas.ts';
import type { AppContext } from '../app.ts';
import { ExecError } from '../exec.ts';
import { buildLaunch, isDirectory } from '../launch.ts';
import { links } from '../db/schema.ts';
import { eq } from 'drizzle-orm';
import { getWorkItem } from '../workItems.ts';
import { attachWorktree, createWorktree, deleteLink, listLinks, WorktreeError } from '../worktrees.ts';

export function registerWorktreeRoutes(app: FastifyInstance, ctx: AppContext): void {
  const idOf = (req: { params: unknown }) => Number((req.params as { id: string }).id);
  const notFound = { error: 'not_found', message: 'Work Item not found' };
  const fail = (reply: FastifyReply, e: unknown) => {
    if (e instanceof WorktreeError) return reply.code(e.status).send({ error: e.code, message: e.message });
    throw e;
  };

  app.get('/api/work-items/:id/links', async (req, reply) => {
    if (!getWorkItem(ctx.db, idOf(req))) return reply.code(404).send(notFound);
    return LinkList.parse(await listLinks(ctx.db, ctx.runner, idOf(req)));
  });

  app.post('/api/work-items/:id/worktrees', async (req, reply) => {
    const item = getWorkItem(ctx.db, idOf(req));
    if (!item) return reply.code(404).send(notFound);
    const parsed = CreateWorktreeBody.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: 'invalid_request', message: z.prettifyError(parsed.error) });
    try {
      await createWorktree(ctx.db, ctx.runner, item, parsed.data.repoPath, ctx.config.load().projectsRoot);
    } catch (e) {
      return fail(reply, e);
    }
    ctx.scanner.invalidate();
    ctx.hub.publish({ type: 'work-items' });
    return reply.code(201).send(await listLinks(ctx.db, ctx.runner, item.id));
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
    return reply.code(201).send(await listLinks(ctx.db, ctx.runner, item.id));
  });

  // Removes only the link; the worktree itself is untouched (retiring one is the Archive flow).
  app.delete('/api/links/:linkId', async (req, reply) => {
    if (!deleteLink(ctx.db, Number((req.params as { linkId: string }).linkId))) {
      return reply.code(404).send({ error: 'not_found', message: 'Link not found' });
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
