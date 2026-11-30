import fs from 'node:fs';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import type { MergeRequestSnapshot } from './forge.ts';
import { bootLinked, cleanupFixtures, fixture, git, type Fixture } from './gitfixture.ts';
import type { fakeForge } from './testutil.ts';

afterAll(cleanupFixtures);

const DAY = 86_400_000;
const snap = (over: Partial<MergeRequestSnapshot['mr']> = {}, pipelineStatus: 'failed' | 'success' | null = 'success'): MergeRequestSnapshot => ({
  mr: { state: 'open', draft: false, title: 'T', url: 'https://x/mr/1', sourceBranch: 'feat', targetBranch: 'main', hasConflicts: false, mergeStatus: null, unresolvedThreads: 0, updatedAt: null, ...over },
  pipeline: pipelineStatus && {
    id: '1', status: pipelineStatus, url: null,
    stages: [{ name: 'test', status: pipelineStatus, jobs: [
      { id: '1', name: 'unit', status: pipelineStatus, url: null, allowFailure: false },
      { id: '2', name: 'lint', status: pipelineStatus === 'failed' ? 'failed' : 'success', url: null, allowFailure: true },
    ] }],
  },
  pipelineError: null,
});

async function setup(f: Fixture, opts: { pushed?: boolean } = { pushed: true }) {
  if (opts.pushed) await git(f.wt, 'push', '-q', '-u', 'origin', 'feat');
  const t = await bootLinked(f);
  // Worktree status is cached for a few seconds; edits made outside the app need that cache dropped.
  const attention = async () => (t.app.ctx.statusCache.invalidate(), (await t.call('GET', '/api/attention')).json()) as {
    items: Array<{ id: string; kind: string; severity: string; title: string; detail: string; workItemKey: string | null; target: Record<string, unknown> }>;
    warnings: string[];
  };
  const kinds = async () => (await attention()).items.map((i) => i.kind);
  const age = (days: number, status = 'In progress') =>
    t.app.ctx.db.sqlite.prepare('update work_items set status = ?, last_activity_at = ? where id = ?').run(status, Date.now() - days * DAY, t.wi.id);
  const mr = (s: MergeRequestSnapshot) => {
    (t.app.ctx.glab as unknown as ReturnType<typeof fakeForge>).snapshot = s;
    t.app.ctx.db.sqlite.prepare('update links set mr_ref = ? where id = ?').run(JSON.stringify({ forge: 'gitlab', number: 1, url: 'https://x/mr/1' }), t.link.id);
  };
  return { ...t, attention, kinds, age, mr };
}

