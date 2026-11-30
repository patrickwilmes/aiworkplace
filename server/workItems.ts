import { eq, sql } from 'drizzle-orm';
import type { CreateWorkItemBody, UpdateWorkItemBody, WorkItem } from '../shared/schemas.ts';
import type { Db } from './db/index.ts';
import { workItems } from './db/schema.ts';

export class DuplicateKeyError extends Error {
  constructor(readonly key: string) {
    super(`A Work Item with key "${key}" already exists`);
  }
}

const toWorkItem = (r: typeof workItems.$inferSelect): WorkItem => r as WorkItem;

export function listWorkItems({ db }: Db): WorkItem[] {
  return db.select().from(workItems).orderBy(sql`${workItems.lastActivityAt} desc`).all().map(toWorkItem);
}

export function getWorkItem({ db }: Db, id: number): WorkItem | null {
  const r = db.select().from(workItems).where(eq(workItems.id, id)).get();
  return r ? toWorkItem(r) : null;
}

export function createWorkItem({ db }: Db, body: CreateWorkItemBody, now = Date.now()): WorkItem {
  const dup = db.select({ id: workItems.id }).from(workItems)
    .where(sql`lower(${workItems.key}) = lower(${body.key})`).get();
  if (dup) throw new DuplicateKeyError(body.key);
  const row = db.insert(workItems).values({
    key: body.key,
    title: body.title,
    status: body.status,
    jiraKey: body.jiraKey,
    createdAt: now,
    updatedAt: now,
    lastActivityAt: now,
  }).returning().get();
  return toWorkItem(row);
}

export function updateWorkItem({ db }: Db, id: number, body: UpdateWorkItemBody, now = Date.now()): WorkItem | null {
  const patch = Object.fromEntries(Object.entries(body).filter(([, v]) => v !== undefined));
  const row = db.update(workItems)
    .set({ ...patch, updatedAt: now, lastActivityAt: now })
    .where(eq(workItems.id, id)).returning().get();
  return row ? toWorkItem(row) : null;
}

export function deleteWorkItem({ db }: Db, id: number): boolean {
  return db.delete(workItems).where(eq(workItems.id, id)).run().changes > 0;
}
