import { eq } from 'drizzle-orm';
import type { FastifyInstance, FastifyReply } from 'fastify';
import { CommitBody, StageBody } from '../../shared/schemas.ts';
import { z } from 'zod';
import { CreateMergeRequestBody } from '../../shared/schemas.ts';
import { MergeRequestView, JobLog } from '../../shared/schemas.ts';
import { ForgeCliError } from '../forge.ts';
import { parseMrRef } from '../worktrees.ts';
import { createMergeRequest, mergeRequestDraft, pushBranch } from '../push.ts';
import { getWorkItem } from '../workItems.ts';
import { commit, fileDiff, getChanges, stage, unstage } from '../changes.ts';
import type { AppContext } from '../app.ts';
import { commitDetail, commitLog } from '../commits.ts';
import { links } from '../db/schema.ts';
import { isDirectory } from '../launch.ts';
import { managedMap } from '../repos.ts';
import { listLinks, WorktreeError } from '../worktrees.ts';

export interface ResolvedLink {
  id: number;
  workItemId: number;
  repoPath: string;
  worktreePath: string;
  baseRef: string | null;
}

/** Everything here operates on a stored Link's worktree: the path never comes from the request. */
export async function resolveLink(ctx: AppContext, linkId: number): Promise<ResolvedLink> {
  const row = ctx.db.db.select().from(links).where(eq(links.id, linkId)).get();
  if (!row) throw new WorktreeError('not_found', 'Link not found', 404);
  if (!row.worktreePath || !isDirectory(row.worktreePath)) {
    throw new WorktreeError('worktree_missing', 'This worktree no longer exists on disk.', 409);
  }
  const baseRef = await ctx.baseRefs.resolve(row.repoPath, managedMap(ctx.db).get(row.repoPath)?.baseBranch ?? null);
  return { id: row.id, workItemId: row.workItemId, repoPath: row.repoPath, worktreePath: row.worktreePath, baseRef };
}

