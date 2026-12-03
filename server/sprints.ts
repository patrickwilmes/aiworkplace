import { and, desc, eq, gte, isNull, lte, max } from 'drizzle-orm';
import type { AppContext } from './app.ts';
import type { Db } from './db/index.ts';
import { links, sprintMembers, sprints, workItemChanges, workItems } from './db/schema.ts';
import type { DashboardView, SprintView, WorkItemStatus } from '../shared/schemas.ts';

const dayLabel = (ms: number) =>
  new Date(ms).toLocaleDateString('en-US', { month: 'short', day: 'numeric' });

type Row = typeof sprints.$inferSelect;

function toView(row: Row): SprintView {
  const start = dayLabel(row.startedAt);
  const end = row.endedAt === null ? start : dayLabel(row.endedAt);
  return {
    id: row.id,
    name: row.name ?? (start === end ? start : `${start} – ${end}`),
    startedAt: row.startedAt,
    endedAt: row.endedAt,
  };
}

const activeRow = ({ db }: Db) => db.select().from(sprints).where(isNull(sprints.endedAt)).get();

export const activeSprint = (db: Db): SprintView | null => {
  const row = activeRow(db);
  return row ? toView(row) : null;
};

export const hasSprints = ({ db }: Db): boolean => db.select().from(sprints).limit(1).all().length > 0;

export const listSprints = ({ db }: Db): SprintView[] =>
  db.select().from(sprints).orderBy(desc(sprints.startedAt), desc(sprints.id)).all().map(toView);

export type SprintResult = { ok: true; sprint: SprintView } | { ok: false; code: number; error: string; message: string };

export function startSprint(d: Db, name: string | undefined, now = Date.now()): SprintResult {
  if (activeRow(d)) {
    return { ok: false, code: 409, error: 'sprint_active', message: 'A Sprint is already active. End it before starting another.' };
  }
  // Changes are logged all the time, so the window must open after the last one: a change in the same millisecond is not "during" the Sprint.
  const last = d.db.select({ at: max(workItemChanges.at) }).from(workItemChanges).get()?.at ?? 0;
  const row = d.db.insert(sprints).values({ name: name?.trim() || null, startedAt: Math.max(now, last + 1) }).returning().get();
  return { ok: true, sprint: toView(row) };
}

export function endSprint(d: Db, now = Date.now()): SprintResult {
  const row = activeRow(d);
  if (!row) return { ok: false, code: 404, error: 'no_active_sprint', message: 'No Sprint is active' };
  const ended = d.db.update(sprints).set({ endedAt: now }).where(eq(sprints.id, row.id)).returning().get();
  return { ok: true, sprint: toView(ended) };
}

export type MemberResult = { ok: true } | { ok: false; code: number; error: string; message: string };

export function addExplicitMember(d: Db, workItemId: number): MemberResult {
  const { db } = d;
  const sprint = activeRow(d);
  if (!sprint) return { ok: false, code: 409, error: 'no_active_sprint', message: 'No Sprint is active' };
  const w = db.select().from(workItems).where(eq(workItems.id, workItemId)).get();
  if (!w) return { ok: false, code: 404, error: 'not_found', message: 'Work Item not found' };
  if (w.status === 'Archived') return { ok: false, code: 409, error: 'archived', message: 'Archived Work Items cannot be added to a Sprint.' };
  db.insert(sprintMembers).values({ sprintId: sprint.id, workItemId }).onConflictDoNothing().run();
  return { ok: true };
}

export function removeExplicitMember(d: Db, workItemId: number): MemberResult {
  const { db } = d;
  const sprint = activeRow(d);
  if (!sprint) return { ok: false, code: 409, error: 'no_active_sprint', message: 'No Sprint is active' };
  db.delete(sprintMembers).where(and(eq(sprintMembers.sprintId, sprint.id), eq(sprintMembers.workItemId, workItemId))).run();
  return { ok: true };
}

export const explicitMemberIds = ({ db }: Db, sprintId: number): number[] =>
  db.select().from(sprintMembers).where(eq(sprintMembers.sprintId, sprintId)).all().map((m) => m.workItemId);

/** Work Items with a commit on a linked branch inside the window. Read live from git (ADR 0001), never stored. */
async function workItemsWithCommits(ctx: AppContext, startMs: number, endMs: number): Promise<Set<number>> {
  const found = new Set<number>();
  const rows = ctx.db.db.select().from(links).all();
  await Promise.all(rows.map(async (l) => {
    const r = await ctx.runner.run(
      'git',
      ['log', '-n', '1', '--format=%H', `--after=@${Math.floor(startMs / 1000)}`, `--before=@${Math.ceil(endMs / 1000)}`, `refs/heads/${l.branch}`, '--'],
      { cwd: l.repoPath, timeoutMs: 30_000 },
    ).catch(() => null);
    if (r && r.exitCode === 0 && r.stdout.trim()) found.add(l.workItemId);
  }));
  return found;
}

const GROUP_ORDER: WorkItemStatus[] = ['In progress', 'In review', 'Testing', 'Awaiting Deploy'];

/** Live view of a Sprint: members are Work Items with a recorded change or a linked-branch commit inside its window. */
export async function sprintDashboard(ctx: AppContext, sprint: SprintView, now = Date.now()): Promise<DashboardView> {
  const { db } = ctx.db;
  const end = sprint.endedAt ?? now;
  const changes = db.select().from(workItemChanges)
    .where(and(gte(workItemChanges.at, sprint.startedAt), lte(workItemChanges.at, end))).all();
  const explicit = new Set(explicitMemberIds(ctx.db, sprint.id));
  const memberIds = new Set([...changes.map((c) => c.workItemId), ...(await workItemsWithCommits(ctx, sprint.startedAt, end)), ...explicit]);
  const movedToDone = new Set(changes.filter((c) => c.toStatus === 'Done').map((c) => c.workItemId));
  const rows = db.select().from(workItems).orderBy(workItems.id).all().filter((w) => memberIds.has(w.id));
  const item = (w: (typeof rows)[number]) => ({ id: w.id, key: w.key, title: w.title, status: w.status as WorkItemStatus, explicit: explicit.has(w.id) });
  return {
    sprint,
    done: rows.filter((w) => w.status === 'Done' && (movedToDone.has(w.id) || explicit.has(w.id))).map(item),
    groups: GROUP_ORDER
      .map((status) => ({ status, items: rows.filter((w) => w.status === status).map(item) }))
      .filter((g) => g.items.length > 0),
  };
}
