import { desc, eq, isNull } from 'drizzle-orm';
import type { Db } from './db/index.ts';
import { sprints } from './db/schema.ts';
import type { SprintView } from '../shared/schemas.ts';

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
  const row = d.db.insert(sprints).values({ name: name?.trim() || null, startedAt: now }).returning().get();
  return { ok: true, sprint: toView(row) };
}

export function endSprint(d: Db, now = Date.now()): SprintResult {
  const row = activeRow(d);
  if (!row) return { ok: false, code: 404, error: 'no_active_sprint', message: 'No Sprint is active' };
  const ended = d.db.update(sprints).set({ endedAt: now }).where(eq(sprints.id, row.id)).returning().get();
  return { ok: true, sprint: toView(ended) };
}
