import fs from 'node:fs';
import path from 'node:path';
import { and, eq } from 'drizzle-orm';
import { worktreeName } from '../shared/naming.ts';
import { MergeRequestRef, type BranchEntry, type DanglingReason, type Link, type ManagedConfig, type WorkItem } from '../shared/schemas.ts';
import type { Db } from './db/index.ts';
import { links, workItems } from './db/schema.ts';
import type { Runner } from './exec.ts';
import { parseWorktreeList } from './gitParse.ts';
import { managedMap } from './repos.ts';
import type { BaseRefResolver, StatusCache } from './worktreeStatus.ts';

export { slugify, worktreeName } from '../shared/naming.ts';

/** A failure with an HTTP status and a stable code, safe to show to the user. */
export class WorktreeError extends Error {
  constructor(readonly code: string, message: string, readonly status = 400) {
    super(message);
  }
}

const GIT_TIMEOUT = 30_000;
const FETCH_TIMEOUT = 120_000;

/** Resolves symlinks where the path exists so macOS /var vs /private/var compare equal. */
export function normalizePath(p: string): string {
  try {
    return fs.realpathSync(p);
  } catch {
    return path.resolve(p);
  }
}

const isDir = (p: string) => {
  try { return fs.statSync(p).isDirectory(); } catch { return false; }
};

async function git(runner: Runner, cwd: string, args: string[], timeoutMs = GIT_TIMEOUT) {
  return runner.run('git', args, { cwd, timeoutMs });
}

function requireManaged(d: Db, repoPath: string): ManagedConfig {
  const m = managedMap(d).get(repoPath);
  if (!m) {
    throw new WorktreeError('not_managed', 'This Repository is not Managed. Mark it as Managed on the Repositories page first.', 403);
  }
  if (!isDir(repoPath)) throw new WorktreeError('repo_missing', `Repository not found on disk: ${repoPath}`, 404);
  return m;
}

