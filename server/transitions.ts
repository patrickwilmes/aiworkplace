import { effectiveStatuses, type Settings, type WorkItemStatus } from '../shared/schemas.ts';
import type { Db } from './db/index.ts';
import { checklistSections } from './checklists.ts';

export type IncompleteChecklist = { status: WorkItemStatus; openItems: string[] };

export type Transition =
  | { outcome: 'allowed'; /** Statuses whose incomplete checklists the user acknowledged skipping; store them. */ skipped: WorkItemStatus[] }
  | { outcome: 'needs_acknowledgement'; incomplete: IncompleteChecklist[]; message: string }
  | { outcome: 'blocked'; status: WorkItemStatus; openItems: string[]; message: string };

export type BlockedTransition = Extract<Transition, { outcome: 'blocked' }>;

export type NeedsAcknowledgement = Extract<Transition, { outcome: 'needs_acknowledgement' }>;

/** The 409 response body for a jump that needs acknowledgement. */
export const needsAcknowledgementBody = (m: NeedsAcknowledgement) =>
  ({ error: 'needs_acknowledgement', message: m.message, incomplete: m.incomplete });

/** The 409 response body for a blocked move. */
export const blockedBody = (m: BlockedTransition) =>
  ({ error: 'move_blocked', message: m.message, status: m.status, openItems: m.openItems });

const blocked = (status: WorkItemStatus, openItems: string[], what: string): Transition => ({
  outcome: 'blocked',
  status,
  openItems,
  message: `${what}: ${status} still has open Checklist Items: ${openItems.join('; ')}`,
});

/**
 * The one place that decides every Status change. `workItemId` is null for a Work Item that does not
 * exist yet (nothing ticked) and `from` is then Inbox. `acknowledged` lists the Statuses the user agreed to skip.
 */
export function decideTransition(
  d: Db,
  workItemId: number | null,
  from: WorkItemStatus,
  to: WorkItemStatus,
  settings: Settings,
  acknowledged: WorkItemStatus[] = [],
): Transition {
  if (to === 'Archived') {
    if (from !== 'Done') return { outcome: 'blocked', status: from, openItems: [], message: 'Archive is only available from Done' };
    const open = openItems(d, workItemId, from, settings, 'Done');
    return open.length ? blocked('Done', open, 'Cannot archive') : { outcome: 'allowed', skipped: [] };
  }
  const order = effectiveStatuses(settings.awaitingDeployEnabled);
  const steps = order.indexOf(to) - order.indexOf(from);
  if (steps === 1) {
    const open = openItems(d, workItemId, from, settings, from);
    if (open.length) return blocked(from, open, `Cannot move to ${to}`);
  }
  if (steps < 2) return { outcome: 'allowed', skipped: [] };
  const incomplete = order.slice(order.indexOf(from), order.indexOf(to))
    .map((status) => ({ status, openItems: openItems(d, workItemId, from, settings, status) }))
    .filter((c) => c.openItems.length > 0);
  if (incomplete.every((c) => acknowledged.includes(c.status))) return { outcome: 'allowed', skipped: incomplete.map((c) => c.status) };
  return {
    outcome: 'needs_acknowledgement',
    incomplete,
    message: `Cannot jump to ${to} without acknowledging incomplete checklists: ${incomplete.map((c) => c.status).join(', ')}`,
  };
}

function openItems(d: Db, workItemId: number | null, current: WorkItemStatus, settings: Settings, status: WorkItemStatus): string[] {
  if (workItemId === null) return (settings.checklists[status] ?? []).map((i) => i.text);
  const section = checklistSections(d, workItemId, current, settings).find((s) => s.status === status);
  return section ? section.items.filter((i) => !i.ticked).map((i) => i.text) : [];
}
