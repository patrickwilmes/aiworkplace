import { afterAll, describe, expect, it } from 'vitest';
import { deriveStatus, type MrState } from './derived.ts';
import type { MergeRequestSnapshot } from './forge.ts';
import { bootLinked, cleanupFixtures, fixture, git } from './gitfixture.ts';
import type { fakeForge } from './testutil.ts';
import type { WorkItemStatus } from '../shared/schemas.ts';

afterAll(cleanupFixtures);

const sug = (status: WorkItemStatus, ...s: MrState[]) => deriveStatus(status, s).suggestion;
const label = (...s: MrState[]) => deriveStatus('In progress', s).aggregate.label;

describe('deriveStatus (pure rules)', () => {
  it('MR opened -> suggest In review, from every status before review', () => {
    for (const st of ['Inbox', 'Specifying', 'Ready', 'In progress'] as const) {
      expect(sug(st, 'open'), st).toEqual({ to: 'In review', reason: '1 Merge Request is open for review.' });
    }
    expect(sug('In progress', 'open', 'open')?.reason).toBe('2 Merge Requests are open for review.');
    expect(sug('In progress', 'open', 'none')?.to).toBe('In review');
  });

  it('does not suggest when the status already matches or is further along', () => {
    expect(sug('In review', 'open')).toBeNull();
    expect(sug('Done', 'open')).toBeNull();
    expect(sug('Done', 'merged')).toBeNull();
  });

  it('draft requests are not "opened for review"', () => {
    expect(sug('In progress', 'draft')).toBeNull();
    expect(sug('In progress', 'draft', 'open')?.to).toBe('In review');
  });

  it('all merged -> suggest Testing before Testing, Done from Testing', () => {
    expect(sug('In review', 'merged')).toEqual({ to: 'Testing', reason: 'The Merge Request is merged.' });
    expect(sug('In progress', 'merged', 'merged', 'merged')).toEqual({ to: 'Testing', reason: 'All 3 Merge Requests are merged.' });
    expect(sug('Ready', 'merged')?.to).toBe('Testing');
    expect(sug('Testing', 'merged')).toEqual({ to: 'Done', reason: 'The Merge Request is merged.' });
    expect(sug('Testing', 'open')).toBeNull();
  });

  it('never claims Done while anything is unmerged, missing, closed or unreadable', () => {
    for (const mix of [['merged', 'open'], ['merged', 'none'], ['merged', 'closed'], ['merged', 'unknown'], ['merged', 'draft']] as MrState[][]) {
      expect(sug('In review', ...mix)?.to, mix.join()).not.toBe('Done');
    }
    expect(sug('In progress')).toBeNull(); // no links at all
    expect(sug('In progress', 'closed')).toBeNull();
    expect(sug('In progress', 'none')).toBeNull();
    expect(sug('In progress', 'unknown')).toBeNull();
  });

  it('prefers Done over In review, and never touches archived items', () => {
    expect(sug('In progress', 'merged')?.to).toBe('Testing');
    expect(sug('Archived', 'merged')).toBeNull();
    expect(sug('Archived', 'open')).toBeNull();
  });

  it('describes the aggregate', () => {
    expect(label()).toBe('No worktrees linked');
    expect(label('none')).toBe('No Merge Requests yet');
    expect(label('merged')).toBe('All 1 merged');
    expect(label('merged', 'merged', 'merged')).toBe('All 3 merged');
    expect(label('merged', 'merged', 'open')).toBe('2 of 3 merged, 1 open');
    expect(label('merged', 'none', 'closed')).toBe('1 of 3 merged, 1 closed, 1 without a request');
    expect(label('open', 'draft')).toBe('0 of 2 merged, 2 open');
    expect(label('merged', 'unknown')).toBe('1 of 2 merged, 1 unreadable');
    expect(deriveStatus('In progress', ['merged', 'open', 'draft', 'closed', 'none', 'unknown']).aggregate)
      .toMatchObject({ links: 6, withMr: 5, open: 1, draft: 1, merged: 1, closed: 1, unknown: 1 });
  });
});

const snap = (state: 'open' | 'merged' | 'closed', draft = false): MergeRequestSnapshot => ({
  mr: { state, draft, title: 'T', url: 'u', sourceBranch: 'b', targetBranch: 'main', hasConflicts: false, mergeStatus: null, unresolvedThreads: 0, updatedAt: null },
  pipeline: null, pipelineError: null,
});

