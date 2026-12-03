import { and, eq, gt, isNotNull, isNull, lt, sql } from 'drizzle-orm';
import { getTicket } from './inbox.ts';
import type { Db } from './db/index.ts';
import { appMeta, links, queueItems, queues, workItems } from './db/schema.ts';
import { createWorkItem } from './workItems.ts';
import { CreateWorkItemBody, WORK_ITEM_STATUSES, type WorkItemStatus } from '../shared/schemas.ts';

const COUNTER_KEY = 'queue_key_counter';
const SEPARATOR = ' | ';

export interface RejectedLine {
  line: number;
  text: string;
  message: string;
}

export interface QueueItemView {
  id: number;
  key: string;
  title: string;
  status: string;
  position: number;
  deferred: boolean;
  /** True for the one item the user may move to Specifying next. */
  specifyNext: boolean;
}

export interface QueueView {
  id: number;
  name: string;
  createdAt: number;
  /** Set when every item is Done: the Queue is history, not active. */
  finishedAt: number | null;
  items: QueueItemView[];
}

/** Next number of the global generated-key counter. Numbers are never handed out twice. */
function nextCounter({ db }: Db): number {
  const row = db.select().from(appMeta).where(eq(appMeta.key, COUNTER_KEY)).get();
  const n = (row ? Number(row.value) : 0) + 1;
  db.insert(appMeta).values({ key: COUNTER_KEY, value: String(n), updatedAt: Date.now() })
    .onConflictDoUpdate({ target: appMeta.key, set: { value: String(n), updatedAt: Date.now() } }).run();
  return n;
}

const keyTaken = ({ db }: Db, key: string) =>
  !!db.select({ id: workItems.id }).from(workItems).where(sql`lower(${workItems.key}) = lower(${key})`).get();

function generateKey(d: Db): string {
  for (;;) {
    const key = `Q-${nextCounter(d)}`;
    if (!keyTaken(d, key)) return key;
  }
}

function parseLine(text: string): { key: string | null; title: string } {
  const i = text.indexOf(SEPARATOR);
  if (i < 0) return { key: null, title: text.trim() };
  return { key: text.slice(0, i).trim(), title: text.slice(i + SEPARATOR.length).trim() };
}

const rank = (s: WorkItemStatus) => WORK_ITEM_STATUSES.indexOf(s);
const reachedReady = (s: WorkItemStatus) => rank(s) >= rank('Ready');
const hasStarted = (s: WorkItemStatus) => rank(s) >= rank('Specifying');

/**
 * Why a Queue item may not move to Specifying, or null when it may (or is not in a Queue).
 * Needs a Worktree, and every earlier item must already be at Ready or later.
 */
export function specifyingBlock(d: Db, workItemId: number): string | null {
  const mine = d.db.select().from(queueItems).where(eq(queueItems.workItemId, workItemId)).get();
  if (!mine) return null;
  if (!d.db.select({ id: links.id }).from(links).where(and(eq(links.workItemId, workItemId), isNotNull(links.worktreePath))).get()) {
    return 'This Work Item needs a Worktree before it can move to Specifying, so the specification has somewhere to be stored.';
  }
  const earlier = d.db.select({ key: workItems.key, status: workItems.status }).from(queueItems)
    .innerJoin(workItems, eq(workItems.id, queueItems.workItemId))
    .where(and(eq(queueItems.queueId, mine.queueId), lt(queueItems.position, mine.position), eq(queueItems.deferred, false)))
    .orderBy(queueItems.position).all();
  const open = earlier.find((e) => !reachedReady(e.status as WorkItemStatus));
  return open ? `${open.key} comes earlier in the Queue and has not reached Ready yet (it is ${open.status}).` : null;
}

export function queueView(d: Db, id: number): QueueView | null {
  const q = d.db.select().from(queues).where(eq(queues.id, id)).get();
  if (!q) return null;
  const items = d.db.select({
    id: workItems.id, key: workItems.key, title: workItems.title, status: workItems.status, position: queueItems.position, deferred: queueItems.deferred,
  }).from(queueItems).innerJoin(workItems, eq(workItems.id, queueItems.workItemId))
    .where(eq(queueItems.queueId, id)).orderBy(queueItems.position).all();
  const next = items.find((i) => !i.deferred && !reachedReady(i.status as WorkItemStatus))?.id;
  return { ...q, items: items.map((i) => ({ ...i, specifyNext: i.id === next && !hasStarted(i.status as WorkItemStatus) })) };
}

