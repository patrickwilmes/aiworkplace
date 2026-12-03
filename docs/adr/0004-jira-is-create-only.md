---
status: accepted
---

# Jira is create-only: the app may create Tickets but never edits them

ADR 0001 made Jira read-only. The app may now create a Ticket for a Work Item, from a modal where the user confirms title and description, with the static Ticket Defaults (project, issue type, extra fields such as sprint) added to every Ticket. After creation the app never edits, transitions or comments on the Ticket; the Jira key is stored on the Work Item and its `key` is not changed. We rejected full read-write Jira because the app would then have to mirror Ticket state and handle conflicting edits, and we rejected pushing the finished specification into the Ticket for the same reason: the spec lives in the repository.

## Consequences

- The Jira API token needs permission to create issues; a token without it fails only the create action.
- Creating a Ticket is always a user action (a button), never an automatic or background step.
- Ticket Defaults are app-wide Settings, never per Work Item, so every Ticket carries the same required fields (for example sprint). A value that rotates, like the sprint, is updated by hand in Settings.
- The Work Item `key` stays stable, so Worktree and branch names (built from it) never change when a Ticket is created later.
