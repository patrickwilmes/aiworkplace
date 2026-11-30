import type { AttentionItem, AttentionResponse, Link, WorkItem } from '../shared/schemas.ts';
import type { AppContext } from './app.ts';
import { ProjectsRootError } from './scanner.ts';
import { decisionMap, promotedPaths } from './repos.ts';
import { listWorkItems } from './workItems.ts';
import { listLinks } from './worktrees.ts';

const DAY = 86_400_000;
const STALE_STATUSES = new Set(['In progress', 'In review']);
const SEVERITY_ORDER = { high: 0, medium: 1, low: 2 } as const;
const KIND_ORDER = ['failing_pipeline', 'review_comments', 'unpushed_commits', 'dirty_worktree', 'ambiguous_checkouts', 'stale_work_item'];

async function mapLimit<T, R>(xs: T[], limit: number, fn: (x: T) => Promise<R>): Promise<R[]> {
  const out = new Array<R>(xs.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(limit, xs.length) }, async () => {
    while (next < xs.length) {
      const i = next++;
      out[i] = await fn(xs[i]!);
    }
  }));
  return out;
}

const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? '' : 's'}`;

/** The user's to-do-right-now list. Every item says where to go to fix it. */
export async function computeAttention(ctx: AppContext, now = Date.now()): Promise<AttentionResponse> {
  const settings = ctx.config.load();
  const warnings: string[] = [];
  const items: AttentionItem[] = [];
  const active = listWorkItems(ctx.db).filter((w) => w.status !== 'Archived');

  // ---- stale Work Items (cheap, no I/O) ----
  for (const w of active) {
    if (!STALE_STATUSES.has(w.status)) continue;
    const days = Math.floor((now - w.lastActivityAt) / DAY);
    if (days >= settings.stalenessDays) {
      items.push({
        id: `stale_work_item:${w.id}`, kind: 'stale_work_item', severity: 'low', workItemKey: w.key,
        title: `${w.key} has had no activity for ${plural(days, 'day')}`,
        detail: `"${w.title}" is ${w.status}. Update it, move it on, or archive it.`,
        target: { type: 'work-item', workItemId: w.id },
      });
    }
  }

  // ---- worktrees and merge requests ----
  const perItem = await mapLimit(active, 4, async (w): Promise<Array<{ w: WorkItem; l: Link }>> => {
    try {
      return (await listLinks(ctx.db, ctx.runner, w.id, { cache: ctx.statusCache, bases: ctx.baseRefs })).map((l) => ({ w, l }));
    } catch (e) {
      warnings.push(`Could not read worktrees for ${w.key}: ${e instanceof Error ? e.message : String(e)}`);
      return [];
    }
  });
  const all = perItem.flat();

  for (const { w, l } of all) {
    if (l.state !== 'ok' || !l.status) continue;
    const where = `${l.repoName} / ${l.branch}`;
    if (l.status.unpushed) {
      items.push({
        id: `unpushed_commits:${l.id}`, kind: 'unpushed_commits', severity: 'medium', workItemKey: w.key,
        title: `${w.key}: ${plural(l.status.unpushed, 'unpushed commit')}`,
        detail: `${where} has commits that exist on no remote.`,
        target: { type: 'link', linkId: l.id, workItemId: w.id, tab: 'mr' },
      });
    }
    if (l.status.dirty) {
      const s = l.status;
      const parts = [s.staged && `${s.staged} staged`, s.unstaged && `${s.unstaged} modified`, s.untracked && `${s.untracked} untracked`, s.conflicted && `${s.conflicted} conflicted`].filter(Boolean);
      items.push({
        id: `dirty_worktree:${l.id}`, kind: 'dirty_worktree', severity: 'medium', workItemKey: w.key,
        title: `${w.key}: uncommitted changes`,
        detail: `${where}: ${parts.join(', ')}.`,
        target: { type: 'link', linkId: l.id, workItemId: w.id, tab: 'changes' },
      });
    }
  }

  const withMr = all.filter(({ l }) => l.mr);
  await mapLimit(withMr, 3, async ({ w, l }) => {
    try {
      const v = await ctx.mrViews.view(l.id);
      if (v.mr.state !== 'open') return; // merged or closed requests need nothing from us
      const where = `${l.repoName} / ${l.branch}`;
      if (v.pipeline?.status === 'failed') {
        const failed = v.pipeline.stages.flatMap((s) => s.jobs).filter((j) => j.status === 'failed' && !j.allowFailure).map((j) => j.name);
        items.push({
          id: `failing_pipeline:${l.id}`, kind: 'failing_pipeline', severity: 'high', workItemKey: w.key,
          title: `${w.key}: pipeline is failing`,
          detail: `${where}${failed.length ? `: ${failed.slice(0, 3).join(', ')}${failed.length > 3 ? ` and ${failed.length - 3} more` : ''}` : ''}.`,
          target: { type: 'link', linkId: l.id, workItemId: w.id, tab: 'mr' },
        });
      }
      if (v.mr.unresolvedThreads) {
        items.push({
          id: `review_comments:${l.id}`, kind: 'review_comments', severity: 'high', workItemKey: w.key,
          title: `${w.key}: ${plural(v.mr.unresolvedThreads, 'review thread')} waiting`,
          detail: `${where} has unresolved comments on the Merge Request.`,
          target: { type: 'link', linkId: l.id, workItemId: w.id, tab: 'mr' },
        });
      }
    } catch (e) {
      warnings.push(`Could not read the Merge Request for ${w.key} (${l.repoName}): ${e instanceof Error ? e.message : String(e)}`);
    }
  });

  // ---- ambiguous checkouts (one aggregated entry) ----
  try {
    const scan = await ctx.scanner.scan(settings, false, promotedPaths(ctx.db));
    const decided = decisionMap(ctx.db);
    const open = scan.ambiguous.filter((a) => !decided.has(a.path));
    if (open.length) {
      items.push({
        id: 'ambiguous_checkouts', kind: 'ambiguous_checkouts', severity: 'low', workItemKey: null,
        title: `${plural(open.length, 'checkout')} the scan cannot classify`,
        detail: `${open.slice(0, 3).map((a) => a.name).join(', ')}${open.length > 3 ? ` and ${open.length - 3} more` : ''}: tell the app what they are.`,
        target: { type: 'repositories' },
      });
    }
  } catch (e) {
    warnings.push(e instanceof ProjectsRootError ? e.message : `Could not scan repositories: ${e instanceof Error ? e.message : String(e)}`);
  }

  items.sort((a, b) =>
    SEVERITY_ORDER[a.severity] - SEVERITY_ORDER[b.severity] || KIND_ORDER.indexOf(a.kind) - KIND_ORDER.indexOf(b.kind) || a.id.localeCompare(b.id));
  return { items, warnings: [...new Set(warnings)], generatedAt: now };
}
