---
status: accepted
---

# Feedback issues are created through the GitHub REST API

ADR 0001 routes all forge access through `glab` and `gh` with no REST fallback. We make one exception: filing Feedback creates a GitHub issue on this app's own repository with a direct REST call, authenticated by a fine-grained token (Issues read/write, this repository only) that the user enters in Settings and that is stored the same way as the Jira token. We rejected shelling out to `gh` because the feedback feature should not depend on the user's broader `gh` login, and a dedicated least-privilege token limits what a leaked or misused credential can do. This is a write-only path: no GitHub state is read back or cached, so ADR 0001's source-of-truth rule still holds for everything else.

## Consequences

- Feedback is unavailable until the token is configured; the entry point says so instead of failing on submit.
- The token is separate from the broader `GH_TOKEN` the Sandcastle agent uses (which also needs Contents and Pull requests write).
- Like Jira, this is a second kind of forge credential for the app to store and protect.
