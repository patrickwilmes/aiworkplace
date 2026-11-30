# 014 Archive flow
Status: todo | Milestone: 1 | Blocked by: 009, 011

Confirmation screen lists exactly what will happen. Blocks on unpushed commits unless explicit override. Per worktree save a patch (tracked + untracked) and branch/commit info to `~/.aiworkplace/archive/<key>/`; `git worktree remove`; optional local branch deletion (off by default); never delete remote branches. Status becomes Archived; archived items viewable read-only.

Acceptance:
- Destructive steps run only after confirm; archive written and verified before any deletion.
- Failure mid-way leaves a consistent, resumable state; tested with fixtures.
