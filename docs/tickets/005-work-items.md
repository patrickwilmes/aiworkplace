# 005 Work Items: create, edit, list
Status: done | Milestone: 1 | Blocked by: 001

CRUD for Work Items with user-specified unique key, title, status (Inbox/Specifying/Ready/In progress/In review/Done/Archived), optional `jiraKey`. List grouped by status; detail page. `lastActivityAt` tracked.

Acceptance:
- Duplicate key rejected with a clear message.
- Status changes are manual; list/board is the app's main view.
- Works fully with no Jira and no repos.