describe('Needs Attention', () => {
  it('is empty when everything is in order', async () => {
    const t = await setup(await fixture());
    expect(await t.attention()).toMatchObject({ items: [], warnings: [] });
    await t.app.close();
  });

  it('flags a dirty worktree and unpushed commits, each deep-linking to where they are fixed', async () => {
    const f = await fixture();
    const t = await setup(f, { pushed: false });
    fs.writeFileSync(path.join(f.wt, 'x.txt'), 'x');
    await git(f.wt, 'commit', '-q', '--allow-empty', '-m', 'local');
    const { items } = await t.attention();
    expect(items.map((i) => i.kind)).toEqual(['unpushed_commits', 'dirty_worktree']);
    expect(items[0]).toMatchObject({ workItemKey: 'K-1', severity: 'medium', target: { type: 'link', linkId: t.link.id, workItemId: t.wi.id, tab: 'mr' } });
    expect(items[1]).toMatchObject({ title: 'K-1: uncommitted changes', detail: expect.stringContaining('1 untracked'), target: { type: 'link', tab: 'changes' } });
    await t.app.close();
  });

  it('flags a failing pipeline (naming real failures only) and waiting review threads as high severity', async () => {
    const t = await setup(await fixture());
    t.mr(snap({ unresolvedThreads: 3 }, 'failed'));
    const { items } = await t.attention();
    expect(items.map((i) => [i.kind, i.severity])).toEqual([['failing_pipeline', 'high'], ['review_comments', 'high']]);
    expect(items[0]!.detail).toContain('unit');
    expect(items[0]!.detail).not.toContain('lint'); // allowed to fail
    expect(items[1]!.title).toBe('K-1: 3 review threads waiting');
    expect(items[0]!.target).toMatchObject({ type: 'link', tab: 'mr' });
    await t.app.close();
  });

  it('ignores merged and closed requests, and passing pipelines', async () => {
    const t = await setup(await fixture());
    t.mr(snap({ state: 'merged', unresolvedThreads: 5 }, 'failed'));
    expect(await t.kinds()).toEqual([]);
    t.mr(snap({}, 'success'));
    expect(await t.kinds()).toEqual([]);
    await t.app.close();
  });

  it('flags stale Work Items only when In progress or In review and past the threshold', async () => {
    const t = await setup(await fixture());
    t.age(2);
    expect(await t.kinds()).toEqual([]); // default threshold is 3 days
    t.age(4);
    const { items } = await t.attention();
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({ kind: 'stale_work_item', severity: 'low', title: 'K-1 has had no activity for 4 days', target: { type: 'work-item', workItemId: t.wi.id } });
    t.age(4, 'In review');
    expect(await t.kinds()).toEqual(['stale_work_item']);
    for (const status of ['Inbox', 'Specifying', 'Ready', 'Done']) {
      t.age(30, status);
      expect(await t.kinds(), status).toEqual([]);
    }
    await t.app.close();
  });

  it('uses the configured staleness days', async () => {
    const t = await setup(await fixture());
    const s = (await t.call('GET', '/api/settings')).json();
    await t.call('PUT', '/api/settings', { ...s, jiraTokenSet: undefined, stalenessDays: 10 });
    t.age(5);
    expect(await t.kinds()).toEqual([]);
    t.age(11);
    expect(await t.kinds()).toEqual(['stale_work_item']);
    await t.app.close();
  });

  it('aggregates Ambiguous Checkouts into one entry until they are decided', async () => {
    const f = await fixture();
    fs.mkdirSync(path.join(f.projects, 'weird', '.git'), { recursive: true }); // broken_git
    const t = await setup(f);
    const { items } = await t.attention();
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({ kind: 'ambiguous_checkouts', workItemKey: null, target: { type: 'repositories' }, title: '1 checkout the scan cannot classify' });
    await t.call('PUT', '/api/checkout-decisions', { path: path.join(f.projects, 'weird'), decision: 'ignore' });
    expect(await t.kinds()).toEqual([]);
    await t.app.close();
  });

  it('skips archived Work Items', async () => {
    const f = await fixture();
    const t = await setup(f);
    fs.writeFileSync(path.join(f.wt, 'x.txt'), 'x');
    t.age(10);
    expect((await t.kinds()).length).toBeGreaterThan(0);
    t.app.ctx.db.sqlite.prepare("update work_items set status = 'Archived'").run();
    expect(await t.kinds()).toEqual([]);
    await t.app.close();
  });

  it('degrades with a warning, never hiding the other items', async () => {
    const f = await fixture();
    const t = await setup(f);
    fs.writeFileSync(path.join(f.wt, 'x.txt'), 'x');
    t.app.ctx.db.sqlite.prepare('update links set mr_ref = ? where id = ?').run(JSON.stringify({ forge: 'gitlab', number: 1, url: 'u' }), t.link.id);
    (t.app.ctx.glab as unknown as ReturnType<typeof fakeForge>).failWith = '401 Unauthorized';
    const r = await t.attention();
    expect(r.items.map((i) => i.kind)).toEqual(['dirty_worktree']);
    expect(r.warnings.join('\n')).toMatch(/Merge Request for K-1.*401 Unauthorized/);

    const s = (await t.call('GET', '/api/settings')).json();
    await t.call('PUT', '/api/settings', { ...s, jiraTokenSet: undefined, projectsRoot: '/nope/nowhere' });
    expect((await t.attention()).warnings.join('\n')).toMatch(/Projects Root not readable/);
    await t.app.close();
  });

  it('sorts high before medium before low', async () => {
    const f = await fixture();
    fs.mkdirSync(path.join(f.projects, 'weird', '.git'), { recursive: true });
    const t = await setup(f);
    fs.writeFileSync(path.join(f.wt, 'x.txt'), 'x');
    t.age(9);
    t.mr(snap({ unresolvedThreads: 1 }, 'failed'));
    const { items } = await t.attention();
    expect(items.map((i) => i.kind)).toEqual(['failing_pipeline', 'review_comments', 'dirty_worktree', 'ambiguous_checkouts', 'stale_work_item']);
    expect(items.map((i) => i.severity)).toEqual(['high', 'high', 'medium', 'low', 'low']);
    await t.app.close();
  });
});
