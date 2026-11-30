import fs from 'node:fs';
import path from 'node:path';
import type { AmbiguityKind, CheckoutDecision } from '../shared/schemas.ts';

/** What the scanner reports; the app layer adds the user's decision. */
export interface Ambiguity {
  path: string;
  name: string;
  kind: AmbiguityKind;
  explanation: string;
  mainPath: string | null;
  options: CheckoutDecision[];
}

const OPTIONS: Record<AmbiguityKind, CheckoutDecision[]> = {
  stray_worktree: ['repository', 'worktree', 'ignore'],
  orphaned_worktree: ['worktree', 'ignore'],
  main_missing: ['worktree', 'ignore'],
  prunable_worktree: ['ignore'],
  nested_repo: ['repository', 'ignore'],
  broken_git: ['ignore'],
};

export function ambiguity(kind: AmbiguityKind, p: string, explanation: string, mainPath: string | null = null): Ambiguity {
  return { path: p, name: path.basename(p), kind, explanation, mainPath, options: OPTIONS[kind] };
}

export type GitSlot =
  | { type: 'dir' }
  | { type: 'file'; gitdir: string | null }
  | { type: 'symlink'; target: string }
  | { type: 'none' };

/** Looks at `<dir>/.git` without following symlinks. */
export function readGitSlot(dir: string): GitSlot {
  const g = path.join(dir, '.git');
  let st: fs.Stats;
  try {
    st = fs.lstatSync(g);
  } catch {
    return { type: 'none' };
  }
  if (st.isSymbolicLink()) {
    let target = '?';
    try { target = fs.readlinkSync(g); } catch { /* keep placeholder */ }
    return { type: 'symlink', target };
  }
  if (st.isDirectory()) return { type: 'dir' };
  if (st.isFile()) {
    try {
      const m = /^gitdir:\s*(.+?)\s*$/m.exec(fs.readFileSync(g, 'utf8'));
      return { type: 'file', gitdir: m ? path.resolve(dir, m[1]!) : null };
    } catch {
      return { type: 'file', gitdir: null };
    }
  }
  return { type: 'none' };
}

/** `<main>/.git/worktrees/<name>` -> `<main>`; anything else (e.g. submodules) -> null. */
export function mainFromGitdir(gitdir: string): string | null {
  const parts = gitdir.split(path.sep);
  const n = parts.length;
  if (n >= 4 && parts[n - 2] === 'worktrees' && parts[n - 3] === '.git') return parts.slice(0, n - 3).join(path.sep) || path.sep;
  return null;
}

const exists = (p: string) => {
  try { fs.statSync(p); return true; } catch { return false; }
};

/**
 * Classifies a directory whose `.git` is a file (a linked worktree). `inStorage` is true for
 * dirs found under `.worktrees`, where a healthy worktree is expected and not worth flagging.
 */
export function classifyGitFile(dir: string, gitdir: string | null, inStorage: boolean): Ambiguity | null {
  if (!gitdir) {
    return ambiguity('broken_git', dir, '`.git` here is a file that does not contain a readable `gitdir:` line, so git cannot use this folder.');
  }
  const main = mainFromGitdir(gitdir);
  if (!main) {
    return ambiguity('broken_git', dir, `\`.git\` here points to ${gitdir}, which is not a linked-worktree location (it may be a submodule), so the scan cannot tell what this folder belongs to.`);
  }
  if (!exists(path.join(main, '.git'))) {
    return ambiguity('main_missing', dir, `This folder is a git worktree of ${main}, but that main checkout is missing on disk, so git commands here will fail.`, main);
  }
  if (!exists(gitdir)) {
    return ambiguity('orphaned_worktree', dir, `This folder's \`.git\` file points to ${gitdir}, which no longer exists, although the main checkout ${main} does. git has forgotten this worktree, so it is neither a working Worktree nor a normal Repository.`, main);
  }
  if (inStorage) return null;
  return ambiguity('stray_worktree', dir, `This folder is a linked git worktree of ${main}, but it sits directly in the Projects Root rather than in the .worktrees storage folder. It could be a Worktree of that repository, or something you want listed as its own Repository.`, main);
}

export const brokenDirExplanation = (detail: string) =>
  `\`.git\` here is not a usable git directory (${detail || 'git could not read it'}), so git cannot read this folder.`;
export const symlinkExplanation = (target: string) =>
  `\`.git\` here is a symbolic link (to ${target}) rather than a directory or file, which makes it unclear what this folder is.`;
export const prunableExplanation = (repo: string) =>
  `git lists a worktree of ${repo} at this path, but the directory no longer exists. This is stale metadata; run \`git worktree prune\` in that repository to clear it.`;
export const nestedExplanation = (owner: string) =>
  `This is a git repository inside another repository (${owner}). It may be vendored code, a stray clone, or a project you want tracked separately.`;
