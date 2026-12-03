# AI Workplace

A single-user, local-only cockpit for one developer to track every open loop of their day: tickets, the git worktrees that implement them, and the merge requests that deliver them, across client work (Jira + GitLab) and private projects (GitHub).

## Language

**Work Item**:
The central unit of tracked work, an open loop from inception to archive. It may be linked to a Jira ticket, may be purely local, and owns zero or more Worktrees and Merge Requests.
_Avoid_: Task, issue, ticket (a ticket is the Jira-side record, not the Work Item)

**Ticket**:
A request recorded in Jira. The app can create one for a Work Item, using the Ticket Defaults, but never edits or transitions it. A Work Item can link to one.
_Avoid_: Issue (reserved for forge issues), story

**Reference**:
A web address the user attaches to a Work Item, with a required title, to keep related material (docs, designs, threads) one click away. It is added and removed by hand, never derived from the Ticket or Merge Requests, and survives Archive.
_Avoid_: Link (reserved for a Work Item's branch/Worktree/Merge Request tuple), bookmark, attachment

**Status**:
Where a Work Item stands in its lifecycle: Inbox, Specifying, Ready, In progress, In review, Testing, Awaiting Deploy (optional), Done, Archived. Set by the user; the app may only suggest a change.
_Avoid_: State, stage, phase

**Testing**:
The Status after In review, in which the reviewed change is verified before it can be considered finished.

**Awaiting Deploy**:
The optional Status after Testing, meaning tested and cleared but not yet running in production. The user can turn it on or off; while off, a Work Item goes from Testing straight to Done.
_Avoid_: Prod deployment pending, ready for prod

**Status Checklist**:
The user-defined list of Checklist Items for one Status, applying to every Work Item in that Status. It exists so a required step is never forgotten before the Work Item moves on. Distinct from a to-do.
_Avoid_: Definition of done, gate

**Checklist Item**:
One required step in a Status Checklist, which the user ticks off per Work Item.
_Avoid_: Task, to-do (a to-do is a free-form, per-Work-Item task not tied to any Status)

**Skipped Status**:
A Status a Work Item moved past in a forward jump of two or more while its Status Checklist still had unticked Checklist Items, after the user acknowledged skipping it on purpose. It stays marked while any of those items remain unticked.
_Avoid_: Bypassed, overridden

**Projects Root**:
The folder (e.g. `~/projects`) scanned for git repositories and their worktrees.
_Avoid_: Workspace

**Repository**:
A main git checkout found under the Projects Root.
_Avoid_: Repo clone, project

**Worktree**:
An additional git working directory attached to a Repository, usually serving one Work Item. It can be deleted on its own (Delete Worktree) or as part of Archive.
_Avoid_: Branch checkout, work tree

**Delete Worktree**:
Removing one Worktree's folder from disk, at any Status except Archived, without saving a snapshot. The user must acknowledge uncommitted changes (and files git ignores) that will be lost. Branches (local and remote), the Link with its Merge Request, and the Work Item's Status are left untouched; the Link remains, without a Worktree. Distinct from Archive, which preserves everything before retiring the Work Item.
_Avoid_: Remove, clean up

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
The holding area for things the user must triage: Tickets pulled from Jira and Merge Requests discovered on a Forge, none of which belong to a Work Item yet. Each can become a Work Item or be dismissed.

**Queue**:
An ordered list of Work Items the user is forced to work through in the order they were put in. Every step is the user's own action; the app starts nothing on its own. Work Items in a Queue use the regular Status. The order is enforced only for Specifying: a Work Item may enter Specifying only after every earlier Work Item has left it. A Queue is finished when all its Work Items are Done. A Work Item is in at most one Queue at a time.
_Avoid_: Batch, backlog, board

**Up next**:
The Work Item in a Queue that may enter Specifying now, because every earlier Work Item has already left it. Only a marker for the user; the order rule itself is enforced, not the marker.
_Avoid_: Current, active item

**Deferred**:
A Work Item the user pushed to the end of its Queue because it is stuck. It is not skipped; it comes around again in its new position.
_Avoid_: Skipped (reserved for Skipped Status), postponed

**Ticket Defaults**:
The app-wide, static Jira values added to every Ticket the app creates: project, issue type and a list of extra fields (e.g. a sprint or an Agile Objects field). They are never set per Work Item.
_Avoid_: Template, per-ticket fields

**Authored Merge Request**:
An open Merge Request to which the user contributed, even with a single commit. Discovered from the Forge, not only those opened through this app.

**Review Request**:
An open Merge Request assigned to the user to review.
_Avoid_: Reviewable MR

**Pipeline**:
The CI run attached to a Merge Request, shown read-only with its stages and jobs.
_Avoid_: Build, workflow

**Needs Attention**:
The surfaced subset of Work Items with something the user must act on: failing Pipeline, waiting review comments, dirty or unpushed Worktree, or staleness.

**Archive**:
The act of retiring a finished Work Item: its local changes are preserved, its Worktrees are deleted, and it leaves the active views.
_Avoid_: Close, delete, clean up

**Sprint Review**:
An opt-in mode, switched on in Settings, in which the user brackets stretches of work into Sprints and presents them from the Dashboard. While it is on, Archive happens only by ending a Sprint, never by hand.
_Avoid_: Sprint mode, work mode

**Sprint**:
A period the user starts and ends by hand, with an optional name. It collects every Work Item that changed between start and end. Only one is active at a time. Purely local: unrelated to a Jira sprint, which stays a Ticket Default.
_Avoid_: Iteration, Jira sprint

**Explicit Member**:
A Work Item the user added to the active Sprint by hand, typically because work began before the Sprint was started. It stays in until removed and is always shown on the Dashboard under its Status, even if it was already Done before the Sprint began.
_Avoid_: Pinned item, backfilled item

**Snapshot**:
The frozen record of an ended Sprint: which Work Items it covered, how they were grouped, and what was said about each. It never changes afterwards and can be reopened from the Dashboard.
_Avoid_: Report, export

**Dashboard**:
The top-level view of a Sprint, live while the Sprint is active and a Snapshot once it has ended. Shows Work Items that reached Done first, then the rest by Status, and never Archived items.
_Avoid_: Board, report

**Daily Agenda**:
An opt-in page, switched on in Settings independently of Sprint Review, that turns the last 24 hours of work into a first-person bullet list grouped by Work Item, for reading aloud in a daily meeting. It covers every Work Item that changed in that rolling window, Archived ones included, and is written on demand by a local model the user picks on the page. It is kept until the user regenerates it.
_Avoid_: Standup report, daily summary, Snapshot (a Snapshot is the frozen record of a Sprint)

**Feedback**:
A bug report or feature request about this app itself, written by the user inside the app and filed as a GitHub issue on the app's own repository. Unrelated to Tickets (Jira) and Work Items.
_Avoid_: Ticket, Work Item, report

**Feedback Type**:
Whether Feedback is a Bug or a Feature Request. A Bug is filed ready for an agent to fix directly; a Feature Request is filed for triage and may be left waiting for the user to clarify.
