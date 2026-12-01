import { effectiveStatuses, type DerivedStatus, type WorkItem, type WorkItemStatus } from '../shared/schemas.ts';
import type { AppContext } from './app.ts';
import { listLinks } from './worktrees.ts';

/** One Link's Merge Request as far as status derivation cares. `unknown` = could not be read. */
export type MrState = 'none' | 'open' | 'draft' | 'merged' | 'closed' | 'unknown';

const BEFORE_REVIEW = new Set<WorkItemStatus>(['Inbox', 'Specifying', 'Ready', 'In progress']);

const BEFORE_TESTING = new Set<WorkItemStatus>([...BEFORE_REVIEW, 'In review']);

const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? '' : 's'}`;

/**
 * Pure rules. Manual status always wins: a suggestion is only produced when it would change the
 * status, and never for archived items.
 *  - every Link has a merged Merge Request  -> suggest Testing while before Testing, otherwise the next enabled Status
 *  - otherwise a non-draft open request exists while the item is before review -> suggest In review
 */
export function deriveStatus(status: WorkItemStatus, states: MrState[], awaitingDeployEnabled = false): Pick<DerivedStatus, 'aggregate' | 'suggestion'> {
  const n = (s: MrState) => states.filter((x) => x === s).length;
  const links = states.length;
  const open = n('open');
  const draft = n('draft');
  const merged = n('merged');
  const closed = n('closed');
  const unknown = n('unknown');
  const none = n('none');
  const withMr = links - none;

  let label: string;
  if (links === 0) label = 'No worktrees linked';
  else if (withMr === 0) label = 'No Merge Requests yet';
  else if (merged === links) label = `All ${links} merged`;
  else {
    label = `${merged} of ${links} merged`;
    const extra = [open + draft && `${open + draft} open`, closed && `${closed} closed`, none && `${none} without a request`, unknown && `${unknown} unreadable`].filter(Boolean);
    if (extra.length) label += `, ${extra.join(', ')}`;
  }

  let suggestion: DerivedStatus['suggestion'] = null;
  if (status !== 'Archived') {
    if (links > 0 && merged === links && status !== 'Done') {
      const lifecycle = effectiveStatuses(awaitingDeployEnabled);
      const to = BEFORE_TESTING.has(status) ? 'Testing' : lifecycle[lifecycle.indexOf(status) + 1]!;
      suggestion = { to, reason: links === 1 ? 'The Merge Request is merged.' : `All ${links} Merge Requests are merged.` };
    } else if (open > 0 && BEFORE_REVIEW.has(status)) {
      suggestion = { to: 'In review', reason: `${plural(open, 'Merge Request')} ${open === 1 ? 'is' : 'are'} open for review.` };
    }
  }
  return { aggregate: { links, withMr, open, draft, merged, closed, unknown, label }, suggestion };
}

/** Reads each Link's request state (cached) and applies the rules. Writes nothing. */
export async function computeDerived(ctx: AppContext, item: WorkItem): Promise<DerivedStatus> {
  const warnings: string[] = [];
  const links = await listLinks(ctx.db, ctx.runner, item.id);
  const states = await Promise.all(links.map(async (l): Promise<MrState> => {
    if (!l.mr) return 'none';
    try {
      const v = await ctx.mrViews.view(l.id);
      return v.mr.state === 'open' && v.mr.draft ? 'draft' : v.mr.state;
    } catch (e) {
      warnings.push(`Could not read the Merge Request for ${l.repoName} / ${l.branch}: ${e instanceof Error ? e.message : String(e)}`);
      return 'unknown';
    }
  }));
  return { ...deriveStatus(item.status, states, ctx.config.load().awaitingDeployEnabled), warnings };
}
