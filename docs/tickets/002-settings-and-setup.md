# 002 Settings and Setup health screen
Status: todo | Milestone: 1 | Blocked by: 001

Settings (projects root, GitLab hostname(s), Jira host/JQL placeholders, launch commands, staleness days=3, poll interval) persisted in `~/.aiworkplace/config.json`. Setup screen checks `git`, `glab`, `gh`, `code`, and `glab/gh auth status`, with fix instructions.

Acceptance:
- Missing tool shows a clear state and disables only dependent features (inline explanation where the feature would be).
- `glab`/`gh` calls sit behind adapter interfaces so tests use fakes.
- Jira token stored/read via macOS Keychain (`security`), never written to disk or SQLite; settings UI never echoes the token.
