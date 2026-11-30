# 009 Changes view: diff, stage, commit, amend
Status: done | Milestone: 1 | Blocked by: 007

Changed-files list, per-file diff, stage/unstage per file and per hunk (`git apply --cached` from generated patches), commit message, amend.

Acceptance:
- Hunk staging verified against fixtures incl. untracked, renamed, binary, no-newline-at-EOF files.
- No history-rewriting operation other than amend of the last unpushed commit; amend refuses if the commit is already pushed.
