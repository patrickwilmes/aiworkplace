import { eq } from 'drizzle-orm';
import type { DashboardItem, DashboardOption, DashboardResponse, DashboardView, WorkItemDescription } from '../shared/schemas.ts';
import type { AppContext } from './app.ts';
import { sprintSnapshots } from './db/schema.ts';
import { generateDescription, getDescription } from './descriptions.ts';
import { activeSprint, endSprint, listSprints, sprintDashboard, type SprintResult } from './sprints.ts';
import { detailMergeRequests } from './workItemDetail.ts';

const NOT_GENERATED: WorkItemDescription = { state: 'not_generated' };

/** Generates a description for the Snapshot. A failure never blocks End; a text from earlier in this Sprint still counts. */
async function describe(ctx: AppContext, id: number, sprint: DashboardView['sprint']): Promise<WorkItemDescription> {
  try {
    const result = await generateDescription(ctx, id, sprint);
    if (result.state === 'generated') return result;
  } catch {
    // fall through to "not generated yet"
  }
  const earlier = getDescription(ctx, id);
  return earlier.state === 'generated' && earlier.generatedAt >= sprint.startedAt ? earlier : NOT_GENERATED;
}

/** Ends the active Sprint and freezes it: membership, grouping, Merge Request states and descriptions. */
export async function endSprintWithSnapshot(ctx: AppContext): Promise<SprintResult> {
  const ended = endSprint(ctx.db);
  if (!ended.ok) return ended;
  const live = await sprintDashboard(ctx, ended.sprint);
  const freeze = async (item: DashboardItem): Promise<DashboardItem> => ({
    ...item,
    frozen: {
      mergeRequests: await detailMergeRequests(ctx, item.id),
      description: await describe(ctx, item.id, ended.sprint),
    },
  });
  const done: DashboardItem[] = [];
  for (const item of live.done) done.push(await freeze(item));
  const groups: DashboardView['groups'] = [];
  for (const g of live.groups) {
    const items: DashboardItem[] = [];
    for (const item of g.items) items.push(await freeze(item));
    groups.push({ status: g.status, items });
  }
  const view: DashboardView = { sprint: ended.sprint, done, groups };
  ctx.db.db.insert(sprintSnapshots).values({ sprintId: ended.sprint.id, createdAt: Date.now(), content: JSON.stringify(view) }).run();
  return ended;
}

const snapshotOptions = (ctx: AppContext): DashboardOption[] => {
  const withSnapshot = new Set(ctx.db.db.select().from(sprintSnapshots).all().map((s) => s.sprintId));
  return listSprints(ctx.db).filter((s) => withSnapshot.has(s.id)).map((s) => ({ kind: 'snapshot', id: s.id, name: s.name }));
};

/**
 * The Dashboard payload: dropdown options plus the selected view. Without a choice it shows the Current Sprint,
 * or else the newest Snapshot. `selection` is 'current' or a Sprint id with a Snapshot.
 */
export async function dashboard(ctx: AppContext, selection: string | undefined): Promise<DashboardResponse | { notFound: true }> {
  const active = activeSprint(ctx.db);
  const options: DashboardOption[] = [
    ...(active ? [{ kind: 'current' as const, id: active.id, name: active.name }] : []),
    ...snapshotOptions(ctx),
  ];
  let selected: DashboardOption | undefined;
  if (selection === undefined || selection === '') selected = options[0];
  else if (selection === 'current') selected = options.find((o) => o.kind === 'current');
  else selected = options.find((o) => o.kind === 'snapshot' && o.id === Number(selection));
  if (selection && !selected) return { notFound: true };
  if (!selected) return { options, selected: null, view: null };
  if (selected.kind === 'current') return { options, selected, view: await sprintDashboard(ctx, active!) };
  const row = ctx.db.db.select().from(sprintSnapshots).where(eq(sprintSnapshots.sprintId, selected.id)).get()!;
  return { options, selected, view: JSON.parse(row.content) as DashboardView };
}
