import { eq } from 'drizzle-orm';
import type { FastifyInstance, FastifyReply } from 'fastify';
import type { AppContext } from '../app.ts';
import { commitDetail, commitLog } from '../commits.ts';
import { links } from '../db/schema.ts';
import { isDirectory } from '../launch.ts';
import { managedMap } from '../repos.ts';
import { WorktreeError } from '../worktrees.ts';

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
}
