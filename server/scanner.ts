import fs from 'node:fs';
import path from 'node:path';
import type { RepositoryInfo, Settings } from '../shared/schemas.ts';
import {
  ambiguity, brokenDirExplanation, classifyGitFile, nestedExplanation, prunableExplanation, readGitSlot, symlinkExplanation,
  type Ambiguity,
} from './ambiguity.ts';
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

interface Discovery {
  repoDirs: string[];
  ambiguous: Ambiguity[];
}

const readDirs = (dir: string): string[] => {
  try {
    return fs.readdirSync(dir, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name);
  } catch {
    return [];
  }
};

/** One level under the Projects Root, plus `.worktrees/<repo>/<name>` storage. Pure filesystem work. */
function discover(root: string): Discovery {
  try {
    fs.readdirSync(root);
  } catch {
    throw new ProjectsRootError(`Projects Root not readable: ${root}`);
  }
  const repoDirs: string[] = [];
  const ambiguous: Ambiguity[] = [];

  for (const name of readDirs(root).filter((n) => !n.startsWith('.')).sort((a, b) => a.localeCompare(b))) {
    const dir = path.join(root, name);
    const slot = readGitSlot(dir);
    if (slot.type === 'dir') repoDirs.push(dir);
    else if (slot.type === 'file') {
      const a = classifyGitFile(dir, slot.gitdir, false);
      if (a) ambiguous.push(a);
    } else if (slot.type === 'symlink') ambiguous.push(ambiguity('broken_git', dir, symlinkExplanation(slot.target)));
  }

  const storage = path.join(root, '.worktrees');
  for (const repoName of readDirs(storage)) {
    for (const wtName of readDirs(path.join(storage, repoName))) {
      const dir = path.join(storage, repoName, wtName);
      const slot = readGitSlot(dir);
      if (slot.type === 'file') {
        const a = classifyGitFile(dir, slot.gitdir, true);
        if (a) ambiguous.push(a);
      }
    }
  }
  return { repoDirs, ambiguous };
}

const NESTED_SKIP = new Set(['node_modules']);
const NESTED_DEPTH = 2;

/** Repositories nested up to two folders deep inside another repository's working tree. */
function nestedRepos(dir: string, depth = NESTED_DEPTH): string[] {
  if (depth === 0) return [];
  const found: string[] = [];
  for (const n of readDirs(dir)) {
    if (n.startsWith('.') || NESTED_SKIP.has(n)) continue;
    const p = path.join(dir, n);
    if (readGitSlot(p).type === 'dir') found.push(p); // do not descend into a nested repo
    else found.push(...nestedRepos(p, depth - 1));
  }
  return found;
}

type Inspected = { repo: RepositoryInfo; broken: string | null };

async function inspect(runner: Runner, repoPath: string, gitlabHosts: readonly string[]): Promise<Inspected> {
  const base: RepositoryInfo = {
    path: repoPath, name: path.basename(repoPath), branch: null, forge: 'unknown',
    remoteUrl: null, remoteHost: null, worktreeCount: 0, worktrees: [], error: null, managed: null,
  };
  try {
    const [wt, remote] = await Promise.all([
      runner.run('git', ['worktree', 'list', '--porcelain'], { cwd: repoPath, timeoutMs: 15_000 }),
      runner.run('git', ['remote', 'get-url', 'origin'], { cwd: repoPath, timeoutMs: 15_000 }),
    ]);
    if (wt.exitCode !== 0) {
      const detail = wt.stderr.trim() || 'git worktree list failed';
      return { repo: { ...base, error: detail }, broken: detail };
    }
    const worktrees = parseWorktreeList(wt.stdout);
    const url = remote.exitCode === 0 ? remote.stdout.trim() || null : null; // no origin: exit 2
    const host = url ? remoteHost(url) : null;
    return {
      broken: null,
      repo: {
        ...base,
        branch: worktrees[0]?.branch ?? null,
        forge: inferForge(host, gitlabHosts),
        remoteUrl: url,
        remoteHost: host,
        worktrees,
        worktreeCount: Math.max(0, worktrees.length - 1),
      },
    };
  } catch (e) {
    return { repo: { ...base, error: e instanceof Error ? e.message : String(e) }, broken: null };
  }
}

export interface ScanOutput {
  projectsRoot: string;
  scannedAt: number;
  cached: boolean;
  repositories: RepositoryInfo[];
  ambiguous: Ambiguity[];
}

/**
 * Lazy scanner: nothing runs until the first request. Repositories are inspected with
 * bounded concurrency (and the shared Runner caps processes overall). Results are cached
 * in memory for `ttlMs`, and concurrent requests share one in-flight scan.
 *
 * `promote` lists paths the user decided are Repositories; they are inspected like any other.
 */
export class Scanner {
  private cache: { key: string; at: number; repositories: RepositoryInfo[]; ambiguous: Ambiguity[] } | null = null;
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

  async scan(
    settings: Pick<Settings, 'projectsRoot' | 'gitlabHosts'>,
    force = false,
    promote: readonly string[] = [],
  ): Promise<ScanOutput> {
    const promoted = [...new Set(promote)].sort();
    const key = JSON.stringify([settings.projectsRoot, settings.gitlabHosts, promoted]);
    const fresh = this.cache && this.cache.key === key && this.now() - this.cache.at < this.ttlMs;
    if (!force && fresh) return this.result(settings.projectsRoot, true);

    if (!this.inflight || this.inflight.key !== key) {
      const promise = this.run(settings, key, promoted).finally(() => {
        this.inflight = null;
      });
      this.inflight = { key, promise };
    }
    await this.inflight.promise;
    return this.result(settings.projectsRoot, false);
  }

  private async run(settings: Pick<Settings, 'projectsRoot' | 'gitlabHosts'>, key: string, promoted: string[]) {
    const disc = discover(settings.projectsRoot);
    const ambiguous = [...disc.ambiguous];
    const promotedSet = new Set(promoted.filter((p) => fs.existsSync(p)));
    const targets = [...new Set([...disc.repoDirs, ...promotedSet])];

    const inspected = await mapLimit(targets, this.concurrency, (d) => inspect(this.runner, d, settings.gitlabHosts));
    const repositories: RepositoryInfo[] = [];
    for (const { repo, broken } of inspected) {
      if (broken && !promotedSet.has(repo.path)) {
        ambiguous.push(ambiguity('broken_git', repo.path, brokenDirExplanation(broken)));
        continue;
      }
      repositories.push(repo);
      for (const wt of repo.worktrees) {
        if (wt.prunable && !wt.isMain) ambiguous.push(ambiguity('prunable_worktree', wt.path, prunableExplanation(repo.path), repo.path));
      }
      if (!broken) {
        for (const nested of nestedRepos(repo.path)) {
          ambiguous.push(ambiguity('nested_repo', nested, nestedExplanation(repo.path), repo.path));
        }
      }
    }
    const seen = new Set<string>();
    const uniqueAmbiguous = ambiguous.filter((a) => (seen.has(a.path) ? false : (seen.add(a.path), true)));
    repositories.sort((a, b) => a.name.localeCompare(b.name) || a.path.localeCompare(b.path));
    uniqueAmbiguous.sort((a, b) => a.path.localeCompare(b.path));
    this.cache = { key, at: this.now(), repositories, ambiguous: uniqueAmbiguous };
  }

  private result(projectsRoot: string, cached: boolean): ScanOutput {
    const c = this.cache!;
    return { projectsRoot, scannedAt: c.at, cached, repositories: c.repositories, ambiguous: c.ambiguous };
  }
}
