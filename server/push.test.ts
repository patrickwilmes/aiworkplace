import fs from 'node:fs';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { createGhAdapter, createGlabAdapter } from './forge.ts';
import { bootLinked, cleanupFixtures, fixture, git, runner } from './gitfixture.ts';
import { defaultMrText, isProtectedBranch } from './push.ts';
import { fakeRunner } from './testutil.ts';
import type { Runner } from './exec.ts';

afterAll(cleanupFixtures);

const remoteHas = async (origin: string, branch: string) =>
  (await runner.run('git', ['show-ref', '--verify', '--quiet', `refs/heads/${branch}`], { cwd: origin })).exitCode === 0;
const remoteSha = (origin: string, branch: string) => git(origin, 'rev-parse', `refs/heads/${branch}`);

describe('isProtectedBranch', () => {
  it('protects default and conventional branches, plus the repo base', () => {
    for (const b of ['main', 'master', 'develop', 'trunk', 'production', 'release', 'release/1.2', 'release-2024', 'MAIN', 'Develop']) {
      expect(isProtectedBranch(b), b).toBe(true);
    }
    for (const b of ['feature/x', 'mainline-fix', 'releases', 'my-main', 'fix/PROJ-1-thing']) expect(isProtectedBranch(b), b).toBe(false);
    expect(isProtectedBranch('integration', ['integration'])).toBe(true);
    expect(isProtectedBranch('integration', [null, undefined])).toBe(false);
  });
});

describe('push', () => {
  it('pushes the Work Item branch with a fixed, never-forced argv and sets the upstream', async () => {
    const f = await fixture();
    fs.writeFileSync(path.join(f.wt, 'a.txt'), 'a\n');
    await git(f.wt, 'add', '.');
    await git(f.wt, 'commit', '-q', '-m', 'work');
    const { app, call, base } = await bootLinked(f);
    const pushes: string[][] = [];
    const real = app.ctx.runner;
    app.ctx.runner = { ...real, run: (cmd, args, o) => (cmd === 'git' && args[0] === 'push' && pushes.push([...args]), real.run(cmd, args, o)) } as Runner;

    const res = await call('POST', `${base}/push`);
    expect(res.statusCode).toBe(200);
    expect(res.json().status.unpushed).toBe(0);
    expect(await remoteHas(f.origin, 'feat')).toBe(true);
    expect(await remoteSha(f.origin, 'feat')).toBe(await git(f.wt, 'rev-parse', 'HEAD'));
    expect(await git(f.wt, 'rev-parse', '--abbrev-ref', 'feat@{upstream}')).toBe('origin/feat');
    expect(pushes).toEqual([['push', '-u', 'origin', 'refs/heads/feat:refs/heads/feat']]);
    expect(pushes.flat().some((a) => /force|^-f$|^\+|lease/.test(a))).toBe(false);
    await app.close();
  });

  it('refuses default and protected branches and pushes nothing', async () => {
    for (const branch of ['develop', 'release/2.0']) {
      const f = await fixture();
      const wt2 = path.join(f.base, 'wt-protected');
      await git(f.repo, 'worktree', 'add', '-q', '--no-track', wt2, '-b', branch, 'origin/main');
      const { app, call, wi } = await bootLinked(f);
      const [link] = (await call('POST', `/api/work-items/${wi.id}/links`, { repoPath: f.repo, worktreePath: wt2 })).json().filter((l: { branch: string }) => l.branch === branch);
      const res = await call('POST', `/api/links/${link.id}/push`);
      expect(res.statusCode).toBe(403);
      expect(res.json().error).toBe('protected_branch');
      expect(await remoteHas(f.origin, branch)).toBe(false);
      await app.close();
    }
  });

  it('treats the repository\'s configured base branch as protected', async () => {
    const f = await fixture();
    const wt2 = path.join(f.base, 'wt-int');
    await git(f.repo, 'worktree', 'add', '-q', '--no-track', wt2, '-b', 'integration', 'origin/main');
    const { app, call, wi } = await bootLinked(f);
    await call('PUT', '/api/managed-repos', { path: f.repo, branchPrefix: '', baseBranch: 'integration' });
    const links = (await call('POST', `/api/work-items/${wi.id}/links`, { repoPath: f.repo, worktreePath: wt2 })).json();
    const link = links.find((l: { branch: string }) => l.branch === 'integration');
    expect((await call('POST', `/api/links/${link.id}/push`)).json().error).toBe('protected_branch');
    expect(await remoteHas(f.origin, 'integration')).toBe(false);
    await app.close();
  });

  it('ignores git config that would force or redirect the push', async () => {
    const f = await fixture();
    await git(f.wt, 'commit', '-q', '--allow-empty', '-m', 'work');
    const mainBefore = await remoteSha(f.origin, 'main');
    await git(f.repo, 'config', 'remote.origin.push', '+refs/heads/feat:refs/heads/main'); // would clobber main
    await git(f.repo, 'config', 'push.default', 'matching');
    const { app, call, base } = await bootLinked(f);
    expect((await call('POST', `${base}/push`)).statusCode).toBe(200);
    expect(await remoteSha(f.origin, 'main')).toBe(mainBefore);
    expect(await remoteHas(f.origin, 'feat')).toBe(true);
    await app.close();
  });

  it('rejects a non-fast-forward push instead of forcing it, leaving the remote untouched', async () => {
    const f = await fixture();
    await git(f.wt, 'commit', '-q', '--allow-empty', '-m', 'mine');
    await git(f.wt, 'push', '-q', '-u', 'origin', 'feat');
    // someone else pushes to the same branch
    const other = path.join(f.base, 'other');
    await git(f.base, 'clone', '-q', f.origin, other);
    await git(other, 'checkout', '-q', 'feat');
    await git(other, 'commit', '-q', '--allow-empty', '-m', 'theirs');
    await git(other, 'push', '-q', 'origin', 'feat');
    const theirs = await remoteSha(f.origin, 'feat');
    await git(f.wt, 'commit', '-q', '--allow-empty', '-m', 'mine too');

    const { app, call, base } = await bootLinked(f);
    const res = await call('POST', `${base}/push`);
    expect(res.statusCode).toBe(409);
    expect(res.json().error).toBe('push_rejected');
    expect(res.json().message).toContain('never force-pushes');
    expect(await remoteSha(f.origin, 'feat')).toBe(theirs);
    await app.close();
  });

  it('refuses a detached HEAD and a branch that is not the linked one', async () => {
    const f = await fixture();
    const { app, call, base } = await bootLinked(f);
    await git(f.wt, 'switch', '-q', '-c', 'something-else');
    const mismatch = await call('POST', `${base}/push`);
    expect(mismatch.json().error).toBe('branch_mismatch');
    await git(f.wt, 'checkout', '-q', '--detach');
    expect((await call('POST', `${base}/push`)).json().error).toBe('detached_head');
    expect(await remoteHas(f.origin, 'something-else')).toBe(false);
    await app.close();
  });
});

