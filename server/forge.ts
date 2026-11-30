import type { Runner } from './exec.ts';
import { ExecError } from './exec.ts';

export interface AuthStatus {
  ok: boolean;
  detail: string;
}

export interface CreateMergeRequestInput {
  /** Repository checkout to run in (its `origin` identifies the project). */
  cwd: string;
  title: string;
  description: string;
  sourceBranch: string;
  targetBranch: string;
  draft: boolean;
}

export interface CreatedMergeRequest {
  /** Forge-local number (GitLab iid / GitHub PR number). */
  number: number;
  url: string;
}

/**
 * Adapter over a forge CLI. Deliberately has no way to merge, approve or close anything:
 * this app only ever opens and reads Merge Requests.
 *
 Everything that talks to glab/gh goes through this so tests use fakes. */
export interface ForgeAdapter {
  readonly cli: 'glab' | 'gh';
  version(): Promise<string | null>; // null = not installed
  authStatus(hosts?: readonly string[]): Promise<AuthStatus>;
  createMergeRequest(input: CreateMergeRequestInput): Promise<CreatedMergeRequest>;
}

export class ForgeCliError extends Error {}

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
    async createMergeRequest(i) {
      const args =
        cli === 'glab'
          ? ['mr', 'create', '--title', i.title, '--description', i.description, '--source-branch', i.sourceBranch,
             '--target-branch', i.targetBranch, '--yes', ...(i.draft ? ['--draft'] : [])]
          : ['pr', 'create', '--title', i.title, '--body', i.description, '--head', i.sourceBranch,
             '--base', i.targetBranch, ...(i.draft ? ['--draft'] : [])];
      const r = await runner.run(cli, args, { cwd: i.cwd, timeoutMs: 60_000 });
      if (r.exitCode !== 0) throw new ForgeCliError((r.stderr || r.stdout).trim() || `${cli} exited with ${r.exitCode}`);
      const url = /https?:\/\/\S+/.exec(r.stdout)?.[0]?.replace(/[)>.,]+$/, '');
      const m = url && (cli === 'glab' ? /\/merge_requests\/(\d+)/ : /\/pull\/(\d+)/).exec(url);
      if (!url || !m) throw new ForgeCliError(`${cli} did not report the new request's URL: ${r.stdout.trim().slice(0, 200)}`);
      return { number: Number(m[1]), url };
    },
  };
}

export const createGlabAdapter = (runner: Runner) => cliAdapter('glab', runner);
export const createGhAdapter = (runner: Runner) => cliAdapter('gh', runner);
