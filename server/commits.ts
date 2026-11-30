import type { CommitDetail, CommitLog, CommitSummary } from '../shared/schemas.ts';
import { parseDiff, toDiffFile } from './diff.ts';
import type { Runner } from './exec.ts';
import { WorktreeError } from './worktrees.ts';

const T = 30_000;
const LIMIT = 200;
const FALLBACK_LIMIT = 50;
export const SHA = /^[0-9a-f]{7,40}$/i;
const SEP = '\x1f';
const REC = '\x1e';

const g = (runner: Runner, cwd: string, args: string[], timeoutMs = T) =>
  runner.run('git', ['-c', 'core.quotepath=false', ...args], { cwd, timeoutMs, maxBuffer: 32 * 1024 * 1024 });

/** Shas reachable from HEAD but from no remote-tracking ref. */
async function unpushedShas(runner: Runner, cwd: string, limit: number): Promise<Set<string>> {
  const r = await g(runner, cwd, ['rev-list', '-n', String(limit), 'HEAD', '--not', '--remotes']);
  return new Set(r.exitCode === 0 ? r.stdout.split('\n').filter(Boolean) : []);
}

function parseSummaries(out: string, unpushed: Set<string>): CommitSummary[] {
  return out.split(REC).map((r) => r.replace(/^\n/, '')).filter(Boolean).map((rec) => {
    const [sha = '', author = '', date = '', subject = ''] = rec.split(SEP);
    return { sha, shortSha: sha.slice(0, 8), author, date, subject, unpushed: unpushed.has(sha) };
  });
}

/** Commits on the worktree's branch since `baseRef` (or the latest few when no base is known). */
export async function commitLog(runner: Runner, cwd: string, baseRef: string | null): Promise<CommitLog> {
  let base: string | null = null;
  if (baseRef) {
    const ok = await g(runner, cwd, ['rev-parse', '--verify', '--quiet', `${baseRef}^{commit}`]);
    if (ok.exitCode === 0) base = baseRef;
  }
  const n = base ? LIMIT : FALLBACK_LIMIT;
  const fmt = `--format=%H${SEP}%an${SEP}%aI${SEP}%s${REC}`;
  const r = await g(runner, cwd, ['log', '-n', String(n + 1), fmt, base ? `${base}..HEAD` : 'HEAD']);
  if (r.exitCode !== 0) {
    // An unborn branch has no log; that is an empty history, not an error.
    if (/does not have any commits|unknown revision/.test(r.stderr)) return { base, commits: [], truncated: false };
    throw new WorktreeError('git_failed', `git log failed: ${r.stderr.trim()}`, 502);
  }
  const all = parseSummaries(r.stdout, await unpushedShas(runner, cwd, n + 1));
  return { base, commits: all.slice(0, n), truncated: all.length > n };
}

export async function commitDetail(runner: Runner, cwd: string, sha: string): Promise<CommitDetail> {
  if (!SHA.test(sha)) throw new WorktreeError('invalid_sha', 'Not a valid commit id.');
  const ok = await g(runner, cwd, ['rev-parse', '--verify', '--quiet', `${sha}^{commit}`]);
  if (ok.exitCode !== 0) throw new WorktreeError('commit_not_found', 'No such commit in this Repository.', 404);
  const full = ok.stdout.trim();

  const meta = await g(runner, cwd, ['show', '-s', `--format=%H${SEP}%an${SEP}%aI${SEP}%s${SEP}%b`, full]);
  if (meta.exitCode !== 0) throw new WorktreeError('git_failed', `git show failed: ${meta.stderr.trim()}`, 502);
  const [h = full, author = '', date = '', subject = '', ...rest] = meta.stdout.split(SEP);
  const body = rest.join(SEP).trim();

  // --first-parent -m: a merge shows its diff against the first parent, which `parseDiff` can read.
  const diff = await g(runner, cwd, ['show', '--format=', '-m', '--first-parent', '--patch', '--no-color', '--no-ext-diff', full]);
  if (diff.exitCode !== 0) throw new WorktreeError('git_failed', `git show failed: ${diff.stderr.trim()}`, 502);

  const contained = await g(runner, cwd, ['rev-list', '-1', full, '--not', '--remotes']);
  return {
    sha: h, shortSha: h.slice(0, 8), author, date: date.trim(), subject, body,
    unpushed: contained.exitCode === 0 && contained.stdout.trim() !== '',
    files: parseDiff(diff.stdout).map(toDiffFile),
  };
}
