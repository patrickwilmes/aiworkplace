---
status: accepted
---

# Merge Requests are discovered live through the forge CLIs and not stored

The Inbox lists open Merge Requests found by calling `glab` and `gh` on each sync or manual refresh, and holds the result in memory only. This extends [ADR 0001](0001-git-and-forge-clis-are-source-of-truth.md): the forge is the source of truth, so we do not mirror Merge Requests into SQLite. Only two things persist: the Merge Request reference attached to a Link, and per-Merge-Request dismissals keyed by Forge and number.

## Consequences

- Discovery covers Managed Repositories only, and open Merge Requests updated in the last 90 days.
- A missing or unauthenticated CLI degrades only discovery; Tickets and everything else keep working.
- A persisted Merge Request reference must degrade gracefully when the Merge Request has vanished from the Forge.
- The adapter stays read-only: it cannot merge, approve or close.
