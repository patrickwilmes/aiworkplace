import { afterAll, describe, expect, it } from 'vitest';
import { bootLinked, cleanupFixtures, fixture } from './gitfixture.ts';
import { fakeForge } from './testutil.ts';
import type { MergeRequestSnapshot } from './forge.ts';

afterAll(cleanupFixtures);

const snap = (state: 'open' | 'merged' | 'closed'): MergeRequestSnapshot => ({
  mr: { state, draft: false, title: 'T', url: 'https://git.corp.example/team/app/-/merge_requests/17', sourceBranch: 'feat', targetBranch: 'main', hasConflicts: false, mergeStatus: null, unresolvedThreads: null, updatedAt: null },
  pipeline: null,
  pipelineError: null,
});

async function boot() {
  const t = await bootLinked(await fixture());
  const adapter = t.app.ctx.glab as unknown as ReturnType<typeof fakeForge>;
  t.app.ctx.db.sqlite.prepare('update links set mr_ref = ? where id = ?')
    .run(JSON.stringify({ forge: 'gitlab', number: 17, url: snap('open').mr.url }), t.link.id);
  const detail = async () => (await t.call('GET', `/api/work-items/${t.wi.id}/detail`)).json();
  return { ...t, adapter, detail };
}

describe('GET /api/work-items/:id/detail', () => {
  it('lists References with titles and links', async () => {
    const t = await boot();
    t.adapter.snapshot = snap('open');
    await t.call('POST', `/api/work-items/${t.wi.id}/references`, { title: 'Design', url: 'https://example.com/design' });
    const d = await t.detail();
    expect(d.references).toMatchObject([{ title: 'Design', url: 'https://example.com/design' }]);
    await t.app.close();
  });

  it.each(['open', 'merged', 'closed'] as const)('shows a %s Merge Request with its link', async (state) => {
    const t = await boot();
    t.adapter.snapshot = snap(state);
    const d = await t.detail();
    expect(d.mergeRequests).toMatchObject([{ forge: 'gitlab', number: 17, url: snap(state).mr.url, state }]);
    await t.app.close();
  });

  it('shows the stored reference without state when the Forge is unreachable', async () => {
    const t = await boot();
    t.adapter.failWith = '401 Unauthorized';
    const res = await t.call('GET', `/api/work-items/${t.wi.id}/detail`);
    expect(res.statusCode).toBe(200);
    expect(res.json().mergeRequests).toMatchObject([{ number: 17, url: snap('open').mr.url, state: null }]);
    await t.app.close();
  });

  it('is 404 for an unknown Work Item', async () => {
    const t = await boot();
    expect((await t.call('GET', '/api/work-items/9999/detail')).statusCode).toBe(404);
    await t.app.close();
  });
});
