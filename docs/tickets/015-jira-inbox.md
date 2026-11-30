# 015 Jira Inbox
Status: todo | Milestone: 2 | Blocked by: 002, 005

Read-only Jira REST client (configurable host, token via Keychain). Editable JQL (default `assignee = currentUser() AND resolution = Unresolved`). Tickets land in Inbox; create Work Item, dismiss, link by key; Jira status shown on linked Work Items for information only.

Acceptance: no write calls to Jira exist in code (test asserts only GET); errors/auth failures surface in Setup.
