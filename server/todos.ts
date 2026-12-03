import { and, asc, eq, max } from 'drizzle-orm';
import type { Todo } from '../shared/schemas.ts';
import type { Db } from './db/index.ts';
import { todos } from './db/schema.ts';
import { touchWorkItem } from './workItems.ts';

const bump = touchWorkItem;

function updateKind(done: boolean | undefined): string {
  if (done === undefined) return 'todo_edited';
  return done ? 'todo_ticked' : 'todo_unticked';
}

export function listTodos({ db }: Db, workItemId: number): Todo[] {
  return db.select().from(todos).where(eq(todos.workItemId, workItemId)).orderBy(asc(todos.order), asc(todos.id)).all();
}

export function addTodo(d: Db, workItemId: number, text: string, now = Date.now()): Todo {
  const top = d.db.select({ m: max(todos.order) }).from(todos).where(eq(todos.workItemId, workItemId)).get();
  const row = d.db.insert(todos).values({ workItemId, text, order: (top?.m ?? -1) + 1 }).returning().get();
  bump(d, workItemId, now, 'todo_added');
  return row;
}

export function updateTodo(d: Db, id: number, patch: { text?: string; done?: boolean }, now = Date.now()): Todo | null {
  const clean = Object.fromEntries(Object.entries(patch).filter(([, v]) => v !== undefined));
  const row = Object.keys(clean).length
    ? d.db.update(todos).set(clean).where(eq(todos.id, id)).returning().get()
    : d.db.select().from(todos).where(eq(todos.id, id)).get();
  if (!row) return null;
  bump(d, row.workItemId, now, updateKind(patch.done));
  return row;
}

export function deleteTodo(d: Db, id: number, now = Date.now()): boolean {
  const row = d.db.delete(todos).where(eq(todos.id, id)).returning().get();
  if (row) bump(d, row.workItemId, now, 'todo_removed');
  return !!row;
}

/** Reorders to match `ids`. Must be exactly the Work Item's to-do ids. */
export function reorderTodos(d: Db, workItemId: number, ids: number[], now = Date.now()): Todo[] | null {
  const current = listTodos(d, workItemId);
  const same = ids.length === current.length && new Set(ids).size === ids.length && current.every((t) => ids.includes(t.id));
  if (!same) return null;
  d.sqlite.transaction(() => {
    ids.forEach((id, i) =>
      d.db.update(todos).set({ order: i }).where(and(eq(todos.id, id), eq(todos.workItemId, workItemId))).run(),
    );
  })();
  bump(d, workItemId, now, 'todo_reordered');
  return listTodos(d, workItemId);
}