describe('Merge Request creation', () => {
  async function ready(forge: 'gitlab' | 'github' = 'gitlab') {
    const f = await fixture();
    await git(f.wt, 'commit', '-q', '--allow-empty', '-m', 'work');
    const t = await bootLinked(f);
    await t.call('PUT', '/api/managed-repos', { path: f.repo, branchPrefix: '', forgeOverride: forge });
    return { f, ...t, adapter: (forge === 'gitlab' ? t.app.ctx.glab : t.app.ctx.gh) as unknown as { created: Array<Record<string, unknown>>; failWith: string | null } };
  }

  it('requires the branch to be pushed first', async () => {
    const { app, call, base, adapter } = await ready();
    const res = await call('POST', `${base}/merge-request`, { title: 'T' });
    expect(res.statusCode).toBe(409);
    expect(res.json().error).toBe('not_pushed');
    expect(adapter.created).toEqual([]);
    await app.close();
  });

  it('prefills title and description from the Work Item without leaking private notes', async () => {
    const { app, call, base, wi } = await ready();
    await call('PATCH', `/api/work-items/${wi.id}`, { jiraKey: 'PROJ-9', notesMd: 'SECRET internal notes' });
    const s = (await call('GET', '/api/settings')).json();
    await call('PUT', '/api/settings', { ...s, jiraTokenSet: undefined, jiraHost: 'jira.example.com' });
    const draft = (await call('GET', `${base}/merge-request-draft`)).json();
    expect(draft).toMatchObject({ title: 'PROJ-9: work', sourceBranch: 'feat', targetBranch: 'main', forge: 'gitlab', pushed: false, pushBlocked: null });
    expect(draft.description).toContain('Work Item: K-1');
    expect(draft.description).toContain('https://jira.example.com/browse/PROJ-9');
    expect(JSON.stringify(draft)).not.toContain('SECRET');
    expect(defaultMrText({ key: 'L-1', title: 't', jiraKey: null } as never, '').title).toBe('L-1: t');
    await app.close();
  });

  it('creates the request after a push, stores mrRef on the Link, and refuses a duplicate', async () => {
    const { app, call, base, adapter, f } = await ready();
    await call('POST', `${base}/push`);
    const res = await call('POST', `${base}/merge-request`, { title: 'My MR', description: 'Body', draft: true });
    expect(res.statusCode).toBe(201);
    expect(adapter.created).toEqual([expect.objectContaining({
      title: 'My MR', description: 'Body', sourceBranch: 'feat', targetBranch: 'main', draft: true, cwd: f.wt,
    })]);
    const link = res.json();
    expect(link.mr).toEqual({ forge: 'gitlab', number: 41, url: 'https://git.corp.example/team/app/-/merge_requests/41' });
    expect(JSON.parse(link.mrRef)).toMatchObject({ number: 41 });
    // persisted
    expect((await call('GET', `${base}`)).json().mr.number).toBe(41);
    const again = await call('POST', `${base}/merge-request`, { title: 'again' });
    expect(again.statusCode).toBe(409);
    expect(again.json().error).toBe('mr_exists');
    expect(adapter.created).toHaveLength(1);
    await app.close();
  });

  it('uses the GitHub adapter for github repositories', async () => {
    const { app, call, base, adapter } = await ready('github');
    await call('POST', `${base}/push`);
    const res = await call('POST', `${base}/merge-request`, { title: 'PR' });
    expect(res.json().mr).toMatchObject({ forge: 'github', url: 'https://github.com/me/app/pull/41' });
    expect(adapter.created).toHaveLength(1);
    await app.close();
  });

  it('explains an unknown forge, a missing CLI, and a CLI failure, persisting nothing', async () => {
    const { app, call, base, f, adapter } = await ready();
    await call('POST', `${base}/push`);
    adapter.failWith = 'HTTP 401: bad token';
    const failed = await call('POST', `${base}/merge-request`, { title: 'x' });
    expect(failed.statusCode).toBe(502);
    expect(failed.json().message).toContain('bad token');
    expect((await call('GET', `${base}`)).json().mr).toBeNull();

    app.ctx.glab.version = async () => null;
    expect((await call('POST', `${base}/merge-request`, { title: 'x' })).json().error).toBe('forge_cli_missing');

    await call('PUT', '/api/managed-repos', { path: f.repo, branchPrefix: '' }); // no override, origin is a local path
    expect((await call('POST', `${base}/merge-request`, { title: 'x' })).json().error).toBe('unknown_forge');
    expect((await call('POST', `${base}/merge-request`, { title: '  ' })).statusCode).toBe(400);
    await app.close();
  });
});

