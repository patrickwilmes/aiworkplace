import { and, eq, inArray, notInArray } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';
import { effectiveStatuses, type ChecklistSection, type ChecklistTemplateBody, type Settings, type WorkItemStatus } from '../shared/schemas.ts';
import { recordChange } from './workItems.ts';
import type { Db } from './db/index.ts';
import { checklistTicks, skipAcknowledgements } from './db/schema.ts';

type Template = Settings['checklists'];

/** Replaces a Status's template, keeping ids of existing items so ticks survive rename and reorder. */
export function applyTemplate(checklists: Template, status: string, body: ChecklistTemplateBody): Template {
  const existing = new Set((checklists[status] ?? []).map((i) => i.id));
  const seen = new Set<string>();
  const items = body.items.map((i) => {
    const id = i.id && existing.has(i.id) && !seen.has(i.id) ? i.id : randomUUID();
    seen.add(id);
    return { id, text: i.text };
  });
  return { ...checklists, [status]: items };
}

/** Deleting an item drops its ticks. */
export function pruneTicks({ db }: Db, checklists: Template): void {
  const live = Object.values(checklists).flatMap((l) => l.map((i) => i.id));
  if (live.length) db.delete(checklistTicks).where(notInArray(checklistTicks.itemId, live)).run();
  else db.delete(checklistTicks).run();
}

/** Every effective Status except Archived, with its live template and this Work Item's ticks. */
export function checklistSections(d: Db, workItemId: number, current: WorkItemStatus, settings: Settings): ChecklistSection[] {
  const ticked = new Set(d.db.select().from(checklistTicks).where(eq(checklistTicks.workItemId, workItemId)).all().map((t) => t.itemId));
  const acked = new Set(d.db.select().from(skipAcknowledgements).where(eq(skipAcknowledgements.workItemId, workItemId)).all().map((a) => a.status));
  const order = effectiveStatuses(settings.awaitingDeployEnabled);
  const at = order.indexOf(current);
  return order.filter((s) => s !== 'Archived').map((status, i) => {
    const items = (settings.checklists[status] ?? []).map((it) => ({ id: it.id, text: it.text, ticked: ticked.has(it.id) }));
    return {
      status,
      state: current === 'Archived' || i < at ? 'past' : i === at ? 'current' : 'future',
      items,
      skipped: acked.has(status) && items.some((it) => !it.ticked),
    };
  });
}

export type TickResult = 'ok' | 'not_found' | 'locked';

export function setTick(d: Db, workItemId: number, current: WorkItemStatus, settings: Settings, itemId: string, value: boolean, now = Date.now()): TickResult {
  const section = checklistSections(d, workItemId, current, settings).find((s) => s.items.some((i) => i.id === itemId));
  if (!section) return 'not_found';
  if (section.state === 'future') return 'locked';
  if (value) d.db.insert(checklistTicks).values({ workItemId, itemId, tickedAt: now }).onConflictDoNothing().run();
  else d.db.delete(checklistTicks).where(and(eq(checklistTicks.workItemId, workItemId), eq(checklistTicks.itemId, itemId))).run();
  recordChange(d, workItemId, value ? 'checklist_ticked' : 'checklist_unticked', now);
  return 'ok';
}

/** Stores that the user chose to skip these Statuses' incomplete checklists. */
export function recordSkips({ db }: Db, workItemId: number, statuses: WorkItemStatus[], now = Date.now()): void {
  for (const status of statuses) {
    db.insert(skipAcknowledgements).values({ workItemId, status, acknowledgedAt: now })
      .onConflictDoUpdate({ target: [skipAcknowledgements.workItemId, skipAcknowledgements.status], set: { acknowledgedAt: now } }).run();
  }
}

/** A backward move wipes ticks and skip acknowledgements from the landing Status through the Status left. */
export function resetForBackwardMove({ db }: Db, workItemId: number, from: WorkItemStatus, to: WorkItemStatus, settings: Settings): void {
  const order = effectiveStatuses(settings.awaitingDeployEnabled);
  const toIndex = order.indexOf(to);
  const fromIndex = order.indexOf(from);
  if (toIndex >= fromIndex) return;
  const range = order.slice(toIndex, fromIndex + 1);
  const itemIds = range.flatMap((s) => (settings.checklists[s] ?? []).map((i) => i.id));
  if (itemIds.length) db.delete(checklistTicks).where(and(eq(checklistTicks.workItemId, workItemId), inArray(checklistTicks.itemId, itemIds))).run();
  db.delete(skipAcknowledgements).where(and(eq(skipAcknowledgements.workItemId, workItemId), inArray(skipAcknowledgements.status, range))).run();
}
