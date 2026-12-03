import { asc, eq } from 'drizzle-orm';
import type { Reference } from '../shared/schemas.ts';
import type { Db } from './db/index.ts';
import { recordChange } from './workItems.ts';
import { references } from './db/schema.ts';

// Deliberately does not touch the Work Item's last-activity timestamp: curating References is not activity.
// It is still a change for Sprint Review.

export function listReferences({ db }: Db, workItemId: number): Reference[] {
  return db.select().from(references).where(eq(references.workItemId, workItemId)).orderBy(asc(references.id)).all();
}

/** Returns null when the URL is already on this Work Item (exact match on the trimmed URL). */
export function addReference(d: Db, workItemId: number, input: { title: string; url: string }, now = Date.now()): Reference | null {
  const row = d.db
    .insert(references)
    .values({ workItemId, title: input.title, url: input.url, createdAt: now })
    .onConflictDoNothing()
    .returning()
    .get();
  if (row) recordChange(d, workItemId, 'reference_added', now);
  return row ?? null;
}

export function deleteReference(d: Db, id: number, now = Date.now()): boolean {
  const row = d.db.delete(references).where(eq(references.id, id)).returning().get();
  if (row) recordChange(d, row.workItemId, 'reference_removed', now);
  return !!row;
}
