import path from 'node:path';
import type { ChangedFile, ChangesResponse, DiffFile } from '../shared/schemas.ts';
import { buildPatch, parseDiff, toDiffFile } from './diff.ts';
import type { Runner } from './exec.ts';
import { WorktreeError } from './worktrees.ts';

const T = 30_000;
const BIG = 32 * 1024 * 1024;
/** Reads must not take the index lock, or the live status watcher could make a stage/commit fail. */
const READ_ENV = { ...process.env, GIT_OPTIONAL_LOCKS: '0' };

const g = (runner: Runner, cwd: string, args: string[], extra: { stdin?: string; timeoutMs?: number; read?: boolean } = {}) =>
  runner.run('git', ['-c', 'core.quotepath=false', ...args], {
    cwd, timeoutMs: extra.timeoutMs ?? T, maxBuffer: BIG, stdin: extra.stdin, env: extra.read ? READ_ENV : undefined,
  });

const fail = (r: { stderr: string; stdout: string }, what: string, code: string, status = 422) =>
  new WorktreeError(code, `${what}: ${(r.stderr || r.stdout).trim() || 'unknown error'}`, status);

/** A path inside the worktree: relative, no `..`, not inside `.git`. */
export function safeRelPath(p: string): string {
  const norm = path.posix.normalize(p.replace(/\\/g, '/'));
  if (!p || p.includes('\0') || path.posix.isAbsolute(norm) || norm === '.' || norm === '..' || norm.startsWith('../') || norm === '.git' || norm.startsWith('.git/')) {
    throw new WorktreeError('invalid_path', `Not a valid path inside the worktree: ${p}`);
  }
  return norm;
}

const CONFLICT = new Set(['DD', 'AU', 'UD', 'UA', 'DU', 'AA', 'UU']);

/** Parses `git status --porcelain=v1 -z`. */
export function parsePorcelainZ(out: string): ChangedFile[] {
  const tokens = out.split('\0');
  const files: ChangedFile[] = [];
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i]!;
    if (t.length < 4) continue;
    const code = t.slice(0, 2);
    const p = t.slice(3);
    let orig: string | null = null;
    if (code[0] === 'R' || code[0] === 'C' || code[1] === 'R' || code[1] === 'C') orig = tokens[++i] ?? null;
    const untracked = code === '??';
    const conflicted = CONFLICT.has(code);
    files.push({
      path: p, origPath: orig, code: code.replace(/ /g, '.'),
      untracked, conflicted,
      staged: !untracked && !conflicted && code[0] !== ' ',
      unstaged: !untracked && !conflicted && code[1] !== ' ',
    });
  }
  return files;
}

async function hasHead(runner: Runner, cwd: string): Promise<boolean> {
  return (await g(runner, cwd, ['rev-parse', '--verify', '--quiet', 'HEAD'], { read: true })).exitCode === 0;
}

export async function getChanges(runner: Runner, cwd: string): Promise<ChangesResponse> {
  const st = await g(runner, cwd, ['status', '--porcelain=v1', '-z', '--untracked-files=all', '--branch'], { read: true });
  if (st.exitCode !== 0) throw fail(st, 'git status failed', 'git_failed', 502);
  // With --branch the first NUL-separated token is "## branch...upstream".
  const tokens = st.stdout.split('\0');
  const first = tokens[0]?.startsWith('## ') ? tokens.shift()! : '';
  const bm = /^## (?:No commits yet on |Initial commit on )?([^\s.]+(?:\.[^\s.]+)*?)(?:\.\.\..*)?(?: \[.*\])?$/.exec(first);
  const branch = bm && !first.includes('HEAD (no branch)') ? bm[1]! : null;
  const files = parsePorcelainZ(tokens.join('\0'));

  let head: ChangesResponse['head'] = null;
  if (await hasHead(runner, cwd)) {
    const m = await g(runner, cwd, ['log', '-1', '--format=%H%x1f%s%x1f%b'], { read: true });
    const [sha = '', subject = '', ...rest] = m.stdout.split('\x1f');
    const onRemote = await g(runner, cwd, ['rev-list', '-1', 'HEAD', '--not', '--remotes'], { read: true });
    head = { sha, subject, body: rest.join('\x1f').trim(), pushed: onRemote.exitCode === 0 && onRemote.stdout.trim() === '' };
  }
  return { branch, files, head };
}

export interface DiffTarget {
  path: string;
  origPath?: string | null;
  staged: boolean;
  untracked?: boolean;
}

async function rawDiff(runner: Runner, cwd: string, t: DiffTarget): Promise<string> {
  const p = safeRelPath(t.path);
  const paths = [p, ...(t.origPath ? [safeRelPath(t.origPath)] : [])];
  const common = ['--no-color', '--no-ext-diff'];
  if (t.untracked) {
    // --no-index exits 1 when the files differ; that is the normal case here.
    const r = await g(runner, cwd, ['diff', ...common, '--no-index', '--', '/dev/null', p], { read: true });
    if (r.exitCode > 1) throw fail(r, 'git diff failed', 'git_failed', 502);
    return r.stdout;
  }
  const r = await g(runner, cwd, ['diff', ...common, ...(t.staged ? ['--cached', '-M'] : []), '--', ...paths], { read: true });
  if (r.exitCode !== 0) throw fail(r, 'git diff failed', 'git_failed', 502);
  return r.stdout;
}

