# AI Workplace

A single-user, local-only cockpit for one developer to track every open loop of their day: tickets, the git worktrees that implement them, and the merge requests that deliver them, across client work (Jira + GitLab) and private projects (GitHub).

## Language

**Work Item**:
The central unit of tracked work, an open loop from inception to archive. It may be linked to a Jira ticket, may be purely local, and owns zero or more Worktrees and Merge Requests.
_Avoid_: Task, issue, ticket (a ticket is the Jira-side record, not the Work Item)

**Ticket**:
A request recorded in Jira, read-only from this app's perspective. A Work Item can link to one.
_Avoid_: Issue (reserved for forge issues), story

**Reference**:
A web address the user attaches to a Work Item, with a required title, to keep related material (docs, designs, threads) one click away. It is added and removed by hand, never derived from the Ticket or Merge Requests, and survives Archive.
_Avoid_: Link (reserved for a Work Item's branch/Worktree/Merge Request tuple), bookmark, attachment

**Projects Root**:
The folder (e.g. `~/projects`) scanned for git repositories and their worktrees.
_Avoid_: Workspace

**Repository**:
A main git checkout found under the Projects Root.
_Avoid_: Repo clone, project

**Worktree**:
An additional git working directory attached to a Repository, usually serving one Work Item.
_Avoid_: Branch checkout, work tree

**Ambiguous Checkout**:
A directory the scan cannot confidently classify as a Repository or a Worktree; it is flagged for the user to decide.

**Merge Request**:
A request to merge a branch, hosted on a forge. Used as the single term for both GitLab Merge Requests and GitHub Pull Requests.
_Avoid_: PR (when speaking generically), pull request

**Forge**:
The hosting system for a Repository's remote: self-hosted GitLab (client work) or GitHub (private projects).
_Avoid_: Provider, remote host

**Managed Repository**:
A Repository the user has explicitly opted in to Work Item features (worktrees, Merge Requests, commits). Unmanaged Repositories are only listed.
_Avoid_: Tracked repo, registered repo

**Inbox**:
The holding area for Tickets pulled from Jira that have not yet become a Work Item or been dismissed.

**Pipeline**:
The CI run attached to a Merge Request, shown read-only with its stages and jobs.
_Avoid_: Build, workflow

**Needs Attention**:
The surfaced subset of Work Items with something the user must act on: failing Pipeline, waiting review comments, dirty or unpushed Worktree, or staleness.

**Archive**:
The act of retiring a finished Work Item: its local changes are preserved, its Worktrees are deleted, and it leaves the active views.
_Avoid_: Close, delete, clean up

**Feedback**:
A bug report or feature request about this app itself, written by the user inside the app and filed as a GitHub issue on the app's own repository. Unrelated to Tickets (Jira) and Work Items.
_Avoid_: Ticket, Work Item, report

**Feedback Type**:
Whether Feedback is a Bug or a Feature Request. A Bug is filed ready for an agent to fix directly; a Feature Request is filed for triage and may be left waiting for the user to clarify.