export function listQueues(d: Db, state: 'active' | 'finished' = 'active'): QueueView[] {
  const where = state === 'finished' ? isNotNull(queues.finishedAt) : isNull(queues.finishedAt);
  return d.db.select({ id: queues.id }).from(queues).where(where).orderBy(queues.id).all().map((q) => queueView(d, q.id)!);
}

/**
 * A Queue is finished when all its items are Done, and reopens if one leaves Done.
 * A Queue emptied by archiving keeps whatever state it had.
 */
export function settleQueue(d: Db, queueId: number, now = Date.now()): void {
  const statuses = d.db.select({ status: workItems.status }).from(queueItems)
    .innerJoin(workItems, eq(workItems.id, queueItems.workItemId)).where(eq(queueItems.queueId, queueId)).all();
  if (statuses.length === 0) return;
  const done = statuses.every((s) => s.status === 'Done');
  const q = d.db.select().from(queues).where(eq(queues.id, queueId)).get();
  if (!q) return;
  if (done && q.finishedAt === null) d.db.update(queues).set({ finishedAt: now }).where(eq(queues.id, queueId)).run();
  if (!done && q.finishedAt !== null) d.db.update(queues).set({ finishedAt: null }).where(eq(queues.id, queueId)).run();
}

/** Re-evaluate the Queue a Work Item belongs to, after its Status changed. */
export function settleQueueOf(d: Db, workItemId: number): void {
  const mine = d.db.select().from(queueItems).where(eq(queueItems.workItemId, workItemId)).get();
  if (mine) settleQueue(d, mine.queueId);
}

/** Archiving takes the item out of its Queue; the Queue is settled first so a completed one is not lost. */
export function removeArchivedFromQueue(d: Db, workItemId: number): void {
  const mine = d.db.select().from(queueItems).where(eq(queueItems.workItemId, workItemId)).get();
  if (!mine) return;
  settleQueue(d, mine.queueId);
  removeFromQueue(d, mine.queueId, workItemId);
}

export function createQueue(d: Db, name: string | undefined, entries: string, now = Date.now()): { queue: QueueView; rejected: RejectedLine[] } {
  const rejected: RejectedLine[] = [];
  const queue = d.sqlite.transaction(() => {
    const row = d.db.insert(queues).values({
      name: name || `Queue ${new Date(now).toISOString().slice(0, 10)}`,
      createdAt: now,
    }).returning().get();
    let position = 0;
    entries.split(/\r?\n/).forEach((raw, idx) => {
      if (!raw.trim()) return;
      const { key: supplied, title } = parseLine(raw);
      const reject = (message: string) => rejected.push({ line: idx + 1, text: raw, message });
      if (supplied !== null) {
        const parsed = CreateWorkItemBody.safeParse({ key: supplied, title });
        if (!parsed.success) return reject('Invalid key or title');
        if (keyTaken(d, supplied)) return reject(`A Work Item with key "${supplied}" already exists`);
      } else if (!title) return reject('Title is required');
      const key = supplied ?? generateKey(d);
      const item = createWorkItem(d, { key, title: title.slice(0, 300), status: 'Inbox', jiraKey: null, acknowledgedSkips: [] }, now);
      d.db.insert(queueItems).values({ workItemId: item.id, queueId: row.id, position: position++ }).run();
    });
    return row;
  })();
  return { queue: queueView(d, queue.id)!, rejected };
}

export type AddResult =
  | { ok: true; queue: QueueView }
  | { ok: false; code: 404 | 409; error: string; message: string };