describe('forge adapters', () => {
  it('glab: builds an argv array and parses the merge request number from the URL', async () => {
    const calls: Array<{ cmd: string; args: readonly string[]; cwd?: string }> = [];
    const r = { ...fakeRunner(), run: async (cmd: string, args: readonly string[], o?: { cwd?: string }) => {
      calls.push({ cmd, args, cwd: o?.cwd });
      return { stdout: 'Creating merge request...\nhttps://git.corp.example/team/app/-/merge_requests/17\n', stderr: '', exitCode: 0 };
    } };
    const out = await createGlabAdapter(r).createMergeRequest({
      cwd: '/wt', title: 'T; rm -rf /', description: '$(x)', sourceBranch: 'feat', targetBranch: 'main', draft: true,
    });
    expect(out).toEqual({ number: 17, url: 'https://git.corp.example/team/app/-/merge_requests/17' });
    expect(calls[0]).toMatchObject({ cmd: 'glab', cwd: '/wt' });
    expect(calls[0]!.args).toEqual(expect.arrayContaining(['mr', 'create', '--title', 'T; rm -rf /', '--source-branch', 'feat', '--target-branch', 'main', '--draft', '--yes']));
  });

  it('gh: parses the pull request number and reports CLI failures', async () => {
    const ok = { ...fakeRunner(), run: async () => ({ stdout: 'https://github.com/me/app/pull/9\n', stderr: '', exitCode: 0 }) };
    expect((await createGhAdapter(ok).createMergeRequest({ cwd: '/', title: 't', description: '', sourceBranch: 'b', targetBranch: 'm', draft: false })).number).toBe(9);
    const bad = { ...fakeRunner(), run: async () => ({ stdout: '', stderr: 'not logged in', exitCode: 1 }) };
    await expect(createGhAdapter(bad).createMergeRequest({ cwd: '/', title: 't', description: '', sourceBranch: 'b', targetBranch: 'm', draft: false })).rejects.toThrow('not logged in');
    const weird = { ...fakeRunner(), run: async () => ({ stdout: 'done', stderr: '', exitCode: 0 }) };
    await expect(createGhAdapter(weird).createMergeRequest({ cwd: '/', title: 't', description: '', sourceBranch: 'b', targetBranch: 'm', draft: false })).rejects.toThrow(/URL/);
  });

  it('can never merge: no merge/approve/close command exists anywhere in the server code', () => {
    const dir = import.meta.dirname;
    const sources = ['forge.ts', 'push.ts', 'routes/changes.ts', 'routes/worktrees.ts'].map((f) => fs.readFileSync(path.join(dir, f), 'utf8')).join('\n');
    expect(sources).not.toMatch(/['"]merge['"]/);
    expect(sources).not.toMatch(/['"](approve|close|reopen)['"]/);
    expect(sources).not.toMatch(/--force|--force-with-lease|push\s+-f/);
  });
});
