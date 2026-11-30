# 004 Managed repositories and ambiguous checkouts
Status: todo | Milestone: 1 | Blocked by: 003

Mark repos as Managed (branch prefix, optional base branch). Flag Ambiguous Checkouts (inconsistent `.git` file/dir, orphaned or prunable worktrees, nested repos, worktree whose main repo is missing) and let the user resolve: Repository / Worktree of X / ignore. Decisions persist.

Acceptance:
- Only Managed Repositories offer Work Item features.
- Each ambiguity class has a fixture-based test and a distinct explanation in the UI.
- Ambiguous items never get guessed silently.
