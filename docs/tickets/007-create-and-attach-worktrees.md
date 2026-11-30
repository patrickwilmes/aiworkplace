# 007 Create and attach worktrees
Status: todo | Milestone: 1 | Blocked by: 004, 005

From a Work Item, pick a Managed Repo and create a worktree: `git fetch`, then `git worktree add ~/projects/.worktrees/<repo>/<key>-<slug> -b <prefix><key>-<slug> origin/<base>`. Attach an existing worktree manually. Persist the Link (repoPath, branch, worktreePath).

Acceptance:
- Multiple Links per Work Item across repos.
- Existing branch/path collisions produce explicit errors, nothing overwritten.
- Links to vanished worktrees show as dangling (ADR-0001), not as crashes.
