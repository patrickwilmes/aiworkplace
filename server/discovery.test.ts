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

  describe('auto-attach', () => {
    type T = Awaited<ReturnType<typeof boot>>['t'];
    const item = (t: T, key: string, jiraKey: string | null = null) =>
      t.app.ctx.db.db.insert(workItems).values({ key, title: key, jiraKey, status: 'In progress', createdAt: 1, updatedAt: 1, lastActivityAt: 1 } as never).returning().get();
    const link = (t: T, workItemId: number, repo: string, branch: string) =>
      t.app.ctx.db.db.insert(links).values({ workItemId, repoPath: repo, branch, worktreePath: null, createdAt: 1 } as never).returning().get();
    const allLinks = (t: T) => t.app.ctx.db.db.select().from(links).all();

    it('attaches an Authored MR to the Link with the same branch and drops it from the Inbox', async () => {
      const { t, forge, refresh, repo } = await boot();
      const l = link(t, item(t, 'W-1').id, repo, 'feat/x');
      forge.open.mergeRequests = [mr(3, { authorLogin: 'me', sourceBranch: 'feat/x' })];
      expect((await refresh()).mergeRequests).toEqual([]);
      expect(JSON.parse(allLinks(t).find((x) => x.id === l.id)!.mrRef!)).toMatchObject({ forge: 'gitlab', number: 3 });
    });

    it('attaches by Jira key in the branch via a new branch-only Link', async () => {
      const { t, forge, refresh, repo } = await boot();
      const w = item(t, 'W-1', 'ABC-12');
      forge.open.mergeRequests = [mr(4, { authorLogin: 'me', sourceBranch: 'feature/abc-12-thing' })];
      expect((await refresh()).mergeRequests).toEqual([]);
      const ls = allLinks(t);
      expect(ls).toHaveLength(1);
      expect(ls[0]).toMatchObject({ workItemId: w.id, repoPath: repo, branch: 'feature/abc-12-thing', worktreePath: null });
      expect(JSON.parse(ls[0]!.mrRef!).number).toBe(4);
    });

    it('attaches by Jira key found in any commit message', async () => {
      const { t, forge, refresh } = await boot();
      const w = item(t, 'W-1', 'ABC-12');
      forge.open.mergeRequests = [mr(5, { authorLogin: 'me', commits: [{ authorEmails: [], message: 'x' }, { authorEmails: [], message: 'ABC-12: fix' }] })];
      await refresh();
      expect(allLinks(t)[0]).toMatchObject({ workItemId: w.id, branch: 'branch-5' });
    });

    it('does not match a longer key that merely contains the Jira key', async () => {
      const { t, forge, refresh } = await boot();
      item(t, 'W-1', 'ABC-1');
      forge.open.mergeRequests = [mr(6, { authorLogin: 'me', sourceBranch: 'feature/ABC-12-thing' })];
      expect((await refresh()).mergeRequests).toHaveLength(1);
      expect(allLinks(t)).toEqual([]);
    });

    it('attaches an MR to one Link only, branch match winning over Jira key', async () => {
      const { t, forge, refresh, repo } = await boot();
      const byKey = item(t, 'W-1', 'ABC-12');
      const byBranch = item(t, 'W-2');
      const l = link(t, byBranch.id, repo, 'feature/ABC-12-x');
      forge.open.mergeRequests = [mr(7, { authorLogin: 'me', sourceBranch: 'feature/ABC-12-x' })];
      await refresh();
      await refresh();
      const ls = allLinks(t);
      expect(ls.filter((x) => x.mrRef)).toHaveLength(1);
      expect(ls.find((x) => x.mrRef)!.id).toBe(l.id);
      expect(ls.some((x) => x.workItemId === byKey.id)).toBe(false);
    });

    it('never attaches a Review Request', async () => {
      const { t, forge, refresh, repo } = await boot();
      link(t, item(t, 'W-1', 'ABC-12').id, repo, 'feat/x');
      forge.open.mergeRequests = [mr(8, { authorLogin: 'colleague', assigneeLogins: ['me'], sourceBranch: 'feat/x' })];
      expect((await refresh()).mergeRequests).toHaveLength(1);
      expect(allLinks(t).every((x) => !x.mrRef)).toBe(true);
    });
  });

  describe('create Work Item and dismiss', () => {
    const ref = (repo: string, number: number) => ({ repoPath: repo, forge: 'gitlab', number });
    const post = (t: Awaited<ReturnType<typeof boot>>['t'], url: string, payload: unknown) =>
      t.app.inject({ method: 'POST', url, headers: HOST, payload: payload as object });

    it('creates an In review Work Item with a branch-only Link carrying the MR and the Jira key', async () => {
      const { t, forge, refresh, repo, call } = await boot();
      forge.open.mergeRequests = [mr(11, { authorLogin: 'me', title: 'Fix the thing', sourceBranch: 'feature/ABC-12-x' })];
      await refresh();
      const res = await post(t, '/api/inbox/merge-requests/create-work-item', ref(repo, 11));
      expect(res.statusCode).toBe(201);
      expect(res.json()).toMatchObject({ title: 'Fix the thing', status: 'In review', jiraKey: 'ABC-12' });
      const ls = t.app.ctx.db.db.select().from(links).all();
      expect(ls).toHaveLength(1);
      expect(ls[0]).toMatchObject({ workItemId: res.json().id, repoPath: repo, branch: 'feature/ABC-12-x', worktreePath: null });
      expect(JSON.parse(ls[0]!.mrRef!)).toMatchObject({ forge: 'gitlab', number: 11 });
      expect((await call('GET', '/api/inbox')).json().mergeRequests).toEqual([]);
      expect((await refresh()).mergeRequests).toEqual([]);
    });

    it('creates from a Review Request, with a Jira key from a commit and none otherwise', async () => {
      const { t, forge, refresh, repo } = await boot();
      forge.open.mergeRequests = [
        mr(12, { authorLogin: 'colleague', assigneeLogins: ['me'], commits: [{ authorEmails: [], message: 'XYZ-9 do it' }] }),
        mr(13, { authorLogin: 'colleague', assigneeLogins: ['me'] }),
      ];
      await refresh();
      const a = await post(t, '/api/inbox/merge-requests/create-work-item', ref(repo, 12));
      const b = await post(t, '/api/inbox/merge-requests/create-work-item', ref(repo, 13));
      expect(a.json()).toMatchObject({ status: 'In review', jiraKey: 'XYZ-9' });
      expect(b.json()).toMatchObject({ status: 'In review', jiraKey: null });
    });

    it('creates at the chosen Status, bypassing open Checklist Items and recording no skips', async () => {
      const { t, forge, refresh, repo } = await boot();
      for (const status of ['Specifying', 'In progress', 'In review']) {
        const put = await t.app.inject({
          method: 'PUT', url: `/api/settings/checklists/${encodeURIComponent(status)}`, headers: HOST, payload: { items: [{ text: 'Open item' }] },
        });
        expect(put.statusCode).toBe(200);
      }
      forge.open.mergeRequests = [mr(21, { authorLogin: 'me' })];
      await refresh();
      const res = await post(t, '/api/inbox/merge-requests/create-work-item', { ...ref(repo, 21), status: 'Done' });
      expect(res.statusCode).toBe(201);
      expect(res.json().status).toBe('Done');
      const sections = (await t.app.inject({ method: 'GET', url: `/api/work-items/${res.json().id}/checklists`, headers: HOST })).json() as { skipped: boolean }[];
      expect(sections.some((s) => s.skipped)).toBe(false);
    });

    it('rejects Inbox, Archived, and Awaiting Deploy while it is off', async () => {
      const { t, forge, refresh, repo } = await boot();
      forge.open.mergeRequests = [mr(22, { authorLogin: 'me' })];
      await refresh();
      for (const status of ['Inbox', 'Archived', 'Awaiting Deploy', 'Bogus']) {
        expect((await post(t, '/api/inbox/merge-requests/create-work-item', { ...ref(repo, 22), status })).statusCode).toBe(400);
      }
      const cur = (await t.app.inject({ method: 'GET', url: '/api/settings', headers: HOST })).json();
      await t.app.inject({ method: 'PUT', url: '/api/settings', headers: HOST, payload: { ...cur, jiraTokenSet: undefined, feedbackTokenSet: undefined, awaitingDeployEnabled: true } });
      const ok = await post(t, '/api/inbox/merge-requests/create-work-item', { ...ref(repo, 22), status: 'Awaiting Deploy' });
      expect(ok.statusCode).toBe(201);
    });

    it('404s for an MR that is not in the Inbox', async () => {
      const { t, repo } = await boot();
      expect((await post(t, '/api/inbox/merge-requests/create-work-item', ref(repo, 99))).statusCode).toBe(404);
      expect((await post(t, '/api/inbox/merge-requests/dismiss', ref(repo, 99))).statusCode).toBe(404);
    });

    it('never resurfaces a dismissed MR', async () => {
      const { t, forge, refresh, repo } = await boot();
      forge.open.mergeRequests = [mr(14, { authorLogin: 'me' }), mr(15, { authorLogin: 'me' })];
      await refresh();
      const res = await post(t, '/api/inbox/merge-requests/dismiss', ref(repo, 14));
      expect(res.json().mergeRequests.map((m: { number: number }) => m.number)).toEqual([15]);
      expect((await refresh()).mergeRequests.map((m: { number: number }) => m.number)).toEqual([15]);
    });

    it('drops merged or closed MRs, which the Forge stops listing', async () => {
      const { forge, refresh } = await boot();
      forge.open.mergeRequests = [mr(16, { authorLogin: 'me' })];
      expect((await refresh()).mergeRequests).toHaveLength(1);
      forge.open.mergeRequests = [];
      expect((await refresh()).mergeRequests).toEqual([]);
    });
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