export async function fileDiff(runner: Runner, cwd: string, t: DiffTarget): Promise<DiffFile | null> {
  const files = parseDiff(await rawDiff(runner, cwd, t));
  const want = safeRelPath(t.path);
  const f = files.find((x) => x.path === want) ?? files[0];
  return f ? toDiffFile(f) : null;
}

export async function stage(runner: Runner, cwd: string, body: { path: string; origPath?: string | null; hunks?: string[] }): Promise<void> {
  const p = safeRelPath(body.path);
  const orig = body.origPath ? safeRelPath(body.origPath) : null;
  if (!body.hunks) {
    const r = await g(runner, cwd, ['add', '-A', '--', p, ...(orig ? [orig] : [])]);
    if (r.exitCode !== 0) throw fail(r, 'git add failed', 'stage_failed');
    return;
  }
  await applyHunks(runner, cwd, p, body.hunks, { staged: false, reverse: false });
}

export async function unstage(runner: Runner, cwd: string, body: { path: string; origPath?: string | null; hunks?: string[] }): Promise<void> {
  const p = safeRelPath(body.path);
  const orig = body.origPath ? safeRelPath(body.origPath) : null;
  if (!body.hunks) {
    const paths = [p, ...(orig ? [orig] : [])];
    const r = (await hasHead(runner, cwd))
      ? await g(runner, cwd, ['restore', '--staged', '--', ...paths])
      : await g(runner, cwd, ['rm', '--cached', '-r', '-q', '--', ...paths]); // unborn branch: nothing to restore from
    if (r.exitCode !== 0) throw fail(r, 'git restore failed', 'unstage_failed');
    return;
  }
  await applyHunks(runner, cwd, p, body.hunks, { staged: true, reverse: true });
}

/**
 * Stages (or unstages) selected hunks. The hunk ids come from the diff the user was looking at;
 * the diff is regenerated now and any id that no longer matches aborts without touching the index.
 */
async function applyHunks(runner: Runner, cwd: string, p: string, ids: string[], o: { staged: boolean; reverse: boolean }): Promise<void> {
  const parsed = parseDiff(await rawDiff(runner, cwd, { path: p, staged: o.staged }));
  const file = parsed.find((f) => f.path === p);
  if (!file) throw new WorktreeError('stale_diff', 'That file no longer has changes. Reload the diff.', 409);
  if (file.binary || file.hunks.length === 0) throw new WorktreeError('whole_file_only', 'This file can only be staged as a whole.');
  const patch = buildPatch(file, ids);
  if (!patch) throw new WorktreeError('stale_diff', 'The file changed since you loaded it. Reload the diff and try again.', 409);
  const r = await g(runner, cwd, ['apply', '--cached', '--recount', '--whitespace=nowarn', ...(o.reverse ? ['--reverse'] : []), '-'], { stdin: patch });
  if (r.exitCode !== 0) throw fail(r, 'Could not apply the selected hunks', 'patch_failed', 409);
}

export async function commit(runner: Runner, cwd: string, body: { message: string; amend: boolean }): Promise<string> {
  const message = body.message.replace(/\r\n/g, '\n').trim();
  const stagedNow = (await g(runner, cwd, ['diff', '--cached', '--quiet'], { read: true })).exitCode === 1;
  const born = await hasHead(runner, cwd);

  if (body.amend) {
    if (!born) throw new WorktreeError('nothing_to_amend', 'There is no commit to amend yet.');
    const onRemote = await g(runner, cwd, ['rev-list', '-1', 'HEAD', '--not', '--remotes'], { read: true });
    if (onRemote.exitCode === 0 && onRemote.stdout.trim() === '') {
      throw new WorktreeError('amend_pushed', 'The last commit is already on a remote. Amending it would require a force-push, which this app never does. Make a new commit instead.', 409);
    }
    if (!message && !stagedNow) throw new WorktreeError('nothing_to_amend', 'Nothing is staged and the message is unchanged.');
  } else {
    if (!stagedNow) throw new WorktreeError('nothing_staged', 'Nothing is staged. Stage some changes first.');
    if (!message) throw new WorktreeError('empty_message', 'A commit message is required.');
  }

  const args = ['commit', ...(body.amend ? ['--amend'] : [])];
  const r = message ? await g(runner, cwd, [...args, '-F', '-'], { stdin: message + '\n', timeoutMs: 120_000 })
    : await g(runner, cwd, [...args, '--no-edit'], { timeoutMs: 120_000 });
  if (r.exitCode !== 0) throw fail(r, 'git commit failed', 'commit_failed');
  const sha = await g(runner, cwd, ['rev-parse', 'HEAD'], { read: true });
  return sha.stdout.trim();
}
