import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { createRunner } from './exec.ts';
import { HOST, testApp } from './testutil.ts';
import { BaseRefResolver, parseStatusV2, readWorktreeStatus, StatusCache, StatusWatcher } from './worktreeStatus.ts';

const rm = (p: string) => fs.rmSync(p, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
const runner = createRunner();
async function git(cwd: string, ...args: string[]) {
  const r = await runner.run('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', ...args], { cwd });
  if (r.exitCode !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}`);
  return r.stdout.trim();
}
const roots: string[] = [];
afterAll(() => roots.forEach(rm));

async function fixture() {
  const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'aiw-st-')));
  roots.push(base);
  const seed = path.join(base, 'seed');
  fs.mkdirSync(seed);
  await git(seed, 'init', '-q', '-b', 'main');
  fs.writeFileSync(path.join(seed, 'f.txt'), 'one\n');
  await git(seed, 'add', '.');
  await git(seed, 'commit', '-q', '-m', 'one');
  const origin = path.join(base, 'origin.git');
  await git(base, 'clone', '-q', '--bare', seed, origin);
  const projects = path.join(base, 'projects');
  fs.mkdirSync(projects);
  await git(projects, 'clone', '-q', origin, 'app');
  const repo = path.join(projects, 'app');
  const wt = path.join(base, 'wt');
  await git(repo, 'worktree', 'add', '-q', '--no-track', wt, '-b', 'feat', 'origin/main');
  return { base, seed, origin, projects, repo, wt };
}

describe('parseStatusV2', () => {
  it('counts staged, unstaged, untracked and conflicted entries and reads ahead/behind', () => {
    const out = [
      '# branch.oid abc', '# branch.head feat', '# branch.upstream origin/feat', '# branch.ab +2 -1',
      '1 M. N... 100644 100644 100644 a b a.txt',
      '1 .M N... 100644 100644 100644 a b b.txt',
      '1 MM N... 100644 100644 100644 a b c.txt',
      '2 R. N... 100644 100644 100644 a b R100 new.txt\told.txt',
      'u UU N... 100644 100644 100644 100644 a b c d conflict.txt',
      '? new.txt', '? other.txt',
    ].join('\n');
    expect(parseStatusV2(out)).toEqual({
      branch: 'feat', upstream: 'origin/feat', ahead: 2, behind: 1, staged: 3, unstaged: 2, untracked: 2, conflicted: 1,
    });
  });
  it('handles detached HEAD and no upstream', () => {
    const p = parseStatusV2('# branch.oid abc\n# branch.head (detached)\n');
    expect(p).toMatchObject({ branch: null, upstream: null, ahead: null, behind: null, staged: 0 });
  });
});

describe('readWorktreeStatus (real git)', () => {
  it('clean new branch: not dirty, nothing unpushed, level with base', async () => {
    const f = await fixture();
    const s = (await readWorktreeStatus(runner, { path: f.wt, baseRef: 'origin/main' }))!;
    expect(s).toMatchObject({ dirty: false, staged: 0, unstaged: 0, untracked: 0, conflicted: 0, unpushed: 0, compare: 'base', compareRef: 'origin/main', ahead: 0, behind: 0 });
  });

  it('reports dirty files by kind', async () => {
    const f = await fixture();
    fs.writeFileSync(path.join(f.wt, 'f.txt'), 'changed\n'); // unstaged
    fs.writeFileSync(path.join(f.wt, 'staged.txt'), 'x\n');
    await git(f.wt, 'add', 'staged.txt'); // staged
    fs.writeFileSync(path.join(f.wt, 'untracked.txt'), 'u\n'); // untracked
    const s = (await readWorktreeStatus(runner, { path: f.wt, baseRef: null }))!;
    expect(s).toMatchObject({ dirty: true, staged: 1, unstaged: 1, untracked: 1, conflicted: 0 });
  });

  it('counts unpushed commits and ahead of base; sees behind after the base moves', async () => {
    const f = await fixture();
    await git(f.wt, 'commit', '-q', '--allow-empty', '-m', 'local1');
    await git(f.wt, 'commit', '-q', '--allow-empty', '-m', 'local2');
    await git(f.seed, 'commit', '-q', '--allow-empty', '-m', 'remote');
    await git(f.seed, 'push', '-q', f.origin, 'main');
    await git(f.repo, 'fetch', '-q', 'origin');
    const s = (await readWorktreeStatus(runner, { path: f.wt, baseRef: 'origin/main' }))!;
    expect(s).toMatchObject({ unpushed: 2, compare: 'base', ahead: 2, behind: 1 });
  });

  it('after pushing with an upstream: nothing unpushed and compared to the upstream', async () => {
    const f = await fixture();
    await git(f.wt, 'commit', '-q', '--allow-empty', '-m', 'c');
    await git(f.wt, 'push', '-q', '-u', 'origin', 'feat');
    let s = (await readWorktreeStatus(runner, { path: f.wt, baseRef: 'origin/main' }))!;
    expect(s).toMatchObject({ unpushed: 0, compare: 'upstream', compareRef: 'origin/feat', ahead: 0, behind: 0 });
    await git(f.wt, 'commit', '-q', '--allow-empty', '-m', 'd');
    s = (await readWorktreeStatus(runner, { path: f.wt, baseRef: 'origin/main' }))!;
    expect(s).toMatchObject({ unpushed: 1, compare: 'upstream', ahead: 1, behind: 0 });
  });

  it('flags merge conflicts', async () => {
    const f = await fixture();
    fs.writeFileSync(path.join(f.wt, 'f.txt'), 'feat side\n');
    await git(f.wt, 'commit', '-q', '-am', 'feat edit');
    await git(f.seed, 'checkout', '-q', 'main');
    fs.writeFileSync(path.join(f.seed, 'f.txt'), 'main side\n');
    await git(f.seed, 'commit', '-q', '-am', 'main edit');
    await git(f.seed, 'push', '-q', f.origin, 'main');
    await git(f.repo, 'fetch', '-q', 'origin');
    await runner.run('git', ['merge', 'origin/main'], { cwd: f.wt }); // conflicts: non-zero exit is fine
    const s = (await readWorktreeStatus(runner, { path: f.wt, baseRef: 'origin/main' }))!;
    expect(s.conflicted).toBe(1);
    expect(s.dirty).toBe(true);
  });

  it('returns null for a directory git cannot read', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aiw-nogit-'));
    roots.push(dir);
    expect(await readWorktreeStatus(runner, { path: dir, baseRef: null })).toBeNull();
    expect(await readWorktreeStatus(runner, { path: '/does/not/exist', baseRef: null }).catch(() => null)).toBeNull();
  });
});

describe('StatusCache', () => {
  it('serves within the TTL, refreshes after it or when forced, and dedupes concurrent reads', async () => {
    let t = 0;
    let spawns = 0;
    const counting = { ...runner, run: (...a: Parameters<typeof runner.run>) => (spawns++, runner.run(...a)) };
    const f = await fixture();
    const cache = new StatusCache(counting, 1000, () => t);
    const target = { path: f.wt, baseRef: null };
    await Promise.all([cache.get(target), cache.get(target), cache.get(target)]);
    const first = spawns;
    expect(first).toBe(2); // status + unpushed, once
    await cache.get(target);
    expect(spawns).toBe(first);
    fs.writeFileSync(path.join(f.wt, 'new.txt'), 'x');
    expect((await cache.get(target))!.dirty).toBe(false); // stale within TTL
    expect((await cache.get(target, true))!.dirty).toBe(true); // forced
    t += 1001;
    cache.invalidate();
    expect((await cache.get(target))!.dirty).toBe(true);
  });
});

describe('links API and live refresh', () => {
  async function boot(f: Awaited<ReturnType<typeof fixture>>) {
    const t = await testApp({ runner });
    const call = (method: 'GET' | 'POST' | 'PUT', url: string, payload?: Record<string, unknown>) =>
      t.app.inject({ method, url, headers: HOST, payload });
    const s = (await call('GET', '/api/settings')).json();
    await call('PUT', '/api/settings', { ...s, jiraTokenSet: undefined, projectsRoot: f.projects });
    await call('PUT', '/api/managed-repos', { path: f.repo, branchPrefix: '' });
    const wi = (await call('POST', '/api/work-items', { key: 'K-1', title: 'live' })).json();
    await call('POST', `/api/work-items/${wi.id}/links`, { repoPath: f.repo, worktreePath: f.wt });
    return { ...t, call, wi };
  }

  it('includes live status, and refresh=1 bypasses the cache', async () => {
    const f = await fixture();
    const { app, call, wi } = await boot(f);
    let [link] = (await call('GET', `/api/work-items/${wi.id}/links`)).json();
    expect(link.status).toMatchObject({ dirty: false, compare: 'base', compareRef: 'origin/main' });
    fs.writeFileSync(path.join(f.wt, 'x.txt'), 'x');
    [link] = (await call('GET', `/api/work-items/${wi.id}/links`)).json();
    expect(link.status.dirty).toBe(false); // cached
    [link] = (await call('GET', `/api/work-items/${wi.id}/links?refresh=1`)).json();
    expect(link.status).toMatchObject({ dirty: true, untracked: 1 });
    await app.close();
  });

  it('dangling links have no status', async () => {
    const f = await fixture();
    const { app, call, wi } = await boot(f);
    rm(f.wt);
    const [link] = (await call('GET', `/api/work-items/${wi.id}/links`)).json();
    expect(link).toMatchObject({ state: 'dangling', status: null });
    await app.close();
  });

  it('the watcher announces a worktree on first sight, then only when its status changes', async () => {
    const f = await fixture();
    const { app } = await boot(f);
    const published: string[][] = [];
    const watcher = new StatusWatcher(app.ctx.db, new StatusCache(runner, 0), new BaseRefResolver(runner), (p) => published.push(p));
    // First sight is announced: a browser may have rendered this worktree before the watcher looked.
    expect(await watcher.tick()).toEqual([f.wt]);
    expect(await watcher.tick()).toEqual([]); // unchanged
    fs.writeFileSync(path.join(f.wt, 'change.txt'), 'x');
    expect(await watcher.tick()).toEqual([f.wt]);
    expect(await watcher.tick()).toEqual([]); // settled again
    expect(published).toEqual([[f.wt], [f.wt]]); // one event per pass that had news
    await app.close();
  });

  it('starts polling only while a browser is connected and stops when the last one leaves', async () => {
    const f = await fixture();
    const { app } = await boot(f);
    const watcher = app.ctx.watcher as unknown as { timer: unknown };
    expect(watcher.timer).toBeNull();
    const off1 = app.ctx.hub.subscribe(() => {});
    const off2 = app.ctx.hub.subscribe(() => {});
    expect(watcher.timer).not.toBeNull();
    off1();
    expect(watcher.timer).not.toBeNull();
    off2();
    expect(watcher.timer).toBeNull();
    await app.close();
  });
});
