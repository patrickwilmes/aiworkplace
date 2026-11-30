import { execFile, spawn } from 'node:child_process';

export interface ExecOptions {
  cwd?: string;
  timeoutMs?: number;
  env?: NodeJS.ProcessEnv;
  maxBuffer?: number;
  stdin?: string;
}

export interface ExecResult {
  stdout: string;
  stderr: string;
  exitCode: number;
}

export class ExecError extends Error {
  constructor(
    message: string,
    readonly kind: 'timeout' | 'spawn' | 'invalid',
    readonly cmd: string,
    readonly args: readonly string[],
  ) {
    super(message);
    this.name = 'ExecError';
  }
}

export interface Runner {
  run(cmd: string, args: readonly string[], opts?: ExecOptions): Promise<ExecResult>;
  /**
   * Starts a long-lived program (editor, terminal) that must outlive this request and is never
   * waited for. Same rules as `run`: argv array, no shell. Rejects only if it cannot be started.
   */
  launch(cmd: string, args: readonly string[], opts?: { cwd?: string }): Promise<void>;
}

/** Counting semaphore that bounds how many processes run at once. */
class Semaphore {
  private waiters: Array<() => void> = [];
  private active = 0;
  constructor(private readonly limit: number) {}
  async acquire(): Promise<void> {
    if (this.active < this.limit) {
      this.active++;
      return;
    }
    await new Promise<void>((resolve) => this.waiters.push(resolve));
  }
  release(): void {
    const next = this.waiters.shift();
    if (next) next(); // hand the slot over directly
    else this.active--;
  }
}

export interface RunnerConfig {
  concurrency?: number;
  defaultTimeoutMs?: number;
}

/**
 * The only place processes are spawned. Arguments are always an array and
 * `shell` is never enabled, so no value can be interpreted by a shell.
 * A non-zero exit is a normal result (callers decide); timeouts and spawn
 * failures throw ExecError.
 */
export function createRunner(config: RunnerConfig = {}): Runner {
  const sem = new Semaphore(config.concurrency ?? 8);
  const defaultTimeout = config.defaultTimeoutMs ?? 30_000;

  return {
    async launch(cmd, args, opts = {}) {
      if (typeof cmd !== 'string' || !cmd || !Array.isArray(args) || args.some((a) => typeof a !== 'string')) {
        throw new ExecError('cmd must be a string and args an array of strings', 'invalid', String(cmd), []);
      }
      await new Promise<void>((resolve, reject) => {
        const child = spawn(cmd, [...args], { cwd: opts.cwd, detached: true, stdio: 'ignore', shell: false, windowsHide: true });
        child.once('error', (e) => reject(new ExecError(`failed to run ${cmd}: ${e.message}`, 'spawn', cmd, args)));
        child.once('spawn', () => {
          child.unref();
          resolve();
        });
      });
    },
    async run(cmd, args, opts = {}) {
      if (typeof cmd !== 'string' || !cmd || !Array.isArray(args) || args.some((a) => typeof a !== 'string')) {
        throw new ExecError('cmd must be a string and args an array of strings', 'invalid', String(cmd), []);
      }
      await sem.acquire();
      try {
        return await new Promise<ExecResult>((resolve, reject) => {
          const child = execFile(
            cmd,
            [...args],
            {
              cwd: opts.cwd,
              env: opts.env,
              timeout: opts.timeoutMs ?? defaultTimeout,
              maxBuffer: opts.maxBuffer ?? 16 * 1024 * 1024,
              encoding: 'utf8',
              shell: false,
              windowsHide: true,
            },
            (error, stdout, stderr) => {
              if (!error) return resolve({ stdout, stderr, exitCode: 0 });
              const e = error as NodeJS.ErrnoException & { killed?: boolean; code?: number | string | null };
              if (e.killed) return reject(new ExecError(`${cmd} timed out`, 'timeout', cmd, args));
              if (typeof e.code === 'number') return resolve({ stdout, stderr, exitCode: e.code });
              reject(new ExecError(`failed to run ${cmd}: ${e.message}`, 'spawn', cmd, args));
            },
          );
          if (opts.stdin !== undefined) child.stdin?.end(opts.stdin);
        });
      } finally {
        sem.release();
      }
    },
  };
}