describe('GET /api/work-items/:id/derived', () => {
  async function boot(status: WorkItemStatus = 'In progress') {
    const f = await fixture();
    await git(f.wt, 'push', '-q', '-u', 'origin', 'feat');
    const t = await bootLinked(f);
    t.app.ctx.db.sqlite.prepare('update work_items set status = ? where id = ?').run(status, t.wi.id);
    const setMr = (s: MergeRequestSnapshot | null) => {
      (t.app.ctx.glab as unknown as ReturnType<typeof fakeForge>).snapshot = s;
      t.app.ctx.mrViews.clear();
      t.app.ctx.db.sqlite.prepare('update links set mr_ref = ? where id = ?').run(s ? JSON.stringify({ forge: 'gitlab', number: 1, url: 'u' }) : null, t.link.id);
    };
    const derived = async () => (await t.call('GET', `/api/work-items/${t.wi.id}/derived`)).json();
    return { ...t, derived, setMr };
  }

  it('suggests In review when an MR is open, then Testing once merged', async () => {
    const t = await boot();
    expect((await t.derived()).suggestion).toBeNull();
    t.setMr(snap('open'));
    expect(await t.derived()).toMatchObject({ aggregate: { open: 1, label: '0 of 1 merged, 1 open' }, suggestion: { to: 'In review' } });
    t.setMr(snap('merged'));
    expect(await t.derived()).toMatchObject({ aggregate: { label: 'All 1 merged' }, suggestion: { to: 'Testing' } });
    await t.app.close();
  });

  it('applying a suggestion is an ordinary manual status change, after which it goes away', async () => {
    const t = await boot();
    t.setMr(snap('open'));
    expect((await t.derived()).suggestion.to).toBe('In review');
    await t.call('PATCH', `/api/work-items/${t.wi.id}`, { status: 'In review' });
    expect((await t.derived()).suggestion).toBeNull();
    await t.app.close();
  });

  it('is never silent: reading or syncing never changes status or activity', async () => {
    const t = await boot('In progress');
    t.setMr(snap('merged'));
    const before = (await t.call('GET', `/api/work-items/${t.wi.id}`)).json();
    for (let i = 0; i < 3; i++) await t.derived();
    await t.call('GET', '/api/attention');
    const after = (await t.call('GET', `/api/work-items/${t.wi.id}`)).json();
    expect(after.status).toBe('In progress');
    expect(after.updatedAt).toBe(before.updatedAt);
    expect(after.lastActivityAt).toBe(before.lastActivityAt);
    await t.app.close();
  });

  it('degrades to a warning, and does not suggest Done, when the forge cannot be read', async () => {
    const t = await boot('In review');
    t.setMr(snap('merged'));
    (t.app.ctx.glab as unknown as ReturnType<typeof fakeForge>).failWith = '401 Unauthorized';
    t.setMr(snap('merged')); // resets the cache so the failure is observed
    const d = await t.derived();
    expect(d.suggestion).toBeNull();
    expect(d.aggregate).toMatchObject({ unknown: 1, label: '0 of 1 merged, 1 unreadable' });
    expect(d.warnings.join('\n')).toContain('401 Unauthorized');
    await t.app.close();
  });

  it('treats a draft request as not yet ready for review, and 404s unknown items', async () => {
    const t = await boot();
    t.setMr(snap('open', true));
    expect((await t.derived()).suggestion).toBeNull();
    expect((await t.call('GET', '/api/work-items/999/derived')).statusCode).toBe(404);
    await t.app.close();
  });

  it('offers nothing for archived items', async () => {
    const t = await boot();
    t.setMr(snap('merged'));
    t.app.ctx.db.sqlite.prepare("update work_items set status = 'Archived'").run();
    expect((await t.derived()).suggestion).toBeNull();
    await t.app.close();
  });
});

describe('deriveStatus with Awaiting Deploy', () => {
  it('suggests Awaiting Deploy from Testing when on, Done when off', () => {
    expect(deriveStatus('Testing', ['merged'], true).suggestion?.to).toBe('Awaiting Deploy');
    expect(deriveStatus('Testing', ['merged'], false).suggestion?.to).toBe('Done');
    expect(deriveStatus('Awaiting Deploy', ['merged'], true).suggestion?.to).toBe('Done');
    expect(deriveStatus('In review', ['merged'], true).suggestion?.to).toBe('Testing');
  });
});
