import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { classifyGitFile, mainFromGitdir } from './ambiguity.ts';
import { createRunner } from './exec.ts';
import { Scanner } from './scanner.ts';
import { HOST, testApp } from './testutil.ts';

const rm = (p: string) => fs.rmSync(p, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
const runner = createRunner();
async function git(cwd: string, ...args: string[]) {
  const r = await runner.run('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', ...args], { cwd });
  if (r.exitCode !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}`);
}
async function repo(root: string, name: string) {
  const p = path.join(root, name);
  fs.mkdirSync(p, { recursive: true });
  await git(p, 'init', '-q', '-b', 'main');
  await git(p, 'commit', '-q', '--allow-empty', '-m', 'init');
  return p;
}

let root: string;
let main: string;
const P = (...x: string[]) => path.join(root, ...x);

beforeAll(async () => {
  root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'aiw-amb-')));
  main = await repo(root, 'main-repo');
  fs.mkdirSync(P('.worktrees', 'main-repo'), { recursive: true });

  // healthy worktree in storage: must NOT be flagged
  await git(main, 'worktree', 'add', '-q', '-b', 'healthy', P('.worktrees', 'main-repo', 'healthy'));
  // stray: healthy linked worktree directly under the Projects Root
  await git(main, 'worktree', 'add', '-q', '-b', 'stray', P('stray-wt'));
  // orphaned: main still exists but forgot the worktree
  await git(main, 'worktree', 'add', '-q', '-b', 'orph', P('.worktrees', 'main-repo', 'orphan'));
  rm(path.join(main, '.git', 'worktrees', 'orphan'));
  // prunable: worktree directory deleted behind git's back
  await git(main, 'worktree', 'add', '-q', '-b', 'prune', P('.worktrees', 'main-repo', 'pruned'));
  rm(P('.worktrees', 'main-repo', 'pruned'));
  // main_missing: worktree whose main repository was deleted
  const gone = await repo(root, 'gone-main');
  fs.mkdirSync(P('.worktrees', 'gone-main'), { recursive: true });
  await git(gone, 'worktree', 'add', '-q', '-b', 'g', P('.worktrees', 'gone-main', 'wt'));
  rm(gone);
  // nested repo inside a repo
  const inner = path.join(main, 'vendor', 'inner');
  fs.mkdirSync(inner, { recursive: true });
  await git(inner, 'init', '-q', '-b', 'main');
  // broken_git: empty .git dir, and a symlinked .git
  fs.mkdirSync(P('broken', '.git'), { recursive: true });
  fs.mkdirSync(P('linked'), { recursive: true });
  fs.symlinkSync(path.join(main, '.git'), P('linked', '.git'));
});
afterAll(() => rm(root));

const settings = () => ({ projectsRoot: root, gitlabHosts: [] as string[] });
const kinds = (r: Awaited<ReturnType<Scanner['scan']>>) => Object.fromEntries(r.ambiguous.map((a) => [path.relative(root, a.path), a.kind]));

describe('ambiguity detection (one fixture per class)', () => {
  it('flags each class distinctly and leaves healthy checkouts alone', async () => {
    const res = await new Scanner(runner).scan(settings());
    expect(kinds(res)).toEqual({
      'stray-wt': 'stray_worktree',
      '.worktrees/main-repo/orphan': 'orphaned_worktree',
      '.worktrees/main-repo/pruned': 'prunable_worktree',
      '.worktrees/gone-main/wt': 'main_missing',
      'main-repo/vendor/inner': 'nested_repo',
      broken: 'broken_git',
      linked: 'broken_git',
    });
    // never listed as repositories
    expect(res.repositories.map((r) => r.name)).toEqual(['main-repo']);
  });

  it('gives each class its own explanation, naming the relevant path', async () => {
    const res = await new Scanner(runner).scan(settings());
    const by = Object.fromEntries(res.ambiguous.map((a) => [path.relative(root, a.path), a]));
    const texts = new Set(['stray-wt', '.worktrees/main-repo/orphan', '.worktrees/main-repo/pruned', '.worktrees/gone-main/wt', 'main-repo/vendor/inner', 'broken'].map((k) => by[k]!.explanation.replace(/\/[^\s)]+/g, '<p>')));
    expect(texts.size).toBe(6);
    expect(by['stray-wt']!.explanation).toContain(main);
    expect(by['stray-wt']!.mainPath).toBe(main);
    expect(by['.worktrees/gone-main/wt']!.explanation).toContain('missing');
    expect(by['.worktrees/main-repo/pruned']!.explanation).toContain('git worktree prune');
    expect(by['linked']!.explanation).toContain('symbolic link');
  });

  it('offers only sensible resolutions per class', async () => {
    const res = await new Scanner(runner).scan(settings());
    const opt = (rel: string) => res.ambiguous.find((a) => path.relative(root, a.path) === rel)!.options;
    expect(opt('stray-wt')).toEqual(['repository', 'worktree', 'ignore']);
    expect(opt('main-repo/vendor/inner')).toEqual(['repository', 'ignore']);
    expect(opt('.worktrees/main-repo/pruned')).toEqual(['ignore']);
    expect(opt('broken')).toEqual(['ignore']);
  });

  it('classifies .git files directly', () => {
    expect(classifyGitFile('/x/d', null, true)!.kind).toBe('broken_git');
    expect(classifyGitFile('/x/d', '/x/main/.git/modules/sub', false)!.kind).toBe('broken_git'); // submodule
    expect(mainFromGitdir('/a/b/.git/worktrees/w')).toBe('/a/b');
    expect(mainFromGitdir('/a/b/.git/modules/w')).toBeNull();
  });

  it('promotes a path to a Repository only when told to', async () => {
    const without = await new Scanner(runner).scan(settings());
    expect(without.repositories.map((r) => r.name)).not.toContain('inner');
    const withIt = await new Scanner(runner).scan(settings(), false, [path.join(main, 'vendor', 'inner')]);
    expect(withIt.repositories.map((r) => r.name)).toContain('inner');
  });
});

describe('managed repositories and decisions API', () => {
  async function boot() {
    const t = await testApp({ runner });
    const call = (method: 'GET' | 'PUT' | 'DELETE', url: string, payload?: Record<string, unknown>) =>
      t.app.inject({ method, url, headers: HOST, payload });
    const s = (await call('GET', '/api/settings')).json();
    await call('PUT', '/api/settings', { ...s, jiraTokenSet: undefined, projectsRoot: root });
    return { ...t, call };
  }
  const q = (p: string) => encodeURIComponent(p);

  it('only known Repositories can be managed; prefix and base are validated and persisted', async () => {
    const { app, call } = await boot();
    expect((await call('PUT', '/api/managed-repos', { path: '/nowhere', branchPrefix: 'x/' })).statusCode).toBe(404);
    expect((await call('PUT', '/api/managed-repos', { path: main, branchPrefix: 'bad prefix' })).statusCode).toBe(400);
    expect((await call('PUT', '/api/managed-repos', { path: main, branchPrefix: '../x' })).statusCode).toBe(400);
    expect((await call('PUT', '/api/managed-repos', { path: main, baseBranch: '-evil' })).statusCode).toBe(400);

    const ok = await call('PUT', '/api/managed-repos', { path: main, branchPrefix: 'feature/', baseBranch: 'main', forgeOverride: 'gitlab' });
    expect(ok.statusCode).toBe(200);
    const repoInfo = ok.json().repositories.find((r: { path: string }) => r.path === main);
    expect(repoInfo.managed).toEqual({ branchPrefix: 'feature/', baseBranch: 'main', forgeOverride: 'gitlab' });
    expect(repoInfo.forge).toBe('gitlab'); // override wins

    const again = (await call('GET', '/api/repositories?refresh=1')).json();
    expect(again.repositories[0].managed.branchPrefix).toBe('feature/');

    const un = await call('DELETE', `/api/managed-repos?path=${q(main)}`);
    expect(un.json().repositories[0].managed).toBeNull();
    expect((await call('DELETE', `/api/managed-repos?path=${q(main)}`)).statusCode).toBe(404);
    await app.close();
  });

  it('records decisions, validates them, and they persist across rescans', async () => {
    const { app, call } = await boot();
    const stray = P('stray-wt');
    const nested = path.join(main, 'vendor', 'inner');
    const dec = (payload: Record<string, unknown>) => call('PUT', '/api/checkout-decisions', payload);

    expect((await dec({ path: '/not/flagged', decision: 'ignore' })).statusCode).toBe(404);
    expect((await dec({ path: P('broken'), decision: 'repository' })).json().error).toBe('decision_not_allowed');
    expect((await dec({ path: stray, decision: 'worktree' })).statusCode).toBe(400); // needs worktreeOf
    expect((await dec({ path: stray, decision: 'worktree', worktreeOf: '/not/a/repo' })).json().error).toBe('unknown_repository');
    expect((await dec({ path: stray, decision: 'ignore', worktreeOf: main })).statusCode).toBe(400);

    // Ambiguous items are never silently resolved: nothing is decided yet.
    const before = (await call('GET', '/api/repositories')).json();
    expect(before.ambiguous.every((a: { decision: unknown }) => a.decision === null)).toBe(true);

    const wt = await dec({ path: stray, decision: 'worktree', worktreeOf: main });
    expect(wt.json().ambiguous.find((a: { path: string }) => a.path === stray).decision).toEqual({ decision: 'worktree', worktreeOf: main });

    const promoted = await dec({ path: nested, decision: 'repository' });
    expect(promoted.json().repositories.map((r: { name: string }) => r.name)).toContain('inner');

    await dec({ path: P('broken'), decision: 'ignore' });
    const after = (await call('GET', '/api/repositories?refresh=1')).json();
    const by = Object.fromEntries(after.ambiguous.map((a: { path: string; decision: unknown }) => [a.path, a.decision]));
    expect(by[stray]).toMatchObject({ decision: 'worktree' });
    expect(by[nested]).toMatchObject({ decision: 'repository' });
    expect(by[P('broken')]).toMatchObject({ decision: 'ignore' });
    expect(after.repositories.map((r: { name: string }) => r.name)).toContain('inner');
    expect(after.repositories.map((r: { name: string }) => r.name)).not.toContain('stray-wt');

    // A decision can be taken back.
    const cleared = await call('DELETE', `/api/checkout-decisions?path=${q(nested)}`);
    expect(cleared.json().repositories.map((r: { name: string }) => r.name)).not.toContain('inner');
    expect((await call('DELETE', `/api/checkout-decisions?path=${q(nested)}`)).statusCode).toBe(404);
    await app.close();
  });
});
