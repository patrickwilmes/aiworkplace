import { afterAll, describe, expect, it } from 'vitest';
import { bootLinked, cleanupFixtures, fixture } from './gitfixture.ts';
import { fakeForge, HOST } from './testutil.ts';
import type { MergeRequestSnapshot } from './forge.ts';

afterAll(cleanupFixtures);

const SNAPSHOT: MergeRequestSnapshot = {
  mr: {
    state: 'open', draft: false, title: 'T', url: 'https://git.corp.example/team/app/-/merge_requests/17', sourceBranch: 'feat',
    targetBranch: 'main', hasConflicts: false, mergeStatus: 'Unresolved discussions', unresolvedThreads: 2, updatedAt: null,
  },
  pipeline: {
    id: '7001', status: 'failed', url: 'https://git.corp.example/team/app/-/pipelines/7001',
    stages: [{ name: 'test', status: 'failed', jobs: [{ id: '902', name: 'unit', status: 'failed', url: null, allowFailure: false }] }],
  },
  pipelineError: null,
};

async function withMr() {
  const f = await fixture();
  const t = await bootLinked(f);
  const adapter = t.app.ctx.glab as unknown as ReturnType<typeof fakeForge>;
  adapter.snapshot = SNAPSHOT;
  adapter.logs['902'] = 'line1\nFAILED\n';
  t.app.ctx.db.sqlite.prepare('update links set mr_ref = ? where id = ?')
    .run(JSON.stringify({ forge: 'gitlab', number: 17, url: SNAPSHOT.mr.url }), t.link.id);
  return { ...t, adapter };
}

describe('GET /api/links/:id/merge-request-status', () => {
  it('returns the request, review threads and pipeline', async () => {
    const { app, call, base } = await withMr();
    const res = await call('GET', `${base}/merge-request-status`);
    expect(res.statusCode).toBe(200);
    const v = res.json();
    expect(v.mr).toMatchObject({ state: 'open', unresolvedThreads: 2 });
    expect(v.pipeline.stages[0].jobs[0]).toMatchObject({ id: '902', status: 'failed' });
    expect(typeof v.fetchedAt).toBe('number');
    await app.close();
  });

  it('caches briefly, and refresh=1 goes back to the forge', async () => {
    const { app, call, base, adapter } = await withMr();
    await call('GET', `${base}/merge-request-status`);
    await call('GET', `${base}/merge-request-status`);
    expect(adapter.reads).toBe(1);
    await call('GET', `${base}/merge-request-status?refresh=1`);
    expect(adapter.reads).toBe(2);
    await app.close();
  });

  it('explains: no request yet, missing CLI, forge failure, vanished repository', async () => {
    const f = await fixture();
    const t = await bootLinked(f);
    const none = await t.call('GET', `${t.base}/merge-request-status`);
    expect(none.statusCode).toBe(404);
    expect(none.json().error).toBe('no_merge_request');
    await t.app.close();

    const { app, call, base, adapter, link } = await withMr();
    adapter.failWith = '401 Unauthorized';
    const failed = await call('GET', `${base}/merge-request-status`);
    expect(failed.statusCode).toBe(502);
    expect(failed.json()).toMatchObject({ error: 'forge_failed', message: '401 Unauthorized' });

    adapter.failWith = null;
    app.ctx.glab.version = async () => null;
    expect((await call('GET', `${base}/merge-request-status?refresh=1`)).json().error).toBe('forge_cli_missing');
    expect((await call('GET', '/api/links/999/merge-request-status')).statusCode).toBe(404);
    void link;
    await app.close();
  });

  it('still works after the worktree is gone (archived items keep their request)', async () => {
    const { app, call, base, link } = await withMr();
    app.ctx.db.sqlite.prepare('update links set worktree_path = ? where id = ?').run('/gone/away', link.id);
    expect((await call('GET', `${base}/merge-request-status`)).statusCode).toBe(200);
    await app.close();
  });

  it('serves a GitHub request with its pipeline and failed-job log the same way', async () => {
    const { app, call, base, link } = await withMr();
    const gh = app.ctx.gh as unknown as ReturnType<typeof fakeForge>;
    gh.snapshot = SNAPSHOT;
    gh.logs['902'] = 'gh failure\n';
    app.ctx.db.sqlite.prepare('update links set mr_ref = ? where id = ?')
      .run(JSON.stringify({ forge: 'github', number: 5, url: 'https://github.com/o/r/pull/5' }), link.id);
    expect((await call('GET', `${base}/merge-request-status`)).json().pipeline.status).toBe('failed');
    expect((await call('GET', `${base}/jobs/902/log`)).json()).toMatchObject({ tail: 'gh failure\n' });
    await app.close();
  });

  it('returns a null pipeline for a request that has none', async () => {
    const { app, call, base, adapter } = await withMr();
    adapter.snapshot = { ...SNAPSHOT, pipeline: null };
    const v = (await call('GET', `${base}/merge-request-status`)).json();
    expect(v.pipeline).toBeNull();
    expect(v.pipelineError).toBeNull();
    await app.close();
  });

  it('exposes the stored request on the Link', async () => {
    const { app, call, base } = await withMr();
    expect((await call('GET', base)).json().mr).toMatchObject({ forge: 'gitlab', number: 17 });
    await app.close();
  });
});

describe('GET /api/links/:id/jobs/:jobId/log', () => {
  it('returns the log tail for a numeric job id', async () => {
    const { app, call, base } = await withMr();
    const res = await call('GET', `${base}/jobs/902/log`);
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ jobId: '902', tail: 'line1\nFAILED\n', truncated: false });
    await app.close();
  });

  it('rejects non-numeric ids and surfaces forge errors', async () => {
    const { app, call, base, adapter } = await withMr();
    for (const bad of ['abc', '1;rm', '..%2F..', '1%20--help']) {
      expect((await call('GET', `${base}/jobs/${bad}/log`)).statusCode, bad).toBe(400);
    }
    adapter.failWith = 'job not found';
    expect((await call('GET', `${base}/jobs/902/log`)).json()).toMatchObject({ error: 'forge_failed' });
    await app.close();
  });
});

describe('Setup lists supported CLI versions', () => {
  it('flags an old forge CLI and states the minimum', async () => {
    const f = await fixture();
    const t = await bootLinked(f);
    t.app.ctx.glab.version = async () => 'glab 1.20.0';
    t.app.ctx.gh.version = async () => 'gh version 2.97.0 (2026-07-31)';
    const body = (await t.app.inject({ method: 'GET', url: '/api/setup', headers: HOST })).json();
    const by = Object.fromEntries(body.tools.map((x: { id: string }) => [x.id, x]));
    expect(by.glab).toMatchObject({ supported: false, supportedFrom: '1.40.0' });
    expect(by.gh).toMatchObject({ supported: true, supportedFrom: '2.40.0' });
    await t.app.close();
  });
});
