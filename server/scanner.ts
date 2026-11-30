import fs from 'node:fs';
import path from 'node:path';
import type { RepositoryInfo, ScanResult, Settings } from '../shared/schemas.ts';
import type { Runner } from './exec.ts';
import { inferForge, parseWorktreeList, remoteHost } from './gitParse.ts';

export class ProjectsRootError extends Error {}

async function mapLimit<T, R>(items: T[], limit: number, fn: (t: T) => Promise<R>): Promise<R[]> {
  const out = new Array<R>(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i]!);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return out;
}

/** Folders directly under the Projects Root that contain a `.git` *directory* (a main checkout). */
function candidateRepos(root: string): string[] {
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(root, { withFileTypes: true });
  } catch {
    throw new ProjectsRootError(`Projects Root not readable: ${root}`);
  }
  return entries
    .filter((e) => e.isDirectory() && !e.name.startsWith('.')) // skips `.worktrees` and other dot-folders
    .map((e) => path.join(root, e.name))
    .filter((p) => {
      try {
        return fs.statSync(path.join(p, '.git')).isDirectory();
      } catch {
        return false;
      }
    })
    .sort((a, b) => a.localeCompare(b));
}

async function inspect(runner: Runner, repoPath: string, gitlabHosts: readonly string[]): Promise<RepositoryInfo> {
  const base: RepositoryInfo = {
    path: repoPath, name: path.basename(repoPath), branch: null, forge: 'unknown',
    remoteUrl: null, remoteHost: null, worktreeCount: 0, worktrees: [], error: null,
  };
  try {
    const [wt, remote] = await Promise.all([
      runner.run('git', ['worktree', 'list', '--porcelain'], { cwd: repoPath, timeoutMs: 15_000 }),
      runner.run('git', ['remote', 'get-url', 'origin'], { cwd: repoPath, timeoutMs: 15_000 }),
    ]);
    if (wt.exitCode !== 0) return { ...base, error: wt.stderr.trim() || 'git worktree list failed' };
    const worktrees = parseWorktreeList(wt.stdout);
    const url = remote.exitCode === 0 ? remote.stdout.trim() || null : null; // no origin: exit 2
    const host = url ? remoteHost(url) : null;
    return {
      ...base,
      branch: worktrees[0]?.branch ?? null,
      forge: inferForge(host, gitlabHosts),
      remoteUrl: url,
      remoteHost: host,
      worktrees,
      worktreeCount: Math.max(0, worktrees.length - 1),
    };
  } catch (e) {
    return { ...base, error: e instanceof Error ? e.message : String(e) };
  }
}

/**
 * Lazy scanner: nothing runs until the first request. Repositories are inspected with
 * bounded concurrency (and the shared Runner caps processes overall); results are cached in memory for `ttlMs` and concurrent
 * requests share one in-flight scan.
 */
export class Scanner {
  private cache: { key: string; at: number; repositories: RepositoryInfo[] } | null = null;
  private inflight: { key: string; promise: Promise<void> } | null = null;

  constructor(
    private readonly runner: Runner,
    private readonly ttlMs = 30_000,
    private readonly now: () => number = Date.now,
    /** Repositories inspected at once (each spawns two git processes). */
    private readonly concurrency = 6,
  ) {}

  invalidate(): void {
    this.cache = null;
  }

  async scan(settings: Pick<Settings, 'projectsRoot' | 'gitlabHosts'>, force = false): Promise<ScanResult> {
    const key = JSON.stringify([settings.projectsRoot, settings.gitlabHosts]);
    const fresh = this.cache && this.cache.key === key && this.now() - this.cache.at < this.ttlMs;
    if (!force && fresh) return this.result(settings.projectsRoot, true);

    if (!this.inflight || this.inflight.key !== key) {
      const promise = (async () => {
        const dirs = candidateRepos(settings.projectsRoot);
        const repositories = await mapLimit(dirs, this.concurrency, (d) => inspect(this.runner, d, settings.gitlabHosts));
        this.cache = { key, at: this.now(), repositories };
      })().finally(() => {
        this.inflight = null;
      });
      this.inflight = { key, promise };
    }
    await this.inflight.promise;
    return this.result(settings.projectsRoot, false);
  }

  private result(projectsRoot: string, cached: boolean): ScanResult {
    return { projectsRoot, scannedAt: this.cache!.at, cached, repositories: this.cache!.repositories };
  }
}
