import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { buildApp, type AppOptions } from './app.ts';
import { ExecError, type ExecResult, type Runner } from './exec.ts';
import { ForgeCliError, type OpenMergeRequestListing, type AuthStatus, type CreateMergeRequestInput, type ForgeAdapter, type MergeRequestActivity, type MergeRequestSnapshot } from './forge.ts';
import { createMemorySecretStore } from './secrets.ts';

export const PORT = 4011;
export const HOST = { host: `127.0.0.1:${PORT}` };

/** Fake process runner: map "cmd arg arg" prefixes to results; unlisted commands behave as not installed. */
export function fakeRunner(
  responses: Record<string, Partial<ExecResult>> = {},
): Runner & { calls: string[][]; launches: Array<{ argv: string[]; cwd?: string }> } {
  const calls: string[][] = [];
  const launches: Array<{ argv: string[]; cwd?: string }> = [];
  return {
    calls,
    launches,
    async launch(cmd, args, opts) {
      launches.push({ argv: [cmd, ...args], cwd: opts?.cwd });
      const known = Object.keys(responses).some((k) => k === cmd || k.startsWith(`${cmd} `));
      if (!known) throw new ExecError(`failed to run ${cmd}: ENOENT`, 'spawn', cmd, args);
    },
    async run(cmd, args) {
      calls.push([cmd, ...args]);
      const key = Object.keys(responses).find((k) => [cmd, ...args].join(' ').startsWith(k));
      if (!key) throw new ExecError(`failed to run ${cmd}: ENOENT`, 'spawn', cmd, args);
      return { stdout: '', stderr: '', exitCode: 0, ...responses[key] };
    },
  };
}

export function fakeForge(
  cli: 'glab' | 'gh',
  version: string | null,
  auth: AuthStatus = { ok: true, detail: 'ok' },
): ForgeAdapter & { created: CreateMergeRequestInput[]; nextNumber: number; failWith: string | null; snapshot: MergeRequestSnapshot | null; reads: number; activity: MergeRequestActivity | null; activityCalls: number[]; logs: Record<string, string>; open: OpenMergeRequestListing; listCalls: string[] } {
  const f = {
    cli,
    created: [] as CreateMergeRequestInput[],
    nextNumber: 41,
    failWith: null as string | null,
    snapshot: null as MergeRequestSnapshot | null,
    reads: 0,
    activity: null as MergeRequestActivity | null,
    activityCalls: [] as number[],
    logs: {} as Record<string, string>,
    open: { viewer: { login: 'me', emails: ['me@example.com'] }, mergeRequests: [] } as OpenMergeRequestListing,
    listCalls: [] as string[],
    async listOpenMergeRequests(cwd: string) {
      f.listCalls.push(cwd);
      if (f.failWith) throw new ForgeCliError(f.failWith);
      return f.open;
    },
    async readMergeRequest() {
      f.reads++;
      if (f.failWith) throw new ForgeCliError(f.failWith);
      if (!f.snapshot) throw new ForgeCliError('no snapshot configured');
      return f.snapshot;
    },
    async readMergeRequestActivity(_cwd: string, number: number) {
      f.activityCalls.push(number);
      if (f.failWith) throw new ForgeCliError(f.failWith);
      return f.activity ?? { title: '', url: '', opened: false, merged: false, closed: false, comments: [], lastAt: 0 };
    },
    async readJobLog(_cwd: string, jobId: string) {
      if (f.failWith) throw new ForgeCliError(f.failWith);
      return { tail: f.logs[jobId] ?? '', truncated: false };
    },
    version: async () => version,
    authStatus: async () => auth,
    async createMergeRequest(i: CreateMergeRequestInput) {
      if (f.failWith) throw new ForgeCliError(f.failWith);
      f.created.push(i);
      const number = f.nextNumber++;
      return { number, url: cli === 'glab' ? `https://git.corp.example/team/app/-/merge_requests/${number}` : `https://github.com/me/app/pull/${number}` };
    },
  };
  return f;
}

export async function testApp(opts: Partial<AppOptions> = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aiw-test-'));
  const app = await buildApp({
    port: PORT,
    dbPath: ':memory:',
    configPath: path.join(dir, 'config.json'),
    archiveRoot: path.join(dir, 'archive'),
    secrets: createMemorySecretStore(),
    runner: fakeRunner(),
    glab: fakeForge('glab', 'glab 1.0'),
    gh: fakeForge('gh', 'gh 2.0'),
    ...opts,
  });
  app.addHook('onClose', async () => fs.rmSync(dir, { recursive: true, force: true }));
  return { app, dir, configPath: path.join(dir, 'config.json'), archiveRoot: path.join(dir, 'archive') };
}
