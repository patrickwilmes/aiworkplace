import { eq } from 'drizzle-orm';
import type { EndPlan, EndPlanItem, EndSprintBody } from '../shared/schemas.ts';
import type { AppContext } from './app.ts';
import { archiveWorkItem, buildPlan, sha256 } from './archive.ts';
import { workItems } from './db/schema.ts';
import { endSprintWithSnapshot } from './snapshots.ts';
import { activeSprint, type SprintResult } from './sprints.ts';
import { decideTransition } from './transitions.ts';
import { getWorkItem } from './workItems.ts';

/** One combined plan for every Done Work Item, reusing the per-item Archive plan. */
export async function buildEndPlan(ctx: AppContext): Promise<EndPlan> {
  const done = ctx.db.db.select().from(workItems).where(eq(workItems.status, 'Done')).orderBy(workItems.id).all();
  const items: EndPlanItem[] = [];
  for (const row of done) {
    const item = getWorkItem(ctx.db, row.id)!;
    const move = decideTransition(ctx.db, item.id, item.status, 'Archived', ctx.config.load());
    if (move.outcome === 'blocked') {
      items.push({ workItemId: item.id, key: item.key, title: item.title, plan: null, problems: [move.message], unpushedOnly: false });
      continue;
    }
    const plan = await buildPlan(ctx, item);
    const hard = plan.links.flatMap((l) => l.problems.map((p) => `${l.repoName} / ${l.branch}: ${p}`));
    const problems = hard.length ? plan.blockers : plan.needsUnpushedOverride ? plan.blockers : [];
    items.push({ workItemId: item.id, key: item.key, title: item.title, plan, problems, unpushedOnly: hard.length === 0 && problems.length > 0 });
  }
  return { items, planHash: sha256(JSON.stringify(items.map((i) => [i.workItemId, i.plan?.planHash ?? i.problems]))) };
}

export type EndResult = SprintResult | { ok: false; code: number; error: string; message: string };

/** Ends the Sprint: Snapshot first (Worktrees still exist), then archive every ticked Done item. */
export async function endSprintAndArchive(ctx: AppContext, body: EndSprintBody): Promise<EndResult> {
  if (!activeSprint(ctx.db)) return { ok: false, code: 404, error: 'no_active_sprint', message: 'No Sprint is active' };
  const plan = await buildEndPlan(ctx);
  if (plan.planHash !== body.planHash) {
    return { ok: false, code: 409, error: 'plan_changed', message: 'The Done Work Items changed since you opened the confirmation screen. Review the updated plan and confirm again. Nothing was changed.' };
  }
  const skip = new Set(body.exclude);
  const chosen = plan.items.filter((i) => !skip.has(i.workItemId));
  const stuck = chosen.filter((i) => i.problems.length > 0 && !(i.unpushedOnly && body.allowUnpushed));
  if (stuck.length) {
    return {
      ok: false, code: 409, error: 'cannot_archive',
      message: `Untick these or fix them first. Nothing was changed.\n${stuck.map((i) => `${i.key}: ${i.problems.join(' ')}`).join('\n')}`,
    };
  }
  const ended = await endSprintWithSnapshot(ctx);
  if (!ended.ok) return ended;
  for (const entry of chosen) {
    const item = getWorkItem(ctx.db, entry.workItemId);
    if (!item || !entry.plan) continue;
    try {
      await archiveWorkItem(ctx, item, { confirm: true, planHash: entry.plan.planHash, allowUnpushed: body.allowUnpushed, deleteBranches: false });
    } catch {
      // The Sprint is already ended and frozen; an item that failed stays Done and is archived at the next End.
    }
  }
  ctx.hub.publish({ type: 'work-items' });
  return ended;
}
