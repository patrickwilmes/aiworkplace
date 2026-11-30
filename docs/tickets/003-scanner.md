# 003 Scanner: repositories and worktrees
Status: done | Milestone: 1 | Blocked by: 002

Scan the Projects Root for git repositories and their worktrees via `git worktree list --porcelain`. Infer Forge from `origin` host (GitLab hostname mapped in settings, github.com = GitHub).

Acceptance:
- Repositories list shows all ~60 folders' repos with branch, forge, and worktree count; scan is lazy, bounded-concurrency, and cached with TTL.
- `.worktrees` storage dir is not listed as repos.
- Tested against throwaway repos in temp dirs (plain repo, repo with worktrees, non-git folder, no remote).
