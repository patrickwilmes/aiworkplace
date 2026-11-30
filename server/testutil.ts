import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { buildApp, type AppOptions } from './app.ts';
import { ExecError, type ExecResult, type Runner } from './exec.ts';
import type { AuthStatus, ForgeAdapter } from './forge.ts';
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

export function fakeForge(cli: 'glab' | 'gh', version: string | null, auth: AuthStatus = { ok: true, detail: 'ok' }): ForgeAdapter {
  return { cli, version: async () => version, authStatus: async () => auth };
}

export async function testApp(opts: Partial<AppOptions> = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aiw-test-'));
  const app = await buildApp({
    port: PORT,
    dbPath: ':memory:',
    configPath: path.join(dir, 'config.json'),
    secrets: createMemorySecretStore(),
    runner: fakeRunner(),
    glab: fakeForge('glab', 'glab 1.0'),
    gh: fakeForge('gh', 'gh 2.0'),
    ...opts,
  });
  app.addHook('onClose', async () => fs.rmSync(dir, { recursive: true, force: true }));
  return { app, dir, configPath: path.join(dir, 'config.json') };
}
