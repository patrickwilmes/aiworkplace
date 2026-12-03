import { and, eq, isNull, lt, sql } from 'drizzle-orm';
import type { CreateWorkItemBody, UpdateWorkItemBody, WorkItem } from '../shared/schemas.ts';
import type { Db } from './db/index.ts';
import { sprints, workItemChanges, workItems } from './db/schema.ts';
import { jiraStatusMap } from './inbox.ts';

export class DuplicateKeyError extends Error {
  constructor(readonly key: string) {
    super(`A Work Item with key "${key}" already exists`);
  }
}

type Row = typeof workItems.$inferSelect;
const toWorkItem = (r: Row, jira?: Map<string, string>): WorkItem =>
  ({ ...r, jiraStatus: (r.jiraKey && jira?.get(r.jiraKey.toLowerCase())) || null }) as WorkItem;
const withJira = (d: Db, rows: Row[]): WorkItem[] => {
  const jira = jiraStatusMap(d, rows.flatMap((r) => (r.jiraKey ? [r.jiraKey] : [])));
  return rows.map((r) => toWorkItem(r, jira));
};
const withJiraOne = (d: Db, r: Row): WorkItem => withJira(d, [r])[0]!;

export const CHANGE_RETENTION_MS = 30 * 86_400_000;

/** Records a change. Entries older than the retention window are pruned, except those an active Sprint still needs. */
export function recordChange({ db }: Db, workItemId: number, kind: string, now = Date.now(), toStatus: string | null = null): void {
  db.insert(workItemChanges).values({ workItemId, at: now, kind, toStatus }).run();
  const sprint = db.select({ startedAt: sprints.startedAt }).from(sprints).where(isNull(sprints.endedAt)).get();
  const cutoff = Math.min(now - CHANGE_RETENTION_MS, sprint?.startedAt ?? Infinity);
  db.delete(workItemChanges).where(lt(workItemChanges.at, cutoff)).run();
}

/** The only place that stamps a Work Item's update and last-activity time. Also records the change for an active Sprint. */
export function touchWorkItem(d: Db, id: number, now = Date.now(), kind = 'edit', toStatus: string | null = null): void {
  d.db.update(workItems).set({ updatedAt: now, lastActivityAt: now }).where(eq(workItems.id, id)).run();
  recordChange(d, id, kind, now, toStatus);
}

export function listWorkItems(d: Db): WorkItem[] {
  return withJira(d, d.db.select().from(workItems).orderBy(sql`${workItems.lastActivityAt} desc`).all());
}

export function getWorkItem(d: Db, id: number): WorkItem | null {
  const r = d.db.select().from(workItems).where(eq(workItems.id, id)).get();
  return r ? withJiraOne(d, r) : null;
}

export function createWorkItem(d: Db, body: CreateWorkItemBody, now = Date.now()): WorkItem {
  const { db } = d;
  const dup = db.select({ id: workItems.id }).from(workItems)
    .where(sql`lower(${workItems.key}) = lower(${body.key})`).get();
  if (dup) throw new DuplicateKeyError(body.key);
  const row = db.insert(workItems).values({
    key: body.key,
    title: body.title,
    status: body.status,
    jiraKey: body.jiraKey,
    createdAt: now,
    updatedAt: 0,
    lastActivityAt: 0,
  }).returning().get();
  touchWorkItem(d, row.id, now, 'status', body.status);
  return withJiraOne(d, db.select().from(workItems).where(eq(workItems.id, row.id)).get()!);
}

export function updateWorkItem(d: Db, id: number, body: UpdateWorkItemBody, now = Date.now()): WorkItem | null {
  const { db } = d;
  const patch = Object.fromEntries(Object.entries(body).filter(([k, v]) => v !== undefined && k !== 'acknowledgedSkips'));
  const hasPatch = Object.keys(patch).length > 0;
  const before = db.select({ status: workItems.status }).from(workItems).where(eq(workItems.id, id)).get();
  if (!before) return null;
  if (hasPatch) db.update(workItems).set(patch).where(eq(workItems.id, id)).run();
  const moved = body.status !== undefined && body.status !== before.status;
  let kind = 'edit';
  if (moved) kind = 'status';
  else if (body.notesMd !== undefined) kind = 'note_edited';
  touchWorkItem(d, id, now, kind, moved ? body.status : null);
  return getWorkItem(d, id);
}

export function deleteWorkItem({ db }: Db, id: number): boolean {
  return db.delete(workItems).where(eq(workItems.id, id)).run().changes > 0;
}
