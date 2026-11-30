import { eq, isNotNull } from 'drizzle-orm';
import type { WorktreeStatus } from '../shared/schemas.ts';
import type { Db } from './db/index.ts';
import { links } from './db/schema.ts';
import type { Runner } from './exec.ts';
import { managedMap } from './repos.ts';

export interface ParsedStatus {
  branch: string | null;
  upstream: string | null;
  ahead: number | null;
  behind: number | null;
  staged: number;
  unstaged: number;
  untracked: number;
  conflicted: number;
}

/** Parses `git status --porcelain=v2 --branch`. */
export function parseStatusV2(out: string): ParsedStatus {
  const r: ParsedStatus = { branch: null, upstream: null, ahead: null, behind: null, staged: 0, unstaged: 0, untracked: 0, conflicted: 0 };
  for (const line of out.split('\n')) {
    if (line.startsWith('# branch.head ')) {
      const h = line.slice('# branch.head '.length);
      r.branch = h === '(detached)' ? null : h;
    } else if (line.startsWith('# branch.upstream ')) r.upstream = line.slice('# branch.upstream '.length);
    else if (line.startsWith('# branch.ab ')) {
      const m = /\+(\d+) -(\d+)/.exec(line);
      if (m) { r.ahead = Number(m[1]); r.behind = Number(m[2]); }
    } else if (line.startsWith('? ')) r.untracked++;
    else if (line.startsWith('u ')) r.conflicted++;
    else if (line.startsWith('1 ') || line.startsWith('2 ')) {
      const xy = line.slice(2, 4);
      if (xy[0] !== '.') r.staged++;
      if (xy[1] !== '.') r.unstaged++;
    }
  }
  return r;
}

export interface StatusTarget {
  path: string;
  /** `origin/<base>` to compare against when the branch has no upstream. */
  baseRef: string | null;
}

const TIMEOUT = 20_000;
/** Status reads must not take the index lock (they would race a concurrent stage or commit). */
const READ_ENV = { ...process.env, GIT_OPTIONAL_LOCKS: '0' };

/** Three cheap, local git calls (no network). Returns null if the worktree cannot be read. */
export async function readWorktreeStatus(runner: Runner, t: StatusTarget, now = Date.now()): Promise<WorktreeStatus | null> {
  const st = await runner.run('git', ['status', '--porcelain=v2', '--branch'], { cwd: t.path, timeoutMs: TIMEOUT, env: READ_ENV });
  if (st.exitCode !== 0) return null;
  const p = parseStatusV2(st.stdout);

  const un = await runner.run('git', ['rev-list', '--count', 'HEAD', '--not', '--remotes'], { cwd: t.path, timeoutMs: TIMEOUT });
  const unpushed = un.exitCode === 0 ? Number(un.stdout.trim()) : null;

  let compare: WorktreeStatus['compare'] = null;
  let compareRef: string | null = null;
  let { ahead, behind } = p;
  if (p.upstream && ahead !== null) {
    compare = 'upstream';
    compareRef = p.upstream;
  } else {
    ahead = behind = null;
    if (t.baseRef) {
      const lr = await runner.run('git', ['rev-list', '--left-right', '--count', `${t.baseRef}...HEAD`], { cwd: t.path, timeoutMs: TIMEOUT });
      const m = lr.exitCode === 0 ? /^(\d+)\s+(\d+)/.exec(lr.stdout.trim()) : null;
      if (m) { compare = 'base'; compareRef = t.baseRef; behind = Number(m[1]); ahead = Number(m[2]); }
    }
  }
  return {
    dirty: p.staged + p.unstaged + p.untracked + p.conflicted > 0,
    staged: p.staged, unstaged: p.unstaged, untracked: p.untracked, conflicted: p.conflicted,
    unpushed, compare, compareRef, ahead, behind, readAt: now,
  };
}

/** Short in-memory TTL cache; concurrent reads of one worktree share a single read. */
export class StatusCache {
  private entries = new Map<string, { at: number; value: WorktreeStatus | null }>();
  private inflight = new Map<string, Promise<WorktreeStatus | null>>();

