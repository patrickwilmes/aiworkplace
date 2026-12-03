---
status: accepted
---

# Git and forge CLIs are the source of truth; SQLite holds only metadata

Worktrees, branches, commits, Merge Requests and Pipelines are always read live from `git`, `glab` and `gh`. The local SQLite database stores only what exists nowhere else: Work Items, their links to (Repository, branch, Merge Request), local status, notes, to-dos, settings and archive records. We rejected mirroring forge and git state into the database because the user also works in terminals and IDEs, so any cache would drift and need reconciliation logic; short-lived in-memory caching for speed is fine, persistence is not.

## Consequences

- A worktree created or deleted outside the app is reflected correctly on the next refresh; the app never "loses" it.
- Work Items reference worktrees by (repository path, branch) rather than owning them, and must tolerate dangling references.
- Forge access goes through `glab` and `gh` only (no REST fallback); a missing CLI degrades only its own features. Jira is the exception: REST with an API token, because no CLI is assumed. It was read-only here and is now create-only (see ADR 0004).
- Refresh cost is real (process spawns), so the server needs bounded concurrency and short TTL caches.
