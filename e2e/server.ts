/**
 * The app as the smoke test sees it: real server, real SQLite, real git against throwaway
 * repositories, but glab/gh replaced by in-memory fakes and secrets kept in memory.
 * Never touches ~/.aiworkplace.
 */
import fs from 'node:fs';
import path from 'node:path';
import { buildApp } from '../server/app.ts';
import { ConfigStore, defaultSettings } from '../server/config.ts';
import { createRunner } from '../server/exec.ts';
import { createMemorySecretStore } from '../server/secrets.ts';
import { fakeForge } from '../server/testutil.ts';

const dir = process.env.E2E_DIR;
const port = Number(process.env.E2E_PORT ?? 4173);
if (!dir) throw new Error('E2E_DIR is required');

fs.rmSync(dir, { recursive: true, force: true });
fs.mkdirSync(dir, { recursive: true });

const runner = createRunner();
async function git(cwd: string, ...args: string[]) {
  const r = await runner.run('git', ['-c', 'user.name=E2E', '-c', 'user.email=e2e@example.test', '-c', 'commit.gpgsign=false', ...args], { cwd });
  if (r.exitCode !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}`);
}

// A bare "origin", and a clone of it under the Projects Root.
const seed = path.join(dir, 'seed');
const origin = path.join(dir, 'origin.git');
const projects = path.join(dir, 'projects');
fs.mkdirSync(seed);
await git(seed, 'init', '-q', '-b', 'main');
fs.writeFileSync(path.join(seed, 'README.md'), '# app\n');
await git(seed, 'add', '.');
await git(seed, 'commit', '-q', '-m', 'initial commit');
await git(dir, 'clone', '-q', '--bare', seed, origin);
fs.mkdirSync(projects);
await git(projects, 'clone', '-q', origin, 'app');
await git(path.join(projects, 'app'), 'config', 'user.name', 'E2E');
await git(path.join(projects, 'app'), 'config', 'user.email', 'e2e@example.test');
await git(path.join(projects, 'app'), 'config', 'commit.gpgsign', 'false');

const configPath = path.join(dir, 'config.json');
new ConfigStore(configPath).save({ ...defaultSettings(), projectsRoot: projects });

const glab = fakeForge('glab', 'glab 1.50.0');
glab.snapshot = {
  mr: {
    state: 'open', draft: false, title: 'E2E-1: Smoke test', url: 'https://git.example.test/team/app/-/merge_requests/41',
    sourceBranch: 'feature/E2E-1-smoke-test', targetBranch: 'main', hasConflicts: false, mergeStatus: 'Pipeline must pass',
    unresolvedThreads: 2, updatedAt: null,
  },
  pipeline: {
    id: '7001', status: 'failed', url: 'https://git.example.test/team/app/-/pipelines/7001',
    stages: [
      { name: 'build', status: 'success', jobs: [{ id: '900', name: 'compile', status: 'success', url: null, allowFailure: false }] },
      { name: 'test', status: 'failed', jobs: [{ id: '902', name: 'unit', status: 'failed', url: 'https://git.example.test/team/app/-/jobs/902', allowFailure: false }] },
    ],
  },
  pipelineError: null,
};
glab.logs['902'] = 'Running unit tests\nFAIL src/search.test.ts\n  expected 3 to equal 4\nERROR: Job failed: exit code 1';

// An open Merge Request opened outside the app: matches no Link, so discovery puts it in the Inbox.
glab.open = {
  viewer: { login: 'me', emails: ['e2e@example.test'] },
  mergeRequests: [{
    number: 77, title: 'Adopt me', url: 'https://git.example.test/team/app/-/merge_requests/77', draft: false,
    sourceBranch: 'feature/adopt-me', updatedAt: new Date().toISOString(), authorLogin: 'me', assigneeLogins: [],
    commits: [{ authorEmails: ['e2e@example.test'], message: 'Start adopting' }],
  }],
};

const app = await buildApp({
  port,
  dbPath: path.join(dir, 'db.sqlite'),
  configPath,
  archiveRoot: path.join(dir, 'archive'),
  secrets: createMemorySecretStore(),
  runner,
  glab,
  gh: fakeForge('gh', 'gh version 2.60.0 (2026-01-01)'),
  webDir: path.join(import.meta.dirname, '..', 'dist', 'web'),
  watchIntervalMs: 2_000,
});
await app.listen({ host: '127.0.0.1', port });
console.log(`e2e server ready on ${port} (data in ${dir})`);