  constructor(
    private readonly runner: Runner,
    private readonly ttlMs = 3_000,
    private readonly now: () => number = Date.now,
  ) {}

  async get(t: StatusTarget, force = false): Promise<WorktreeStatus | null> {
    const hit = this.entries.get(t.path);
    if (!force && hit && this.now() - hit.at < this.ttlMs) return hit.value;
    const running = this.inflight.get(t.path);
    if (running) return running;
    const p = readWorktreeStatus(this.runner, t, this.now())
      .catch(() => null)
      .then((value) => {
        this.entries.set(t.path, { at: this.now(), value });
        return value;
      })
      .finally(() => this.inflight.delete(t.path));
    this.inflight.set(t.path, p);
    return p;
  }

  invalidate(path?: string): void {
    if (path) this.entries.delete(path);
    else this.entries.clear();
  }
}

/** `origin/<base>` for a managed repo when configured; otherwise origin/HEAD resolved once per repo. */
export class BaseRefResolver {
  private cache = new Map<string, Promise<string | null>>();
  constructor(private readonly runner: Runner) {}
  resolve(repoPath: string, configured: string | null): Promise<string | null> {
    if (configured) return Promise.resolve(`origin/${configured.replace(/^origin\//, '')}`);
    if (!this.cache.has(repoPath)) {
      this.cache.set(repoPath, this.runner
        .run('git', ['symbolic-ref', '--short', 'refs/remotes/origin/HEAD'], { cwd: repoPath, timeoutMs: TIMEOUT })
        .then((r) => (r.exitCode === 0 && r.stdout.trim().startsWith('origin/') ? r.stdout.trim() : null))
        .catch(() => null));
      setTimeout(() => this.cache.delete(repoPath), 60_000).unref();
    }
    return this.cache.get(repoPath)!;
  }
}

/** Every linked worktree path with the base it should be compared to. */
export async function statusTargets(d: Db, bases: BaseRefResolver, workItemId?: number): Promise<Array<StatusTarget & { linkId: number }>> {
  const rows = workItemId === undefined
    ? d.db.select().from(links).where(isNotNull(links.worktreePath)).all()
    : d.db.select().from(links).where(eq(links.workItemId, workItemId)).all().filter((r) => r.worktreePath);
  const managed = managedMap(d);
  return Promise.all(rows.map(async (r) => ({
    linkId: r.id,
    path: r.worktreePath!,
    baseRef: await bases.resolve(r.repoPath, managed.get(r.repoPath)?.baseBranch ?? null),
  })));
}

/**
 * Re-reads linked worktrees and publishes `worktree-status` when one changed. It only runs while a
 * browser is connected (see EventHub.onSize), so there is no background daemon.
 */
export class StatusWatcher {
  private last = new Map<string, string>();
  private timer: NodeJS.Timeout | null = null;

  constructor(
    private readonly d: Db,
    private readonly cache: StatusCache,
    private readonly bases: BaseRefResolver,
    private readonly publish: (paths: string[]) => void,
    private readonly intervalMs = 10_000,
  ) {}

  /**
   * One pass. Returns the paths that changed since the previous pass, plus any seen for the first
   * time: a browser may have rendered that worktree before this watcher ever looked at it, so the
   * first sighting must be announced too or an edit made in between would never show up.
   */
  async tick(): Promise<string[]> {
    const targets = await statusTargets(this.d, this.bases);
    const changed: string[] = [];
    await Promise.all(targets.map(async (t) => {
      const s = await this.cache.get(t, true);
      const sig = JSON.stringify(s && { ...s, readAt: 0 });
      const prev = this.last.get(t.path);
      this.last.set(t.path, sig);
      if (prev === undefined || prev !== sig) changed.push(t.path);
    }));
    if (changed.length) this.publish(changed); // one event per pass, however many worktrees moved
    return changed;
  }

  setClients(n: number): void {
    if (n > 0 && !this.timer) {
      this.timer = setInterval(() => void this.tick().catch(() => undefined), this.intervalMs);
      this.timer.unref();
    } else if (n === 0 && this.timer) this.stop();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    this.last.clear();
  }
}
