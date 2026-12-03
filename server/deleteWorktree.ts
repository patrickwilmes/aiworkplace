import fs from 'node:fs';
import { eq } from 'drizzle-orm';
import type { DeleteWorktreeBody, DeleteWorktreePlan, Link } from '../shared/schemas.ts';
import type { AppContext } from './app.ts';
import { factsFor, git, isRemovable, sha256 } from './archive.ts';
import { links, workItems } from './db/schema.ts';
import { listLinks, WorktreeError } from './worktrees.ts';

async function liveLink(ctx: AppContext, linkId: number): Promise<Link> {
  const row = ctx.db.db.select().from(links).where(eq(links.id, linkId)).get();
  if (!row) throw new WorktreeError('not_found', 'Link not found', 404);
  const all = await listLinks(ctx.db, ctx.runner, row.workItemId, { cache: ctx.statusCache, bases: ctx.baseRefs, force: true });
  return all.find((l) => l.id === linkId)!;
}

async function build(ctx: AppContext, linkId: number): Promise<DeleteWorktreePlan> {
  const link = await liveLink(ctx, linkId);
  const f = await factsFor(ctx, link);
  const p = f.plan;
  if (p.kind !== 'worktree') {
    throw new WorktreeError('no_worktree', 'This Link has no live worktree, so there is nothing to delete. Nothing was changed.', 409);
  }
  const blockers = [
    ...p.problems.map((x) => x.replace('if you really want it archived', 'if you really want it deleted')),
    ...(p.dirtyCount > 0 ? [`The worktree has ${p.dirtyCount} uncommitted change${p.dirtyCount === 1 ? '' : 's'}. Commit or discard them first.`] : []),
  ];
  return {
    ...p, blockers,
    steps: [`Remove the worktree ${p.worktreePath} (git worktree remove --force)`],
    notes: [
      `The local branch "${p.branch}" and the remote branch are kept.`,
      ...(p.ignoredEntries.length ? ['Files that git ignores (for example node_modules or .env) are deleted together with the worktree.'] : []),
      'No snapshot is saved.',
    ],
    planHash: sha256(JSON.stringify([linkId, f.signature])),
  };
}

export const buildDeleteWorktreePlan = build;

export async function deleteWorktree(ctx: AppContext, linkId: number, body: DeleteWorktreeBody): Promise<void> {
  const plan = await build(ctx, linkId);
  if (plan.planHash !== body.planHash) {
    throw new WorktreeError('plan_changed', 'The worktree changed since you opened the confirmation screen. Review the updated plan and confirm again. Nothing was changed.', 409);
  }
  if (plan.blockers.length) throw new WorktreeError('cannot_delete', `${plan.blockers.join('\n')}\nNothing was changed.`, 409);
  const wt = plan.worktreePath!;
  if (!(await isRemovable(ctx, plan.repoPath, wt))) {
    throw new WorktreeError('cannot_delete', 'The path is no longer a removable linked worktree. Nothing was changed.', 409);
  }
  const rm = await git(ctx, plan.repoPath, ['worktree', 'remove', '--force', wt]);
  if (rm.exitCode !== 0 || fs.existsSync(wt)) {
    throw new WorktreeError('delete_failed', `Git could not remove the worktree: ${rm.stderr.trim() || 'the folder still exists'}`, 500);
  }
  const now = Date.now();
  ctx.db.db.update(links).set({ worktreePath: null }).where(eq(links.id, linkId)).run();
  const row = ctx.db.db.select().from(links).where(eq(links.id, linkId)).get()!;
  ctx.db.db.update(workItems).set({ updatedAt: now, lastActivityAt: now }).where(eq(workItems.id, row.workItemId)).run();
  ctx.scanner.invalidate();
  ctx.statusCache.invalidate();
}