/** Append an existing Work Item, or an Inbox Ticket turned into a Work Item, to the end of a Queue. */
export function addToQueue(d: Db, queueId: number, source: { workItemId: number } | { ticketKey: string }, now = Date.now()): AddResult {
  if (!d.db.select({ id: queues.id }).from(queues).where(eq(queues.id, queueId)).get()) {
    return { ok: false, code: 404, error: 'not_found', message: 'Queue not found' };
  }
  return d.sqlite.transaction((): AddResult => {
    let workItemId: number;
    if ('workItemId' in source) {
      const item = d.db.select({ id: workItems.id }).from(workItems).where(eq(workItems.id, source.workItemId)).get();
      if (!item) return { ok: false, code: 404, error: 'not_found', message: 'Work Item not found' };
      if (d.db.select().from(queueItems).where(eq(queueItems.workItemId, item.id)).get()) {
        return { ok: false, code: 409, error: 'already_queued', message: 'This Work Item is already in a Queue' };
      }
      workItemId = item.id;
    } else {
      const t = getTicket(d, source.ticketKey);
      if (!t) return { ok: false, code: 404, error: 'not_found', message: 'Ticket not found in the Inbox cache' };
      if (keyTaken(d, t.key)) {
        return { ok: false, code: 409, error: 'duplicate_key', message: `A Work Item with key "${t.key}" already exists. Add that Work Item instead.` };
      }
      workItemId = createWorkItem(d, { key: t.key, title: t.summary.slice(0, 300), status: 'Inbox', jiraKey: t.key, acknowledgedSkips: [] }, now).id;
    }
    const last = d.db.select({ m: sql<number>`coalesce(max(${queueItems.position}), -1)` }).from(queueItems)
      .where(eq(queueItems.queueId, queueId)).get()!.m;
    d.db.insert(queueItems).values({ workItemId, queueId, position: last + 1 }).run();
    settleQueue(d, queueId);
    return { ok: true, queue: queueView(d, queueId)! };
  })();
}

export type QueueEditResult =
  | { ok: true; queue: QueueView }
  | { ok: false; code: 404; error: 'not_found'; message: string };

const findQueueItem = (d: Db, queueId: number, workItemId: number) =>
  d.db.select().from(queueItems).where(and(eq(queueItems.workItemId, workItemId), eq(queueItems.queueId, queueId))).get();

const notInQueue = (): QueueEditResult => ({ ok: false, code: 404, error: 'not_found', message: 'Work Item is not in this Queue' });

/** Push a stuck item to the back of its Queue and mark it Deferred, so it no longer blocks later items. */
export function deferQueueItem(d: Db, queueId: number, workItemId: number): QueueEditResult {
  return d.sqlite.transaction((): QueueEditResult => {
    const mine = findQueueItem(d, queueId, workItemId);
    if (!mine) return notInQueue();
    const last = d.db.select({ m: sql<number>`max(${queueItems.position})` }).from(queueItems).where(eq(queueItems.queueId, queueId)).get()!.m;
    d.db.update(queueItems).set({ position: sql`${queueItems.position} - 1` })
      .where(and(eq(queueItems.queueId, queueId), gt(queueItems.position, mine.position))).run();
    d.db.update(queueItems).set({ position: last, deferred: true }).where(eq(queueItems.workItemId, workItemId)).run();
    return { ok: true, queue: queueView(d, queueId)! };
  })();
}

/** Take an item out of its Queue. The Work Item and its Status are untouched; the Queue closes ranks. */
export function removeFromQueue(d: Db, queueId: number, workItemId: number): QueueEditResult {
  return d.sqlite.transaction((): QueueEditResult => {
    const mine = findQueueItem(d, queueId, workItemId);
    if (!mine) return notInQueue();
    d.db.delete(queueItems).where(eq(queueItems.workItemId, workItemId)).run();
    d.db.update(queueItems).set({ position: sql`${queueItems.position} - 1` })
      .where(and(eq(queueItems.queueId, queueId), gt(queueItems.position, mine.position))).run();
    settleQueue(d, queueId);
    return { ok: true, queue: queueView(d, queueId)! };
  })();
}

/** A Deferred item comes around again once it reaches Specifying. */
export function clearDeferred(d: Db, workItemId: number): void {
  d.db.update(queueItems).set({ deferred: false }).where(eq(queueItems.workItemId, workItemId)).run();
}
