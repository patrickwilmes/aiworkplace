import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRunner } from './exec.ts';
import type { AppOptions } from './app.ts';
import { HOST, testApp } from './testutil.ts';

export const rm = (p: string) => fs.rmSync(p, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
export const runner = createRunner();

export async function git(cwd: string, ...args: string[]) {
  const r = await runner.run('git', ['-c', 'user.name=Tester', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', ...args], { cwd });
  if (r.exitCode !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}`);
  return r.stdout.trim();
}

/** Repo-level identity so commits made *by the app* do not depend on the machine's global git config. */
export async function configureIdentity(dir: string) {
  await git(dir, 'config', 'user.name', 'Tester');
  await git(dir, 'config', 'user.email', 't@t');
  await git(dir, 'config', 'commit.gpgsign', 'false');
}

const roots: string[] = [];
export const cleanupFixtures = () => roots.splice(0).forEach(rm);

/** A local bare origin, a clone under `projects/app`, and a linked worktree `wt` on branch `feat`. */
export async function fixture(files: Record<string, string> = { 'f.txt': 'one\n' }) {
  const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'aiw-fx-')));
  roots.push(base);
  const seed = path.join(base, 'seed');
  fs.mkdirSync(seed);
  await git(seed, 'init', '-q', '-b', 'main');
  for (const [name, content] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(seed, name)), { recursive: true });
    fs.writeFileSync(path.join(seed, name), content);
  }
  await git(seed, 'add', '.');
  await git(seed, 'commit', '-q', '-m', 'initial');
  const origin = path.join(base, 'origin.git');
  await git(base, 'clone', '-q', '--bare', seed, origin);
  const projects = path.join(base, 'projects');
  fs.mkdirSync(projects);
  await git(projects, 'clone', '-q', origin, 'app');
  const repo = path.join(projects, 'app');
  await configureIdentity(repo);
  const wt = path.join(base, 'wt');
  await git(repo, 'worktree', 'add', '-q', '--no-track', wt, '-b', 'feat', 'origin/main');
  return { base, seed, origin, projects, repo, wt };
}

export type Fixture = Awaited<ReturnType<typeof fixture>>;

/** An app whose Projects Root is the fixture, with `wt` linked to a new Work Item. */
export async function bootLinked(f: Fixture, opts: Partial<AppOptions> = {}) {
  const t = await testApp({ runner, ...opts });
  const call = (method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE', url: string, payload?: Record<string, unknown>) =>
    t.app.inject({ method, url, headers: HOST, payload });
  const s = (await call('GET', '/api/settings')).json();
  await call('PUT', '/api/settings', { ...s, jiraTokenSet: undefined, projectsRoot: f.projects });
  await call('PUT', '/api/managed-repos', { path: f.repo, branchPrefix: '' });
  const wi = (await call('POST', '/api/work-items', { key: 'K-1', title: 'work' })).json();
  const [link] = (await call('POST', `/api/work-items/${wi.id}/links`, { repoPath: f.repo, worktreePath: f.wt })).json();
  return { ...t, call, wi, link, base: `/api/links/${link.id}` };
}
