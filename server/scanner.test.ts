import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createRunner } from './exec.ts';
import { inferForge, parseWorktreeList, remoteHost } from './gitParse.ts';
import { Scanner, ProjectsRootError } from './scanner.ts';
import { HOST, testApp } from './testutil.ts';

const rm = (p: string) => fs.rmSync(p, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
const setup = createRunner();
async function git(cwd: string, ...args: string[]) {
  const r = await setup.run('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', ...args], { cwd });
  if (r.exitCode !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}`);
}

async function repo(root: string, name: string, remote?: string, commit = true) {
  const p = path.join(root, name);
  fs.mkdirSync(p, { recursive: true });
  await git(p, 'init', '-q', '-b', 'main');
  if (remote) git(p, 'remote', 'add', 'origin', remote);
  if (commit) git(p, 'commit', '-q', '--allow-empty', '-m', 'init');
  return p;
}

let root: string;
beforeAll(async () => {
  root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'aiw-scan-')));
  await repo(root, 'plain', 'git@github.com:me/plain.git');
  const withWt = await repo(root, 'with-worktrees', 'https://git.corp.example/team/app.git');
  fs.mkdirSync(path.join(root, '.worktrees', 'with-worktrees'), { recursive: true });
  await git(withWt, 'worktree', 'add', '-q', '-b', 'feat-1', path.join(root, '.worktrees', 'with-worktrees', 'feat-1'));
  await git(withWt, 'worktree', 'add', '-q', '-b', 'feat-2', path.join(root, '.worktrees', 'with-worktrees', 'feat-2'));
  await repo(root, 'no-remote');
  await repo(root, 'unborn', undefined, false); // no commits yet
  fs.mkdirSync(path.join(root, 'not-a-repo', 'docs'), { recursive: true });
  fs.writeFileSync(path.join(root, 'file.txt'), 'x');
});
afterAll(() => rm(root));

describe('parsers', () => {
  it('parses worktree list --porcelain', () => {
    const out = [
      'worktree /r/main', 'HEAD abc', 'branch refs/heads/main', '',
      'worktree /r/.wt/a', 'HEAD def', 'branch refs/heads/feat/a', 'locked reason', '',
      'worktree /r/.wt/b', 'HEAD 123', 'detached', 'prunable gitdir file points to non-existent location', '',
    ].join('\n');
    const [main, a, b] = parseWorktreeList(out);
    expect(main).toMatchObject({ path: '/r/main', branch: 'main', isMain: true });
    expect(a).toMatchObject({ branch: 'feat/a', locked: true, isMain: false });
    expect(b).toMatchObject({ branch: null, detached: true, prunable: true });
    expect(parseWorktreeList('')).toEqual([]);
  });

  it('extracts hosts from every remote URL style', () => {
    expect(remoteHost('git@github.com:me/x.git')).toBe('github.com');
    expect(remoteHost('https://user@Git.Corp.Example/team/x.git')).toBe('git.corp.example');
    expect(remoteHost('ssh://git@git.corp.example:2222/team/x.git')).toBe('git.corp.example');
    expect(remoteHost('git://github.com/x.git')).toBe('github.com');
    expect(remoteHost('')).toBeNull();
    expect(remoteHost('/local/path/repo.git')).toBeNull();
  });

  it('infers the forge from host and settings', () => {
    expect(inferForge('github.com', [])).toBe('github');
    expect(inferForge('git.corp.example', ['Git.Corp.Example'])).toBe('gitlab');
    expect(inferForge('git.corp.example', [])).toBe('unknown');
    expect(inferForge(null, ['x'])).toBe('unknown');
  });
});

describe('scanner against throwaway repos', () => {
  const settings = () => ({ projectsRoot: root, gitlabHosts: ['git.corp.example'] });

  it('lists repos only, with branch, forge and linked worktree count', async () => {
    const res = await new Scanner(createRunner()).scan(settings());
    expect(res.repositories.map((r) => r.name)).toEqual(['no-remote', 'plain', 'unborn', 'with-worktrees']);
    const by = Object.fromEntries(res.repositories.map((r) => [r.name, r]));
    expect(by['plain']).toMatchObject({ branch: 'main', forge: 'github', worktreeCount: 0, remoteHost: 'github.com' });
    expect(by['with-worktrees']).toMatchObject({ branch: 'main', forge: 'gitlab', worktreeCount: 2 });
    expect(by['with-worktrees']!.worktrees.map((w) => w.branch).sort()).toEqual(['feat-1', 'feat-2', 'main']);
    expect(by['no-remote']).toMatchObject({ forge: 'unknown', remoteUrl: null, error: null });
    expect(by['unborn']).toMatchObject({ branch: 'main', error: null });
  });

  it('does not list `.worktrees` storage, linked worktrees, non-git folders or files', async () => {
    const names = (await new Scanner(createRunner()).scan(settings())).repositories.map((r) => r.name);
    for (const n of ['.worktrees', 'feat-1', 'feat-2', 'not-a-repo', 'file.txt']) expect(names).not.toContain(n);
  });

  it('is cached within the TTL and rescans after it or when forced', async () => {
    let t = 1000;
    let spawns = 0;
    const real = createRunner();
    const counting = { ...real, run: (...a: Parameters<typeof real.run>) => (spawns++, real.run(...a)) };
    const sc = new Scanner(counting, 500, () => t);
    expect((await sc.scan(settings())).cached).toBe(false);
    const first = spawns;
    expect((await sc.scan(settings())).cached).toBe(true);
    expect(spawns).toBe(first);
    t += 501;
    expect((await sc.scan(settings())).cached).toBe(false);
    expect((await sc.scan(settings(), true)).cached).toBe(false);
    // Changing the gitlab host mapping invalidates the cache.
    expect((await sc.scan({ ...settings(), gitlabHosts: [] })).repositories.find((r) => r.name === 'with-worktrees')!.forge).toBe('unknown');
  });

  it('shares one scan between concurrent requests', async () => {
    let spawns = 0;
    const real = createRunner();
    const sc = new Scanner({ ...real, run: (...a) => (spawns++, real.run(...a)) });
    await Promise.all([sc.scan(settings()), sc.scan(settings()), sc.scan(settings())]);
    expect(spawns).toBe(4 * 2); // 4 repos x 2 git calls, once
  });

  it('bounds concurrent repository inspections', async () => {
    const many = fs.mkdtempSync(path.join(os.tmpdir(), 'aiw-many-'));
    for (let i = 0; i < 20; i++) await repo(many, `r${String(i).padStart(2, '0')}`, undefined, false);
    let active = 0, peak = 0;
    const slow = {
      launch: async () => {},
      run: async () => {
        peak = Math.max(peak, ++active);
        await new Promise((r) => setTimeout(r, 5));
        active--;
        return { stdout: '', stderr: '', exitCode: 0 };
      },
    };
    const res = await new Scanner(slow, 30_000, Date.now, 4).scan({ projectsRoot: many, gitlabHosts: [] });
    expect(res.repositories).toHaveLength(20);
    expect(peak).toBeLessThanOrEqual(4 * 2); // 4 repos at once, 2 git calls each
    expect(peak).toBeGreaterThan(2);
    rm(many);
  });

  it('throws a clear error for an unreadable Projects Root', async () => {
    await expect(new Scanner(createRunner()).scan({ projectsRoot: '/definitely/not/here', gitlabHosts: [] })).rejects.toBeInstanceOf(ProjectsRootError);
  });

  it('flags an unreadable repo as ambiguous instead of failing the whole scan', async () => {
    const broken = fs.mkdtempSync(path.join(os.tmpdir(), 'aiw-broken-'));
    fs.mkdirSync(path.join(broken, 'bad', '.git'), { recursive: true }); // .git dir with no repo inside
    await repo(broken, 'good');
    const res = await new Scanner(createRunner()).scan({ projectsRoot: broken, gitlabHosts: [] });
    expect(res.repositories.map((r) => r.name)).toEqual(['good']);
    expect(res.ambiguous.map((a) => [a.name, a.kind])).toEqual([['bad', 'broken_git']]);
    rm(broken);
  });
});

describe('GET /api/repositories', () => {
  it('scans the configured Projects Root', async () => {
    const t = await testApp({ runner: createRunner() });
    const s = (await t.app.inject({ method: 'GET', url: '/api/settings', headers: HOST })).json();
    await t.app.inject({ method: 'PUT', url: '/api/settings', headers: HOST, payload: { ...s, jiraTokenSet: undefined, projectsRoot: root, gitlabHosts: ['git.corp.example'] } });
    const res = (await t.app.inject({ method: 'GET', url: '/api/repositories', headers: HOST })).json();
    expect(res.repositories).toHaveLength(4);
    expect((await t.app.inject({ method: 'GET', url: '/api/repositories', headers: HOST })).json().cached).toBe(true);
    expect((await t.app.inject({ method: 'GET', url: '/api/repositories?refresh=1', headers: HOST })).json().cached).toBe(false);
    await t.app.close();
  });

  it('returns 400 when the Projects Root is unreadable', async () => {
    const t = await testApp();
    const s = (await t.app.inject({ method: 'GET', url: '/api/settings', headers: HOST })).json();
    await t.app.inject({ method: 'PUT', url: '/api/settings', headers: HOST, payload: { ...s, jiraTokenSet: undefined, projectsRoot: '/nope/nada' } });
    const res = await t.app.inject({ method: 'GET', url: '/api/repositories', headers: HOST });
    expect(res.statusCode).toBe(400);
    expect(res.json().error).toBe('projects_root_unreadable');
    await t.app.close();
  });
});