async function resolveBase(runner: Runner, repo: string, managed: ManagedConfig): Promise<string> {
  if (managed.baseBranch) return managed.baseBranch.replace(/^origin\//, '');
  const r = await git(runner, repo, ['symbolic-ref', '--short', 'refs/remotes/origin/HEAD']);
  const out = r.stdout.trim();
  if (r.exitCode !== 0 || !out.startsWith('origin/')) {
    throw new WorktreeError('no_base_branch', "Could not determine the remote's default branch. Set a base branch for this Repository.", 409);
  }
  return out.slice('origin/'.length);
}

export interface CreatedLink {
  repoPath: string;
  branch: string;
  worktreePath: string;
}

/**
 * `git fetch`, then `git worktree add <storage>/<repo>/<key>-<slug> -b <prefix><key>-<slug> origin/<base>`.
 * Every collision is checked before anything is created and nothing is ever overwritten.
 */
export async function createWorktree(
  d: Db, runner: Runner, item: WorkItem, repoPath: string, projectsRoot: string, customBranch?: string, existingBranch?: string,
): Promise<CreatedLink> {
  const managed = requireManaged(d, repoPath);
  const name = worktreeName(item.key, item.title);
  if (!name) throw new WorktreeError('invalid_name', 'Could not derive a worktree name from this Work Item key.');
  const branch = existingBranch ?? customBranch ?? `${managed.branchPrefix}${name}`;
  const storage = path.join(normalizePath(projectsRoot), '.worktrees', path.basename(repoPath));
  const wtPath = path.join(storage, name);
  if (path.dirname(wtPath) !== storage) throw new WorktreeError('invalid_name', 'Derived worktree path escapes the storage folder.');

  const fmt = await git(runner, repoPath, ['check-ref-format', '--branch', branch]);
  if (fmt.exitCode !== 0) throw new WorktreeError('invalid_branch', `"${branch}" is not a valid branch name. Nothing was created.`);

  if (fs.existsSync(wtPath)) throw new WorktreeError('path_exists', `A file or folder already exists at ${wtPath}. Nothing was changed.`, 409);
  if (!existingBranch) {
    const exists = await git(runner, repoPath, ['show-ref', '--verify', '--quiet', `refs/heads/${branch}`]);
    if (exists.exitCode === 0) throw new WorktreeError('branch_exists', `The branch "${branch}" already exists in this Repository. Attach its worktree instead, or choose another key. Nothing was changed.`, 409);
  }
  assertLinkFree(d, item.id, repoPath, branch, wtPath);

  const base = existingBranch ? null : await resolveBase(runner, repoPath, managed);
  const fetch = await git(runner, repoPath, ['fetch', 'origin'], FETCH_TIMEOUT);
  if (fetch.exitCode !== 0) throw new WorktreeError('fetch_failed', `git fetch failed: ${fetch.stderr.trim() || 'unknown error'}`, 502);

  if (existingBranch) {
    const entry = (await listBranches(d, runner, item.id, repoPath)).branches.find((b) => b.name === existingBranch);
    if (!entry) throw new WorktreeError('unknown_branch', `The branch "${existingBranch}" does not exist in this Repository. Nothing was created.`, 404);
    if (entry.disabled) throw new WorktreeError('branch_unavailable', `${entry.reason} Nothing was created.`, 409);
    fs.mkdirSync(storage, { recursive: true });
    // A local branch is checked out untouched; a remote-only one becomes a local branch tracking origin/<name>.
    const args = entry.local
      ? ['worktree', 'add', wtPath, branch]
      : ['worktree', 'add', '--track', '-b', branch, wtPath, `origin/${branch}`];
    const added = await git(runner, repoPath, args);
    if (added.exitCode !== 0) throw new WorktreeError('worktree_add_failed', `git worktree add failed: ${added.stderr.trim() || 'unknown error'}`, 500);
    insertLink(d, item.id, repoPath, branch, wtPath);
    return { repoPath, branch, worktreePath: wtPath };
  }

  const baseRef = `refs/remotes/origin/${base}`;
  const ok = await git(runner, repoPath, ['rev-parse', '--verify', '--quiet', baseRef]);
  if (ok.exitCode !== 0) throw new WorktreeError('base_missing', `The base branch origin/${base} does not exist in this Repository.`, 409);

  fs.mkdirSync(storage, { recursive: true });
  // --no-track: the new branch must not track its base branch; it gets its own upstream on first push.
  const add = await git(runner, repoPath, ['worktree', 'add', '--no-track', wtPath, '-b', branch, `origin/${base}`]);
  if (add.exitCode !== 0) throw new WorktreeError('worktree_add_failed', `git worktree add failed: ${add.stderr.trim() || 'unknown error'}`, 500);

  insertLink(d, item.id, repoPath, branch, wtPath);
  return { repoPath, branch, worktreePath: wtPath };
}

/**
 * Local and `origin/*` branches merged by name. A branch is disabled when it is checked out in any
 * worktree (the main checkout included) or already linked to this Work Item.
 */
export async function listBranches(
  d: Db, runner: Runner, workItemId: number, repoPath: string, opts: { fetch?: boolean } = {},
): Promise<{ branches: BranchEntry[]; fetchError: string | null }> {
  requireManaged(d, repoPath);
  let fetchError: string | null = null;
  if (opts.fetch) {
    const fetched = await git(runner, repoPath, ['fetch', 'origin'], FETCH_TIMEOUT);
    if (fetched.exitCode !== 0) fetchError = `git fetch failed: ${fetched.stderr.trim() || 'unknown error'}`;
  }
  const refs = await git(runner, repoPath, ['for-each-ref', '--format=%(refname)', 'refs/heads', 'refs/remotes/origin']);
  if (refs.exitCode !== 0) throw new WorktreeError('repo_unreadable', `git could not read this Repository: ${refs.stderr.trim()}`, 502);
  const wts = await git(runner, repoPath, ['worktree', 'list', '--porcelain']);
  if (wts.exitCode !== 0) throw new WorktreeError('repo_unreadable', `git could not read this Repository: ${wts.stderr.trim()}`, 502);

  const byName = new Map<string, { local: boolean; remote: boolean }>();
  for (const ref of refs.stdout.split('\n').map((l) => l.trim()).filter(Boolean)) {
    const local = ref.startsWith('refs/heads/');
    const name = ref.replace(local ? 'refs/heads/' : 'refs/remotes/origin/', '');
    if (!local && name === 'HEAD') continue;
    const e = byName.get(name) ?? { local: false, remote: false };
    if (local) e.local = true; else e.remote = true;
    byName.set(name, e);
  }
  const checkedOut = new Map(parseWorktreeList(wts.stdout).filter((w) => w.branch).map((w) => [w.branch!, w]));
  const linked = new Set(d.db.select({ branch: links.branch }).from(links)
    .where(and(eq(links.workItemId, workItemId), eq(links.repoPath, repoPath))).all().map((r) => r.branch));

  const branches = [...byName.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([name, e]) => {
    const wt = checkedOut.get(name);
    const reason = wt
      ? `Checked out ${wt.isMain ? 'in the main checkout' : 'in a worktree'} at ${wt.path}.`
      : linked.has(name) ? 'Already linked to this Work Item.' : null;
    return { name, ...e, disabled: reason !== null, reason };
  });
  return { branches, fetchError };
}

/** Attaches a worktree that already exists and is registered with the Repository. */
export async function attachWorktree(
  d: Db, runner: Runner, item: WorkItem, repoPath: string, worktreePath: string,
): Promise<CreatedLink> {
  requireManaged(d, repoPath);
  const list = await git(runner, repoPath, ['worktree', 'list', '--porcelain']);
  if (list.exitCode !== 0) throw new WorktreeError('repo_unreadable', `git could not read this Repository: ${list.stderr.trim()}`, 502);
  const wanted = normalizePath(worktreePath);
  const wt = parseWorktreeList(list.stdout).find((w) => normalizePath(w.path) === wanted);
  if (!wt) throw new WorktreeError('not_a_worktree', `${worktreePath} is not a worktree of this Repository (git does not list it).`, 404);
  if (wt.isMain) throw new WorktreeError('is_main_checkout', 'That is the main checkout of the Repository, not a separate worktree.');
  if (wt.prunable || !isDir(wt.path)) throw new WorktreeError('worktree_missing', 'That worktree no longer exists on disk.', 409);
  if (!wt.branch) throw new WorktreeError('detached_head', 'That worktree has a detached HEAD. Check out a branch there first.', 409);
  assertLinkFree(d, item.id, repoPath, wt.branch, wt.path);
  insertLink(d, item.id, repoPath, wt.branch, wt.path);
  return { repoPath, branch: wt.branch, worktreePath: wt.path };
}

function assertLinkFree(d: Db, workItemId: number, repoPath: string, branch: string, worktreePath: string): void {
  const byPath = d.db.select({ id: links.workItemId }).from(links).where(eq(links.worktreePath, worktreePath)).get();
  if (byPath) {
    const other = d.db.select({ key: workItems.key }).from(workItems).where(eq(workItems.id, byPath.id)).get();
    throw new WorktreeError('already_linked', `That worktree is already linked to Work Item ${other?.key ?? byPath.id}.`, 409);
  }
  const dup = d.db.select({ id: links.id }).from(links)
    .where(and(eq(links.workItemId, workItemId), eq(links.repoPath, repoPath), eq(links.branch, branch))).get();
  if (dup) throw new WorktreeError('already_linked', `This Work Item already has a link for branch "${branch}" in that Repository.`, 409);
}

function insertLink(d: Db, workItemId: number, repoPath: string, branch: string, worktreePath: string, now = Date.now()): void {
  d.db.insert(links).values({ workItemId, repoPath, branch, worktreePath, createdAt: now }).run();
  d.db.update(workItems).set({ updatedAt: now, lastActivityAt: now }).where(eq(workItems.id, workItemId)).run();
}

export function deleteLink(d: Db, id: number, now = Date.now()): boolean {
  const row = d.db.delete(links).where(eq(links.id, id)).returning().get();
  if (row) d.db.update(workItems).set({ updatedAt: now, lastActivityAt: now }).where(eq(workItems.id, row.workItemId)).run();
  return !!row;
}

export function parseMrRef(raw: string | null) {
  if (!raw) return null;
  try {
    const p = MergeRequestRef.safeParse(JSON.parse(raw));
    return p.success ? p.data : null;
  } catch {
    return null;
  }
}

/** Reads each link's current state from git. A vanished worktree is reported, never thrown. */
export interface StatusDeps {
  cache: StatusCache;
  bases: BaseRefResolver;
  force?: boolean;
}

export async function listLinks(d: Db, runner: Runner, workItemId: number, status?: StatusDeps): Promise<Link[]> {
  const rows = d.db.select().from(links).where(eq(links.workItemId, workItemId)).orderBy(links.id).all();
  const managed = managedMap(d);
  const perRepo = new Map<string, Promise<ReturnType<typeof parseWorktreeList> | null>>();
  const worktreesOf = (repo: string) => {
    if (!perRepo.has(repo)) {
      perRepo.set(repo, git(runner, repo, ['worktree', 'list', '--porcelain'])
        .then((r) => (r.exitCode === 0 ? parseWorktreeList(r.stdout) : null))
        .catch(() => null));
    }
    return perRepo.get(repo)!;
  };

  return Promise.all(rows.map(async (r): Promise<Link> => {
    let reason: DanglingReason | null = null;
    let liveBranch: string | null = null;
    if (!isDir(r.repoPath)) reason = 'repo_missing';
    else {
      const wts = await worktreesOf(r.repoPath);
      if (!wts) reason = 'repo_unreadable';
      else if (r.worktreePath) {
        const wanted = normalizePath(r.worktreePath);
        const wt = wts.find((w) => normalizePath(w.path) === wanted);
        if (!wt) reason = 'worktree_unregistered';
        else if (wt.prunable || !isDir(wt.path)) reason = 'worktree_missing';
        else liveBranch = wt.branch;
      }
    }
    let wtStatus = null;
    if (!reason && r.worktreePath && status) {
      const baseRef = await status.bases.resolve(r.repoPath, managed.get(r.repoPath)?.baseBranch ?? null);
      wtStatus = await status.cache.get({ path: r.worktreePath, baseRef }, status.force);
    }
    return {
      id: r.id, workItemId: r.workItemId, repoPath: r.repoPath, repoName: path.basename(r.repoPath),
      branch: r.branch, worktreePath: r.worktreePath, mrRef: r.mrRef, mr: parseMrRef(r.mrRef),
      state: reason ? 'dangling' : 'ok', reason, liveBranch, managed: managed.has(r.repoPath), status: wtStatus,
    };
  }));
}
