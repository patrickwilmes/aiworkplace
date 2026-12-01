# AI Workplace: Spec

Vocabulary follows [GLOSSARY.md](../GLOSSARY.md). Key decision: [ADR-0001](adr/0001-git-and-forge-clis-are-source-of-truth.md).

## 1. Problem

Working on several specs and tickets in parallel (AI-assisted) produces many git worktrees and Merge Requests across client work (Jira + self-hosted GitLab) and private projects (GitHub). There is no single place to see and drive all open loops of a day.

## 2. Goals

One local web app, for one user, that tracks every open loop (Work Item), drives its git/MR flow, and retires it cleanly when finished. Good UX is an explicit goal, not a nice-to-have.

## 3. Non-goals (v1)

Jira writes; merging MRs; force-push; pushing to default/protected branches; rebase, cherry-pick, conflict resolution; embedded terminal; agent orchestration; spec/ticket generation; multi-user; auth; mobile; REST fallback for GitLab/GitHub.

## 4. Architecture

- Single repo, single `package.json`: `server/`, `web/`, `shared/`. `npm run dev` starts both; `npm start` serves the built UI from the server.
- **Web**: Vite, React, TanStack Query + Router, Tailwind + shadcn/ui, a diff viewer component.
- **Server**: Node 24, TypeScript, Fastify or Hono, Zod-validated routes with types shared to the client. Binds `127.0.0.1` only; rejects requests whose `Origin`/`Host` is not the app's own.
- **Storage**: SQLite (`better-sqlite3` + Drizzle, migrations) at `~/.aiworkplace/db.sqlite`. Archives at `~/.aiworkplace/archive/<key>/`. Config at `~/.aiworkplace/config.json`.
- **Live updates**: Server-Sent Events push change notifications; UI invalidates queries.
- **Process execution**: `execFile` with argument arrays only, never shell strings. Bounded concurrency, timeouts, per-command TTL cache (in-memory).
- **Secrets**: Jira token in macOS Keychain (`security` CLI), never in SQLite or config.
- Per ADR-0001: git/forge state is read live, never persisted.

## 5. Domain model (persisted)

