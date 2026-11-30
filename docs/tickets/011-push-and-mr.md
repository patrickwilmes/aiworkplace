# 011 Push and Merge Request creation
Status: todo | Milestone: 1 | Blocked by: 009

`git push -u origin <branch>`: never forced; refuses default/protected branches (tests prove it). Create MR via `glab mr create` (self-hosted) or `gh pr create`, title/description prefilled from the Work Item; store `mrRef` on the Link. Never merge.
