import type { Runner } from './exec.ts';
import { ExecError } from './exec.ts';

export interface AuthStatus {
  ok: boolean;
  detail: string;
}

/** Adapter over a forge CLI. Everything that talks to glab/gh goes through this so tests use fakes. */
export interface ForgeAdapter {
  readonly cli: 'glab' | 'gh';
  version(): Promise<string | null>; // null = not installed
  authStatus(hosts?: readonly string[]): Promise<AuthStatus>;
}

const firstLine = (s: string) => s.split('\n').find((l) => l.trim())?.trim() ?? '';

function cliAdapter(cli: 'glab' | 'gh', runner: Runner): ForgeAdapter {
  return {
    cli,
    async version() {
      try {
        const r = await runner.run(cli, ['--version'], { timeoutMs: 10_000 });
        return r.exitCode === 0 ? firstLine(r.stdout) : null;
      } catch (e) {
        if (e instanceof ExecError && e.kind === 'spawn') return null;
        throw e;
      }
    },
    async authStatus(hosts = []) {
      const targets = cli === 'glab' && hosts.length ? hosts : [undefined];
      const failures: string[] = [];
      for (const host of targets) {
        const args = ['auth', 'status', ...(host ? ['--hostname', host] : [])];
        try {
          const r = await runner.run(cli, args, { timeoutMs: 15_000 });
          if (r.exitCode !== 0) failures.push(host ? `${host}: not logged in` : 'not logged in');
        } catch (e) {
          failures.push(e instanceof Error ? e.message : String(e));
        }
      }
      return failures.length
        ? { ok: false, detail: failures.join('; ') }
        : { ok: true, detail: targets[0] ? `Logged in to ${targets.join(', ')}` : 'Logged in' };
    },
  };
}

export const createGlabAdapter = (runner: Runner) => cliAdapter('glab', runner);
export const createGhAdapter = (runner: Runner) => cliAdapter('gh', runner);