- **WorkItem**: `key` (user-specified, unique; Jira key if linked), `title`, `status` (Inbox | Specifying | Ready | In progress | In review | Done | Archived), `jiraKey?`, `notesMd`, `specPath?`, `createdAt`, `updatedAt`, `lastActivityAt`.
- **Todo**: `workItemId`, `text`, `done`, `order`.
- **Link** (a Work Item's tuple): `workItemId`, `repoPath`, `branch`, `worktreePath?`, `mrRef?` (forge + iid/number). Many per Work Item.
- **ManagedRepo**: `path`, `branchPrefix`, `baseBranch?` (default: remote default), `forge` override?.
- **InboxTicket**: cached Jira ticket snapshot (`key`, summary, status, url, `dismissed`). The only cached forge-like data, since Jira has no local source.
- **ArchiveRecord**: `workItemId`, `archivedAt`, `archiveDir`, summary JSON.
- **Settings**: projects root, Jira host + JQL, GitLab hostname(s), launch commands, staleness days (default 3), poll interval.

Aggregated Work Item status is derived from its Links (e.g. "2 of 3 merged"); manual status always wins, derived states appear as one-click suggestions.

## 6. Features

### 6.1 Setup and health
Checks `git`, `glab`, `gh`, `code`, Jira reachability/token; `glab auth status`, `gh auth status`. Shows fix instructions. Missing/unauthenticated tool disables only dependent features, with an inline explanation where those features would appear.

### 6.2 Scanner
Scans the Projects Root for git repositories and worktrees (`git worktree list`). Dot-folder `.worktrees` is recognised as worktree storage. Anything where main-vs-worktree is unclear (e.g. `.git` file vs dir inconsistencies, orphaned/prunable worktrees, nested repos) becomes an **Ambiguous Checkout** shown with a "this is a Repository / this is a Worktree of X / ignore" decision, persisted. All repos are listed; only **Managed Repositories** get Work Item features. Forge inferred from the `origin` host; self-hosted GitLab hostname mapped once in settings.

### 6.3 Work Items
Create with a user-specified key (required, unique), title, optional Jira link, optional repos. Edit status, notes (Markdown), to-dos, optional spec path. List/board grouped by status. Detail page shows its Links with live badges.

### 6.4 Worktrees
Create from a Work Item for a managed repo, in one of two modes. The folder is always `~/projects/.worktrees/<repo>/<key>-<slug>`, derived from the Work Item whatever the branch.
- **New branch**: the branch name is a text box pre-filled with `<prefix><key>-<slug>`; the whole name is editable (prefix included) and validated with `git check-ref-format`. `git fetch`, then `git worktree add --no-track <path> -b <branch> origin/<base>`. The base is the Managed Repository's base branch and is not editable here.
- **Existing branch**: a searchable dropdown (client-side, case-insensitive substring match) of the Repository's local and `origin/*` branches, de-duplicated by name. Selecting the Repository triggers a background `git fetch origin` (a failed fetch shows the stale list with a warning; a refresh button re-fetches). Branches checked out in any worktree (main checkout included) or already linked to this Work Item are shown disabled with a hint. A remote-only branch becomes a local branch tracking `origin/<name>`; an existing local branch is checked out untouched (never pulled or reset). Creation still fetches first.

Attach an existing worktree manually. Delete a worktree (refuses if dirty/unpushed unless via Archive override). Badges: dirty, ahead/behind, unpushed.

### 6.5 Commits
Per Worktree: changed-files list, per-file diff, stage/unstage per file and per hunk, commit with message, amend, commit log, commit diff.

### 6.6 Push and Merge Requests
Push Work Item branch (`git push -u origin <branch>`): never forced, refuses default/protected branches. Create MR via `glab mr create` / `gh pr create` (title/description prefilled from Work Item). Show MR state, approvals/comments waiting, link out. Never merge.

### 6.7 Pipelines
Read-only per MR: latest pipeline, stages, jobs, failed-job log tail, deep link (`glab ci` / `gh run`). Failures feed Needs Attention.

### 6.8 Jira Inbox (milestone 2)
Read-only Jira REST (configurable host, token from Keychain). Default JQL `assignee = currentUser() AND resolution = Unresolved`, editable. New tickets land in the Inbox; actions: create Work Item, dismiss, link by key.

### 6.9 Needs Attention (milestone 3)
Strip on the main view: failing Pipeline, review comments waiting, dirty or unpushed Worktree, stale Work Item (no activity for N days, default 3, only In progress / In review), Ambiguous Checkouts.

### 6.10 Archive
Confirmation screen lists exactly what will happen. Blocks if any Worktree has unpushed commits unless explicitly overridden. Saves per worktree a patch (tracked + untracked changes) and branch/commit info to `~/.aiworkplace/archive/<key>/`; runs `git worktree remove`; offers (not default) local branch deletion; never deletes remote branches. Status becomes Archived; archived items viewable read-only.

### 6.11 Open in…
"Open in VS Code" (`code <worktree>`) button on each Worktree; configurable terminal and Claude Code launch commands.

### 6.12 Refresh
On open, manual button, 5-minute poll while tab visible; git state refreshes more often (cheap). No daemon.

## 7. Testing

Unit tests for parsing (worktree list, status, diff hunks), status derivation, and safety guards (push/archive/delete refusals). Integration tests against throwaway git repos in temp dirs, with `glab`/`gh` behind an adapter interface and faked in tests. Playwright smoke test for the vertical slice.

## 8. Milestones

1. Vertical slice with local Work Items: scanner, Work Items, worktrees, commits, push, MR, pipelines, archive, VS Code.
2. Jira Inbox.
3. Needs Attention polish.

## 9. Open risks

- `glab` output varies by version/instance: prefer `--output json` / `glab api` where available, and pin a tested version range in the Setup screen.
- Hunk staging correctness: build on `git apply --cached` with generated patches; heavily test.
- Process-spawn cost across ~60 repos: scan lazily, cache with TTL, bound concurrency.
