import type { Forge, WorktreeInfo } from '../shared/schemas.ts';

/** Parses `git worktree list --porcelain`. The first record is the main worktree. */
export function parseWorktreeList(out: string): WorktreeInfo[] {
  const result: WorktreeInfo[] = [];
  for (const block of out.split(/\n\s*\n/)) {
    const lines = block.split('\n').map((l) => l.trimEnd()).filter(Boolean);
    const first = lines[0];
    if (!first?.startsWith('worktree ')) continue;
    const wt: WorktreeInfo = {
      path: first.slice('worktree '.length),
      branch: null,
      head: null,
      isMain: result.length === 0,
      bare: false,
      detached: false,
      locked: false,
      prunable: false,
    };
    for (const l of lines.slice(1)) {
      if (l.startsWith('HEAD ')) wt.head = l.slice(5);
      else if (l.startsWith('branch ')) wt.branch = l.slice(7).replace(/^refs\/heads\//, '');
      else if (l === 'bare') wt.bare = true;
      else if (l === 'detached') wt.detached = true;
      else if (l === 'locked' || l.startsWith('locked ')) wt.locked = true;
      else if (l === 'prunable' || l.startsWith('prunable ')) wt.prunable = true;
    }
    result.push(wt);
  }
  return result;
}

/** Extracts the host from https://, ssh://, git:// and scp-like (git@host:path) remote URLs. */
export function remoteHost(url: string): string | null {
  const u = url.trim();
  if (!u) return null;
  const scp = /^(?:[^@/\s]+@)?([^:/\s]+):(?!\/\/)/.exec(u);
  if (scp && !/^[a-z][a-z0-9+.-]*:\/\//i.test(u)) return scp[1]!.toLowerCase();
  try {
    return new URL(u).hostname.toLowerCase() || null;
  } catch {
    return null;
  }
}

export function inferForge(host: string | null, gitlabHosts: readonly string[]): Forge {
  if (!host) return 'unknown';
  if (host === 'github.com' || host === 'www.github.com') return 'github';
  if (gitlabHosts.some((h) => h.trim().toLowerCase() === host)) return 'gitlab';
  return 'unknown';
}
