---
status: accepted
---

# Merge Requests are discovered live through the forge CLIs; only attachments and dismissals persist

Merge Requests opened outside this app (in the forge UI, with `glab`/`gh` directly, by a teammate) are found by listing open Merge Requests per Managed Repository through `glab` and `gh`, never by a REST fallback. Discovery results are not stored: the Inbox is recomputed on each sync. Only two facts are persisted, because they exist nowhere else: the `mrRef` attached to a Link when an Authored Merge Request matches (by branch, then by Jira key in the branch or commits), and the per-Merge-Request dismissal. We rejected mirroring the forge's Merge Request list into SQLite for the reason given in ADR 0001: the user also works in the forge UI, so a mirror would drift.

Scope is bounded to keep the process-spawn cost sane: open Merge Requests only, updated in the last 90 days, in Managed Repositories. A commit counts as the user's by author email, since neither forge can filter on "has a commit by me", so each candidate's commits are fetched.

## Consequences

- Review Requests never auto-attach to a Work Item; they always go to the Inbox.
- An attached `mrRef` is a persisted pointer, not a cache: if the Merge Request is gone from the forge, it must degrade like any dangling reference.
- Dismissals are permanent and keyed by forge and Merge Request number; a dismissed Merge Request never resurfaces.
