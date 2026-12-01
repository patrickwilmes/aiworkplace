import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { createRunner } from './exec.ts';
import { slugify, worktreeName } from './worktrees.ts';
import { HOST, testApp } from './testutil.ts';

const rm = (p: string) => fs.rmSync(p, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
const runner = createRunner();
async function git(cwd: string, ...args: string[]) {
  const r = await runner.run('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', ...args], { cwd });
  if (r.exitCode !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}`);
  return r.stdout.trim();
}

const roots: string[] = [];
afterAll(() => roots.forEach(rm));

/** projects/<name> is a clone of a local bare "origin", which has one commit on main. */
async function fixture(name = 'app') {
  const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'aiw-wt-')));
  roots.push(base);
  const seed = path.join(base, 'seed');
  fs.mkdirSync(seed);
  await git(seed, 'init', '-q', '-b', 'main');
  await git(seed, 'commit', '-q', '--allow-empty', '-m', 'one');
  const origin = path.join(base, 'origin.git');
  await git(base, 'clone', '-q', '--bare', seed, origin);
  const projects = path.join(base, 'projects');
  fs.mkdirSync(projects);
  await git(projects, 'clone', '-q', origin, name);
  return { base, seed, origin, projects, repo: path.join(projects, name) };
}

async function boot(projects: string) {
  const t = await testApp({ runner });
  const call = (method: 'GET' | 'POST' | 'PUT' | 'DELETE', url: string, payload?: Record<string, unknown>) =>
    t.app.inject({ method, url, headers: HOST, payload });
  const s = (await call('GET', '/api/settings')).json();
  await call('PUT', '/api/settings', { ...s, jiraTokenSet: undefined, projectsRoot: projects });
  const item = async (key: string, title: string) => (await call('POST', '/api/work-items', { key, title })).json();
  const manage = (repo: string, extra: Record<string, unknown> = { branchPrefix: 'feature/' }) =>
    call('PUT', '/api/managed-repos', { path: repo, ...extra });
  return { ...t, call, item, manage };
}

describe('naming', () => {
  it('slugifies titles', () => {
    expect(slugify('Fix the  Login Bug!!')).toBe('fix-the-login-bug');
    expect(slugify('Café déjà vu')).toBe('cafe-deja-vu');
    expect(slugify('x'.repeat(100)).length).toBe(40);
    expect(slugify('!!!')).toBe('');
  });
  it('builds a safe name from key and title', () => {
    expect(worktreeName('PROJ-1', 'Add search')).toBe('PROJ-1-add-search');
    expect(worktreeName('a.b..c', 'x')).toBe('a-b-c-x');
    expect(worktreeName('K-1', '???')).toBe('K-1');
  });
});

describe('create worktree', () => {
  it('fetches, then creates <root>/.worktrees/<repo>/<key>-<slug> on <prefix><key>-<slug> from origin/<base>', async () => {
    const f = await fixture();
    const { app, call, item, manage } = await boot(f.projects);
    await manage(f.repo);
    // a commit lands on origin after the clone: the fetch must pick it up
    await git(f.seed, 'commit', '-q', '--allow-empty', '-m', 'two');
    await git(f.seed, 'push', '-q', f.origin, 'main');
    const wi = await item('PROJ-7', 'Add Search Box');

    const res = await call('POST', `/api/work-items/${wi.id}/worktrees`, { repoPath: f.repo });
    expect(res.statusCode).toBe(201);
    const [link] = res.json();
    const wtPath = path.join(f.projects, '.worktrees', 'app', 'PROJ-7-add-search-box');
    expect(link).toMatchObject({
      repoPath: f.repo, repoName: 'app', branch: 'feature/PROJ-7-add-search-box', worktreePath: wtPath,
      state: 'ok', liveBranch: 'feature/PROJ-7-add-search-box', managed: true,
    });
    expect(fs.existsSync(path.join(wtPath, '.git'))).toBe(true);
    expect(await git(wtPath, 'rev-parse', 'HEAD')).toBe(await git(f.seed, 'rev-parse', 'HEAD')); // includes "two"
    expect(await git(wtPath, 'config', '--get', 'branch.feature/PROJ-7-add-search-box.merge').catch(() => '')).toBe(''); // no tracking

    // persisted: reload via a fresh request, and lastActivityAt moved
    expect((await call('GET', `/api/work-items/${wi.id}/links`)).json()).toHaveLength(1);
    expect((await call('GET', `/api/work-items/${wi.id}`)).json().lastActivityAt).toBeGreaterThanOrEqual(wi.lastActivityAt);
    await app.close();
  });

  it('creates the edited branch in the usual folder from origin/<base> and links it', async () => {
    const f = await fixture();
    const { app, call, item, manage } = await boot(f.projects);
    await manage(f.repo);
    const wi = await item('K-10', 'Custom Name');
    const res = await call('POST', `/api/work-items/${wi.id}/worktrees`, { repoPath: f.repo, branch: 'bugfix/my-own-name' });
    expect(res.statusCode).toBe(201);
    const wtPath = path.join(f.projects, '.worktrees', 'app', 'K-10-custom-name');
    expect(res.json()[0]).toMatchObject({ branch: 'bugfix/my-own-name', worktreePath: wtPath, state: 'ok', liveBranch: 'bugfix/my-own-name' });
    expect(await git(wtPath, 'rev-parse', 'HEAD')).toBe(await git(f.seed, 'rev-parse', 'HEAD'));
    expect(await git(wtPath, 'config', '--get', 'branch.bugfix/my-own-name.merge').catch(() => '')).toBe('');
    await app.close();
  });

  it('rejects an invalid custom branch name and creates nothing', async () => {
    const f = await fixture();
    const { app, call, item, manage } = await boot(f.projects);
    await manage(f.repo);
    const wi = await item('K-11', 'bad name');
    const res = await call('POST', `/api/work-items/${wi.id}/worktrees`, { repoPath: f.repo, branch: 'no..good' });
    expect(res.statusCode).toBe(400);
    expect(res.json().error).toBe('invalid_branch');
    expect(fs.existsSync(path.join(f.projects, '.worktrees'))).toBe(false);
    await app.close();
  });

  it('reports collisions on a custom branch name and overwrites nothing', async () => {
    const f = await fixture();
    const { app, call, item, manage } = await boot(f.projects);
    await manage(f.repo);
    await git(f.repo, 'branch', 'taken');
    const wi = await item('K-12', 'collide custom');
    const exists = await call('POST', `/api/work-items/${wi.id}/worktrees`, { repoPath: f.repo, branch: 'taken' });
    expect(exists.statusCode).toBe(409);
    expect(exists.json().error).toBe('branch_exists');

    const target = path.join(f.projects, '.worktrees', 'app', 'K-12-collide-custom');
    fs.mkdirSync(target, { recursive: true });
    const path_ = await call('POST', `/api/work-items/${wi.id}/worktrees`, { repoPath: f.repo, branch: 'fresh' });
    expect(path_.json().error).toBe('path_exists');
    expect(await git(f.repo, 'branch', '--list', 'fresh')).toBe('');
    expect((await call('GET', `/api/work-items/${wi.id}/links`)).json()).toHaveLength(0);
    await app.close();
  });

  it('refuses a Repository that is not Managed, and creates nothing', async () => {
    const f = await fixture();
    const { app, call, item } = await boot(f.projects);
    const wi = await item('K-1', 'thing');
    const res = await call('POST', `/api/work-items/${wi.id}/worktrees`, { repoPath: f.repo });
    expect(res.statusCode).toBe(403);
    expect(res.json().error).toBe('not_managed');
    expect(fs.existsSync(path.join(f.projects, '.worktrees'))).toBe(false);
    expect((await call('POST', `/api/work-items/${wi.id}/links`, { repoPath: f.repo, worktreePath: f.repo })).json().error).toBe('not_managed');
    await app.close();
  });

  it('supports multiple Links per Work Item across repositories', async () => {
    const f1 = await fixture('api');
    const f2 = await fixture('web');
    // put both repos under one Projects Root
    const web = path.join(f1.projects, 'web');
    fs.cpSync(f2.repo, web, { recursive: true });
    const { app, call, item, manage } = await boot(f1.projects);
    await manage(f1.repo, { branchPrefix: 'feat/' });
    await manage(web, { branchPrefix: '' });
    const wi = await item('K-2', 'cross repo');
    expect((await call('POST', `/api/work-items/${wi.id}/worktrees`, { repoPath: f1.repo })).statusCode).toBe(201);
    const second = await call('POST', `/api/work-items/${wi.id}/worktrees`, { repoPath: web });
    expect(second.statusCode).toBe(201);
    const links = second.json();
    expect(links.map((l: { repoName: string; branch: string }) => [l.repoName, l.branch])).toEqual([
      ['api', 'feat/K-2-cross-repo'], ['web', 'K-2-cross-repo'],
    ]);
    await app.close();
  });

  it('reports a path collision explicitly and overwrites nothing', async () => {
    const f = await fixture();
    const { app, call, item, manage } = await boot(f.projects);
    await manage(f.repo);
    const wi = await item('K-3', 'collide');
    const target = path.join(f.projects, '.worktrees', 'app', 'K-3-collide');
    fs.mkdirSync(target, { recursive: true });
    fs.writeFileSync(path.join(target, 'precious.txt'), 'keep me');
    const res = await call('POST', `/api/work-items/${wi.id}/worktrees`, { repoPath: f.repo });
    expect(res.statusCode).toBe(409);
    expect(res.json().error).toBe('path_exists');
    expect(fs.readFileSync(path.join(target, 'precious.txt'), 'utf8')).toBe('keep me');
    expect(await git(f.repo, 'branch', '--list', 'feature/K-3-collide')).toBe(''); // no branch left behind
    await app.close();
  });

  it('reports a branch collision explicitly', async () => {
    const f = await fixture();
    const { app, call, item, manage } = await boot(f.projects);
    await manage(f.repo);
    await git(f.repo, 'branch', 'feature/K-4-collide');
    const wi = await item('K-4', 'collide');
    const res = await call('POST', `/api/work-items/${wi.id}/worktrees`, { repoPath: f.repo });
    expect(res.statusCode).toBe(409);
    expect(res.json().error).toBe('branch_exists');
    expect(fs.existsSync(path.join(f.projects, '.worktrees', 'app', 'K-4-collide'))).toBe(false);
    await app.close();
  });

  it('a second attempt for the same Work Item and repo hits the collision, not a duplicate link', async () => {
    const f = await fixture();
    const { app, call, item, manage } = await boot(f.projects);
    await manage(f.repo);
    const wi = await item('K-5', 'twice');
    await call('POST', `/api/work-items/${wi.id}/worktrees`, { repoPath: f.repo });
    const again = await call('POST', `/api/work-items/${wi.id}/worktrees`, { repoPath: f.repo });
    expect(again.statusCode).toBe(409);
    expect((await call('GET', `/api/work-items/${wi.id}/links`)).json()).toHaveLength(1);
    await app.close();
  });

  it('rejects an invalid branch name from the prefix', async () => {
    const f = await fixture();
    const { app, call, item, manage } = await boot(f.projects);
    await manage(f.repo, { branchPrefix: 'a/' });
    const wi = await item('K-6', 'ok');
    // `git check-ref-format` is the final guard even for names the schema allowed
    await app.ctx.db.sqlite.prepare("update managed_repos set branch_prefix = 'bad..prefix/'").run();
    const res = await call('POST', `/api/work-items/${wi.id}/worktrees`, { repoPath: f.repo });
    expect(res.statusCode).toBe(400);
    expect(res.json().error).toBe('invalid_branch');
    await app.close();
  });

  it('surfaces fetch failures and a missing base branch without creating anything', async () => {
    const f = await fixture();
    const { app, call, item, manage } = await boot(f.projects);
    await manage(f.repo, { branchPrefix: 'x/', baseBranch: 'nope' });
    const wi = await item('K-7', 'base');
    const noBase = await call('POST', `/api/work-items/${wi.id}/worktrees`, { repoPath: f.repo });
    expect(noBase.json().error).toBe('base_missing');

    await manage(f.repo, { branchPrefix: 'x/', baseBranch: 'main' });
    rm(f.origin); // origin vanishes
    const noFetch = await call('POST', `/api/work-items/${wi.id}/worktrees`, { repoPath: f.repo });
    expect(noFetch.statusCode).toBe(502);
    expect(noFetch.json().error).toBe('fetch_failed');
    expect(fs.existsSync(path.join(f.projects, '.worktrees'))).toBe(false);
    await app.close();
  });

  it('asks for a base branch when origin/HEAD is unknown', async () => {
    const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'aiw-wt-')));
    roots.push(base);
    const projects = path.join(base, 'projects');
    const repo = path.join(projects, 'r');
    fs.mkdirSync(repo, { recursive: true });
    await git(repo, 'init', '-q', '-b', 'main');
    await git(repo, 'commit', '-q', '--allow-empty', '-m', 'x');
    const { app, call, item, manage } = await boot(projects);
    await manage(repo);
    const wi = await item('K-8', 'x');
    expect((await call('POST', `/api/work-items/${wi.id}/worktrees`, { repoPath: repo })).json().error).toBe('no_base_branch');
    await app.close();
  });
});

describe('attach existing worktree', () => {
  let f: Awaited<ReturnType<typeof fixture>>;
  beforeEach(async () => { f = await fixture(); });

  it('links a registered worktree using its live branch', async () => {
    const { app, call, item, manage } = await boot(f.projects);
    await manage(f.repo);
    const wtPath = path.join(f.projects, 'elsewhere');
    await git(f.repo, 'worktree', 'add', '-q', '-b', 'my-branch', wtPath);
    const wi = await item('K-9', 'attach');
    const res = await call('POST', `/api/work-items/${wi.id}/links`, { repoPath: f.repo, worktreePath: wtPath });
    expect(res.statusCode).toBe(201);
    expect(res.json()[0]).toMatchObject({ branch: 'my-branch', worktreePath: wtPath, state: 'ok' });
    await app.close();
  });

  it('refuses unknown paths, the main checkout, detached HEADs, and double-linking', async () => {
    const { app, call, item, manage } = await boot(f.projects);
    await manage(f.repo);
    const wi = await item('K-10', 'a');
    const other = await item('K-11', 'b');
    const attach = (id: number, wt: string) => call('POST', `/api/work-items/${id}/links`, { repoPath: f.repo, worktreePath: wt });

    expect((await attach(wi.id, '/not/a/worktree')).json().error).toBe('not_a_worktree');
    expect((await attach(wi.id, f.repo)).json().error).toBe('is_main_checkout');

    const detached = path.join(f.projects, 'det');
    await git(f.repo, 'worktree', 'add', '-q', '--detach', detached);
    expect((await attach(wi.id, detached)).json().error).toBe('detached_head');

    const ok = path.join(f.projects, 'ok');
    await git(f.repo, 'worktree', 'add', '-q', '-b', 'okb', ok);
    expect((await attach(wi.id, ok)).statusCode).toBe(201);
    const dup = await attach(other.id, ok);
    expect(dup.statusCode).toBe(409);
    expect(dup.json().message).toContain('K-10');
    await app.close();
  });
});

describe('dangling links (ADR-0001)', () => {
  it('shows vanished worktrees and repos as dangling instead of crashing, and recovers', async () => {
    const f = await fixture();
    const { app, call, item, manage } = await boot(f.projects);
    await manage(f.repo);
    const wi = await item('K-12', 'vanish');
    const wtPath = (await call('POST', `/api/work-items/${wi.id}/worktrees`, { repoPath: f.repo })).json()[0].worktreePath;

    // deleted outside the app, git not yet pruned
    rm(wtPath);
    let [l] = (await call('GET', `/api/work-items/${wi.id}/links`)).json();
    expect(l).toMatchObject({ state: 'dangling', reason: 'worktree_missing', liveBranch: null });

    // pruned: git no longer knows it
    await git(f.repo, 'worktree', 'prune');
    [l] = (await call('GET', `/api/work-items/${wi.id}/links`)).json();
    expect(l).toMatchObject({ state: 'dangling', reason: 'worktree_unregistered' });

    // the whole repository goes away
    rm(f.repo);
    const res = await call('GET', `/api/work-items/${wi.id}/links`);
    expect(res.statusCode).toBe(200);
    expect(res.json()[0]).toMatchObject({ state: 'dangling', reason: 'repo_missing' });
    await app.close();
  });

  it('reports the live branch when it was switched outside the app, and unlink leaves the worktree alone', async () => {
    const f = await fixture();
    const { app, call, item, manage } = await boot(f.projects);
    await manage(f.repo);
    const wi = await item('K-13', 'switch');
    const [link] = (await call('POST', `/api/work-items/${wi.id}/worktrees`, { repoPath: f.repo })).json();
    await git(link.worktreePath, 'switch', '-q', '-c', 'other-branch');
    const [live] = (await call('GET', `/api/work-items/${wi.id}/links`)).json();
    expect(live).toMatchObject({ state: 'ok', branch: link.branch, liveBranch: 'other-branch' });

    expect((await call('DELETE', `/api/links/${link.id}`)).statusCode).toBe(204);
    expect(fs.existsSync(link.worktreePath)).toBe(true);
    expect((await call('GET', `/api/work-items/${wi.id}/links`)).json()).toEqual([]);
    expect((await call('DELETE', `/api/links/${link.id}`)).statusCode).toBe(404);
    await app.close();
  });

  it('cascades links when the Work Item is deleted', async () => {
    const f = await fixture();
    const { app, call, item, manage } = await boot(f.projects);
    await manage(f.repo);
    const wi = await item('K-14', 'cascade');
    await call('POST', `/api/work-items/${wi.id}/worktrees`, { repoPath: f.repo });
    await call('DELETE', `/api/work-items/${wi.id}`);
    expect((app.ctx.db.sqlite.prepare('select count(*) n from links').get() as { n: number }).n).toBe(0);
    await app.close();
  });
});

type BranchRow = { name: string; local: boolean; remote: boolean; disabled: boolean; reason: string | null };

describe('existing branches', () => {
  async function remoteBranch(f: Awaited<ReturnType<typeof fixture>>, name: string) {
    await git(f.seed, 'checkout', '-q', '-b', name);
    await git(f.seed, 'commit', '-q', '--allow-empty', '-m', `on ${name}`);
    await git(f.seed, 'push', '-q', f.origin, name);
    await git(f.seed, 'checkout', '-q', 'main');
  }
  const branches = (call: Awaited<ReturnType<typeof boot>>['call'], id: number, repo: string, fetch = false) =>
    call('GET', `/api/work-items/${id}/branches?repoPath=${encodeURIComponent(repo)}${fetch ? '&fetch=1' : ''}`);

  it('lists local and remote branches merged by name, disabling checked-out and linked ones', async () => {
    const f = await fixture();
    const { app, call, item, manage } = await boot(f.projects);
    await manage(f.repo);
    await remoteBranch(f, 'remote-only');
    await git(f.repo, 'fetch', '-q', 'origin');
    await git(f.repo, 'branch', 'local-only');
    const other = path.join(f.base, 'other-wt');
    await git(f.repo, 'worktree', 'add', '-q', other, '-b', 'in-worktree');
    const wi = await item('K-20', 'list');
    const second = await item('K-21', 'other');
    await git(f.repo, 'branch', 'linked-here');
    await git(f.repo, 'branch', 'linked-else');
    await call('POST', `/api/work-items/${wi.id}/worktrees`, { repoPath: f.repo, existingBranch: 'linked-here' });
    await call('POST', `/api/work-items/${second.id}/worktrees`, { repoPath: f.repo, existingBranch: 'linked-else' });

    const res = await branches(call, wi.id, f.repo);
    expect(res.statusCode).toBe(200);
    const list = (res.json() as { branches: BranchRow[] }).branches as { name: string; local: boolean; remote: boolean; disabled: boolean; reason: string | null }[];
    const by = Object.fromEntries(list.map((b) => [b.name, b]));
    expect(list.map((b) => b.name)).toEqual([...new Set(list.map((b) => b.name))]);
    expect(by['HEAD']).toBeUndefined();
    expect(by['remote-only']).toMatchObject({ local: false, remote: true, disabled: false, reason: null });
    expect(by['local-only']).toMatchObject({ local: true, remote: false, disabled: false });
    expect(by['main']).toMatchObject({ local: true, remote: true, disabled: true });
    expect(by['main']!.reason).toContain(f.repo);
    expect(by['in-worktree']).toMatchObject({ disabled: true });
    expect(by['in-worktree']!.reason).toContain(other);
    expect(by['linked-here']).toMatchObject({ disabled: true });
    expect(by['linked-else']!.disabled).toBe(true);
    await app.close();
  });

  it('fetches before listing so a branch pushed after the clone appears', async () => {
    const f = await fixture();
    const { app, call, item, manage } = await boot(f.projects);
    await manage(f.repo);
    const wi = await item('K-30', 'fresh');
    await remoteBranch(f, 'pushed-later');
    const stale = (await branches(call, wi.id, f.repo)).json();
    expect(stale.branches.map((b: { name: string }) => b.name)).not.toContain('pushed-later');
    expect(stale.fetchError).toBeNull();
    const fresh = (await branches(call, wi.id, f.repo, true)).json();
    expect(fresh.branches.find((b: { name: string }) => b.name === 'pushed-later')).toMatchObject({ remote: true, local: false });
    expect(fresh.fetchError).toBeNull();
    await app.close();
  });

  it('reports a failed fetch without failing the listing', async () => {
    const f = await fixture();
    const { app, call, item, manage } = await boot(f.projects);
    await manage(f.repo);
    const wi = await item('K-31', 'offline');
    await git(f.repo, 'remote', 'set-url', 'origin', path.join(f.base, 'missing.git'));
    const res = await branches(call, wi.id, f.repo, true);
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(typeof body.fetchError).toBe('string');
    expect(body.branches.map((b: { name: string }) => b.name)).toContain('main');
    await app.close();
  });

  it('keeps a branch linked only to another Work Item selectable once its worktree is gone', async () => {
    const f = await fixture();
    const { app, call, item, manage } = await boot(f.projects);
    await manage(f.repo);
    const a = await item('K-22', 'a');
    const b = await item('K-23', 'b');
    await git(f.repo, 'branch', 'shared');
    const created = await call('POST', `/api/work-items/${a.id}/worktrees`, { repoPath: f.repo, existingBranch: 'shared' });
    const wtPath = created.json()[0].worktreePath as string;
    await git(f.repo, 'worktree', 'remove', '--force', wtPath);
    const res = (await branches(call, b.id, f.repo)).json().branches as { name: string; disabled: boolean }[];
    expect(res.find((x) => x.name === 'shared')!.disabled).toBe(false);
    const own = (await branches(call, a.id, f.repo)).json().branches as { name: string; disabled: boolean; reason: string }[];
    const mine = own.find((x) => x.name === 'shared')!;
    expect(mine.disabled).toBe(true);
    expect(mine.reason).toContain('linked to this Work Item');
    await app.close();
  });

  it('creates from a remote-only branch as a local branch tracking origin/<name>', async () => {
    const f = await fixture();
    const { app, call, item, manage } = await boot(f.projects);
    await manage(f.repo);
    await remoteBranch(f, 'feature/remote');
    const wi = await item('K-24', 'From Remote');
    const res = await call('POST', `/api/work-items/${wi.id}/worktrees`, { repoPath: f.repo, existingBranch: 'feature/remote' });
    expect(res.statusCode).toBe(201);
    const wtPath = path.join(f.projects, '.worktrees', 'app', 'K-24-from-remote');
    expect(res.json()[0]).toMatchObject({ branch: 'feature/remote', worktreePath: wtPath, state: 'ok', liveBranch: 'feature/remote' });
    expect(await git(wtPath, 'rev-parse', 'HEAD')).toBe(await git(f.seed, 'rev-parse', 'feature/remote'));
    expect(await git(f.repo, 'config', '--get', 'branch.feature/remote.remote')).toBe('origin');
    expect(await git(f.repo, 'config', '--get', 'branch.feature/remote.merge')).toBe('refs/heads/feature/remote');
    await app.close();
  });

  it('checks out an existing local branch untouched, without pulling or resetting', async () => {
    const f = await fixture();
    const { app, call, item, manage } = await boot(f.projects);
    await manage(f.repo);
    await remoteBranch(f, 'stale');
    await git(f.repo, 'fetch', '-q', 'origin');
    await git(f.repo, 'branch', 'stale', 'origin/stale');
    const before = await git(f.repo, 'rev-parse', 'stale');
    await git(f.seed, 'checkout', '-q', 'stale');
    await git(f.seed, 'commit', '-q', '--allow-empty', '-m', 'newer');
    await git(f.seed, 'push', '-q', f.origin, 'stale');
    const wi = await item('K-25', 'Local');
    const res = await call('POST', `/api/work-items/${wi.id}/worktrees`, { repoPath: f.repo, existingBranch: 'stale' });
    expect(res.statusCode).toBe(201);
    expect(await git(f.repo, 'rev-parse', 'stale')).toBe(before);
    expect(await git(res.json()[0].worktreePath, 'rev-parse', 'HEAD')).toBe(before);
    await app.close();
  });

  it('rejects a branch checked out elsewhere, an unknown branch, and both fields at once', async () => {
    const f = await fixture();
    const { app, call, item, manage } = await boot(f.projects);
    await manage(f.repo);
    const wi = await item('K-26', 'Reject');
    const taken = await call('POST', `/api/work-items/${wi.id}/worktrees`, { repoPath: f.repo, existingBranch: 'main' });
    expect(taken.statusCode).toBe(409);
    expect(taken.json().error).toBe('branch_unavailable');
    const unknown = await call('POST', `/api/work-items/${wi.id}/worktrees`, { repoPath: f.repo, existingBranch: 'nope' });
    expect(unknown.statusCode).toBe(404);
    expect(unknown.json().error).toBe('unknown_branch');
    const both = await call('POST', `/api/work-items/${wi.id}/worktrees`, { repoPath: f.repo, existingBranch: 'main', branch: 'x' });
    expect(both.statusCode).toBe(400);
    expect(fs.existsSync(path.join(f.projects, '.worktrees'))).toBe(false);
    expect((await call('GET', `/api/work-items/${wi.id}/links`)).json()).toHaveLength(0);
    await app.close();
  });
});
