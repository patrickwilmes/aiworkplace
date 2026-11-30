# Tickets

Local tickets derived from [../spec.md](../spec.md). One file per ticket; update `Status:` in place (`todo | doing | done`). Each ticket is a vertical slice: demoable end to end (server, UI, tests) unless marked otherwise.

| # | Ticket | Milestone | Blocked by |
|---|--------|-----------|------------|
| 001 | Project skeleton and walking skeleton | 1 | none |
| 002 | Settings and Setup health screen | 1 | 001 |
| 003 | Scanner: repositories and worktrees | 1 | 002 |
| 004 | Managed repositories and ambiguous checkouts | 1 | 003 |
| 005 | Work Items: create, edit, list | 1 | 001 |
| 006 | Work Item notes and to-dos | 1 | 005 |
| 007 | Create and attach worktrees | 1 | 004, 005 |
| 008 | Worktree status badges and live refresh | 1 | 007 |
| 009 | Changes view: diff, stage, commit, amend | 1 | 007 |
| 010 | Commit log and commit diff | 1 | 007 |
| 011 | Push and Merge Request creation | 1 | 009 |
| 012 | Merge Request and Pipeline view | 1 | 011 |
| 013 | Open in VS Code and launchers | 1 | 007 |
| 014 | Archive flow | 1 | 009, 011 |
| 015 | Jira Inbox | 2 | 002, 005 |
| 016 | Needs Attention strip | 3 | 008, 012, 015 |
| 017 | Derived status suggestions and aggregate status | 3 | 012 |
| 018 | UX polish and Playwright smoke test | 3 | all |