export function registerChangesRoutes(app: FastifyInstance, ctx: AppContext): void {
  const linkId = (req: { params: unknown }) => Number((req.params as { linkId: string }).linkId);
  const fail = (reply: FastifyReply, e: unknown) => {
    if (e instanceof WorktreeError) return reply.code(e.status).send({ error: e.code, message: e.message });
    throw e;
  };

  // ---- Commit log (ticket 010) ----
  app.get('/api/links/:linkId/commits', async (req, reply) => {
    try {
      const l = await resolveLink(ctx, linkId(req));
      return await commitLog(ctx.runner, l.worktreePath, l.baseRef);
    } catch (e) {
      return fail(reply, e);
    }
  });
  app.get('/api/links/:linkId/commits/:sha', async (req, reply) => {
    try {
      const l = await resolveLink(ctx, linkId(req));
      return await commitDetail(ctx.runner, l.worktreePath, (req.params as { sha: string }).sha);
    } catch (e) {
      return fail(reply, e);
    }
  });

  // ---- Changes (ticket 009) ----
  /** Anything that edits the worktree must drop cached status and tell open browsers. */
  const touched = (l: ResolvedLink, bumpActivity = false) => {
    ctx.statusCache.invalidate(l.worktreePath);
    if (bumpActivity) {
      const now = Date.now();
      ctx.db.sqlite.prepare('update work_items set updated_at = ?, last_activity_at = ? where id = ?').run(now, now, l.workItemId);
    }
    ctx.hub.publish({ type: 'worktree-status', data: { path: l.worktreePath } });
  };
  const bad = (reply: FastifyReply, e: z.ZodError) => reply.code(400).send({ error: 'invalid_request', message: z.prettifyError(e) });

  app.get('/api/links/:linkId/changes', async (req, reply) => {
    try {
      return await getChanges(ctx.runner, (await resolveLink(ctx, linkId(req))).worktreePath);
    } catch (e) {
      return fail(reply, e);
    }
  });

  // GET /api/links/:id/diff?path=&origPath=&staged=1&untracked=1
  app.get('/api/links/:linkId/diff', async (req, reply) => {
    const q = req.query as { path?: string; origPath?: string; staged?: string; untracked?: string };
    try {
      const l = await resolveLink(ctx, linkId(req));
      const file = await fileDiff(ctx.runner, l.worktreePath, {
        path: q.path ?? '', origPath: q.origPath || null, staged: q.staged === '1', untracked: q.untracked === '1',
      });
      return { file };
    } catch (e) {
      return fail(reply, e);
    }
  });

  for (const [route, fn] of [['stage', stage], ['unstage', unstage]] as const) {
    app.post(`/api/links/:linkId/${route}`, async (req, reply) => {
      const parsed = StageBody.safeParse(req.body);
      if (!parsed.success) return bad(reply, parsed.error);
      try {
        const l = await resolveLink(ctx, linkId(req));
        await fn(ctx.runner, l.worktreePath, parsed.data);
        touched(l);
        return await getChanges(ctx.runner, l.worktreePath);
      } catch (e) {
        return fail(reply, e);
      }
    });
  }

  app.post('/api/links/:linkId/commit', async (req, reply) => {
    const parsed = CommitBody.safeParse(req.body);
    if (!parsed.success) return bad(reply, parsed.error);
    try {
      const l = await resolveLink(ctx, linkId(req));
      await commit(ctx.runner, l.worktreePath, parsed.data);
      touched(l, true);
      return await getChanges(ctx.runner, l.worktreePath);
    } catch (e) {
      return fail(reply, e);
    }
  });

  // ---- Push and Merge Request (ticket 011). Nothing here merges anything. ----
  const linkJson = async (l: ResolvedLink) => {
    const all = await listLinks(ctx.db, ctx.runner, l.workItemId, { cache: ctx.statusCache, bases: ctx.baseRefs, force: true });
    return all.find((x) => x.id === l.id);
  };

  app.post('/api/links/:linkId/push', async (req, reply) => {
    try {
      const l = await resolveLink(ctx, linkId(req));
      await pushBranch(ctx, l);
      touched(l, true);
      return await linkJson(l);
    } catch (e) {
      return fail(reply, e);
    }
  });

  app.get('/api/links/:linkId/merge-request-draft', async (req, reply) => {
    try {
      const l = await resolveLink(ctx, linkId(req));
      return await mergeRequestDraft(ctx, l, getWorkItem(ctx.db, l.workItemId)!);
    } catch (e) {
      return fail(reply, e);
    }
  });

  app.post('/api/links/:linkId/merge-request', async (req, reply) => {
    const parsed = CreateMergeRequestBody.safeParse(req.body);
    if (!parsed.success) return bad(reply, parsed.error);
    try {
      const l = await resolveLink(ctx, linkId(req));
      await createMergeRequest(ctx, l, parsed.data);
      ctx.hub.publish({ type: 'work-items' });
      return reply.code(201).send(await linkJson(l));
    } catch (e) {
      return fail(reply, e);
    }
  });

  // ---- Merge Request and Pipeline view (ticket 012). Read-only. ----
  // Short in-memory cache only: the forge is the source of truth (ADR-0001).
  const MR_TTL = 30_000;
  const mrCache = new Map<number, { at: number; view: MergeRequestView }>();
  const mrTarget = async (id: number) => {
    const row = ctx.db.db.select().from(links).where(eq(links.id, id)).get();
    if (!row) throw new WorktreeError('not_found', 'Link not found', 404);
    const mr = parseMrRef(row.mrRef);
    if (!mr) throw new WorktreeError('no_merge_request', 'No Merge Request has been opened for this branch yet.', 404);
    if (!isDirectory(row.repoPath)) throw new WorktreeError('repo_missing', 'The Repository folder no longer exists.', 409);
    const adapter = mr.forge === 'gitlab' ? ctx.glab : ctx.gh;
    if ((await adapter.version()) === null) throw new WorktreeError('forge_cli_missing', `\`${adapter.cli}\` is not installed. See Setup.`, 503);
    return { row, mr, adapter };
  };
  const forgeFail = (e: unknown) => {
    if (e instanceof ForgeCliError) return new WorktreeError('forge_failed', e.message, 502);
    return e;
  };

  app.get('/api/links/:linkId/merge-request-status', async (req, reply) => {
    const id = linkId(req);
    const refresh = (req.query as { refresh?: string }).refresh;
    try {
      const hit = mrCache.get(id);
      if (!(refresh === '1' || refresh === 'true') && hit && Date.now() - hit.at < MR_TTL) return hit.view;
      const { row, mr, adapter } = await mrTarget(id);
      let snap;
      try {
        snap = await adapter.readMergeRequest(row.repoPath, mr.number);
      } catch (e) {
        throw forgeFail(e);
      }
      const view = MergeRequestView.parse({ ...snap, fetchedAt: Date.now() });
      mrCache.set(id, { at: Date.now(), view });
      return view;
    } catch (e) {
      return fail(reply, e);
    }
  });

  app.get('/api/links/:linkId/jobs/:jobId/log', async (req, reply) => {
    const { jobId } = req.params as { jobId: string };
    if (!/^\d{1,20}$/.test(jobId)) return reply.code(400).send({ error: 'invalid_job', message: 'Not a valid job id.' });
    try {
      const { row, adapter } = await mrTarget(linkId(req));
      try {
        return JobLog.parse({ jobId, ...(await adapter.readJobLog(row.repoPath, jobId)) });
      } catch (e) {
        throw forgeFail(e);
      }
    } catch (e) {
      return fail(reply, e);
    }
  });
}
