import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { OpenMergeRequest } from './forge.ts';
import { links, workItems } from './db/schema.ts';
import { setManaged } from './repos.ts';
import { fakeForge, fakeRunner, HOST, testApp } from './testutil.ts';

const NOW = Date.now();
const iso = (daysAgo: number) => new Date(NOW - daysAgo * 86_400_000).toISOString();
const mr = (number: number, over: Partial<OpenMergeRequest> = {}): OpenMergeRequest => ({
  number, title: `MR ${number}`, url: `https://git.corp.example/team/app/-/merge_requests/${number}`, draft: false,
  sourceBranch: `branch-${number}`, updatedAt: iso(1), authorLogin: 'someone', assigneeLogins: [], commits: [], ...over,
});

describe('Inbox Merge Request discovery', () => {
  let close: (() => Promise<unknown>) | undefined;
  afterEach(async () => close?.());

  async function boot(forgeKind: 'gitlab' | 'github' = 'gitlab') {
    const repo = fs.mkdtempSync(path.join(os.tmpdir(), 'aiw-disc-'));
    const runner = fakeRunner({ 'git config user.email': { stdout: 'git-me@example.com\n' } });
    const t = await testApp({ runner });
    close = async () => { await t.app.close(); fs.rmSync(repo, { recursive: true, force: true }); };
    setManaged(t.app.ctx.db, { path: repo, branchPrefix: '', baseBranch: null, forgeOverride: forgeKind });
    const forge = (forgeKind === 'gitlab' ? t.app.ctx.glab : t.app.ctx.gh) as ReturnType<typeof fakeForge>;
    const call = (method: 'GET' | 'POST', url: string) => t.app.inject({ method, url, headers: HOST });
    const refresh = async () => (await call('POST', '/api/inbox/merge-requests/refresh')).json();
    return { t, repo, forge, call, refresh };
  }

  it('lists nothing before the first refresh', async () => {
    const { call } = await boot();
    expect((await call('GET', '/api/inbox')).json()).toMatchObject({ tickets: [], mergeRequests: [], mergeRequestsError: null });
  });

  it('includes an MR authored by the user, with a Forge link', async () => {
    const { forge, refresh, repo } = await boot();
    forge.open.mergeRequests = [mr(1, { authorLogin: 'me' })];
    const res = await refresh();
    expect(res.mergeRequests).toHaveLength(1);
    expect(res.mergeRequests[0]).toMatchObject({ number: 1, forge: 'gitlab', repoPath: repo, kind: 'authored', url: 'https://git.corp.example/team/app/-/merge_requests/1' });
  });

  it('counts a single user commit on someone else\'s MR as authored, by Forge or git email', async () => {
    const { forge, refresh } = await boot();
    forge.open.mergeRequests = [
      mr(1, { commits: [{ authorEmails: ['x@example.com'], message: 'a' }, { authorEmails: ['ME@example.com'], message: 'b' }] }),
      mr(2, { commits: [{ authorEmails: ['git-me@example.com'], message: 'c' }] }),
      mr(3, { commits: [{ authorEmails: ['x@example.com'], message: 'd' }] }),
    ];
    const res = await refresh();
    expect(res.mergeRequests.map((m: { number: number }) => m.number).sort()).toEqual([1, 2]);
    expect(res.mergeRequests.every((m: { kind: string }) => m.kind === 'authored')).toBe(true);
  });

  it('excludes MRs not updated in the last 90 days', async () => {
    const { forge, refresh } = await boot();
    forge.open.mergeRequests = [mr(1, { authorLogin: 'me', updatedAt: iso(91) }), mr(2, { authorLogin: 'me', updatedAt: iso(89) })];
    expect((await refresh()).mergeRequests.map((m: { number: number }) => m.number)).toEqual([2]);
  });

  it('excludes MRs already attached to a Work Item', async () => {
    const { t, forge, refresh, repo } = await boot();
    const { db } = t.app.ctx.db;
    const item = db.insert(workItems).values({ key: 'W-1', title: 't', status: 'In progress', createdAt: 1, updatedAt: 1, lastActivityAt: 1 } as never).returning().get();
    db.insert(links).values({
      workItemId: item.id, repoPath: repo, branch: 'b', worktreePath: null, createdAt: 1,
      mrRef: JSON.stringify({ forge: 'gitlab', number: 1, url: 'https://git.corp.example/team/app/-/merge_requests/1' }),
    } as never).run();
    forge.open.mergeRequests = [mr(1, { authorLogin: 'me' }), mr(2, { authorLogin: 'me' })];
    expect((await refresh()).mergeRequests.map((m: { number: number }) => m.number)).toEqual([2]);
  });

  it('lists MRs assigned to the user as Review Requests, on GitLab and GitHub', async () => {
    for (const kind of ['gitlab', 'github'] as const) {
      const { forge, refresh } = await boot(kind);
      forge.open.mergeRequests = [mr(7, { authorLogin: 'colleague', assigneeLogins: ['me'] }), mr(8, { authorLogin: 'colleague' })];
      const res = await refresh();
      expect(res.mergeRequests).toHaveLength(1);
      expect(res.mergeRequests[0]).toMatchObject({ number: 7, kind: 'review-request', author: 'colleague', forge: kind });
      await close?.();
    }
  });

  it('keeps a Review Request in the Inbox even when its Jira key belongs to an existing Work Item', async () => {
    const { t, forge, refresh } = await boot();
    const { db } = t.app.ctx.db;
    db.insert(workItems).values({ key: 'W-1', title: 't', jiraKey: 'ABC-12', status: 'In progress', createdAt: 1, updatedAt: 1, lastActivityAt: 1 } as never).run();
    forge.open.mergeRequests = [mr(9, { authorLogin: 'colleague', assigneeLogins: ['me'], sourceBranch: 'feature/ABC-12-thing' })];
    const res = await refresh();
    expect(res.mergeRequests).toHaveLength(1);
    expect(res.mergeRequests[0]).toMatchObject({ number: 9, kind: 'review-request' });
    expect(db.select().from(links).all()).toEqual([]);
  });

  it('works through the GitHub CLI too', async () => {
    const { forge, refresh } = await boot('github');
    forge.open.mergeRequests = [mr(5, { authorLogin: 'me', url: 'https://github.com/me/app/pull/5' })];
    expect((await refresh()).mergeRequests[0]).toMatchObject({ forge: 'github', number: 5 });
  });

  it('degrades only discovery when the CLI fails, and the sync button also refreshes', async () => {
    const { t, forge, call, refresh } = await boot();
    forge.open.mergeRequests = [mr(1, { authorLogin: 'me' })];
    await refresh();
    forge.failWith = '401 Unauthorized';
    const res = await refresh();
    expect(res.mergeRequests).toEqual([]);
    expect(res.mergeRequestsError).toContain('401 Unauthorized');
    expect((await call('GET', '/api/inbox')).statusCode).toBe(200);
    forge.failWith = null;
    const sync = await call('POST', '/api/inbox/sync'); // Jira is not configured: refused, but MRs still refreshed
    expect(sync.statusCode).toBe(400);
    expect((await call('GET', '/api/inbox')).json().mergeRequests).toHaveLength(1);
    expect(t.app.ctx.discovered?.error).toBeNull();
  });

  it('reports a missing CLI instead of failing', async () => {
    const { t, refresh } = await boot();
    (t.app.ctx.glab as ReturnType<typeof fakeForge>).version = async () => null;
    expect((await refresh()).mergeRequestsError).toContain('glab');
  });
});
