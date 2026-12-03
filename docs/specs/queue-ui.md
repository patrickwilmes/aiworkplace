## Problem Statement

The Queue feature (an ordered list of Work Items the user must work through in order) is fully implemented on the server, but the web app has no way to use it. The user cannot create a Queue, see one, add to it, defer or remove items, or tell from a Work Item that it belongs to a Queue. Every Queue function is only reachable through the API.

## Solution

Add Queue support to the web app. A top-level "Queues" page lists active and finished Queues. A "New Queue" button opens a form where the user pastes `key | title` lines and optionally names the Queue. Submitting opens the new Queue's view, which lists items in order with their regular Status, marks the next item allowed into Specifying as "Up next", and lets the user add items, defer an item to the end, or remove it. Work Items that belong to a Queue show a badge linking back to it. Nothing runs automatically; every action stays the user's own.

## User Stories

1. As a developer, I want a "Queues" entry in the top-level navigation, so that I can reach all Queue functions from anywhere in the app
2. As a developer, I want a Queues page with Active and Finished tabs, so that I can separate the Queues I am working through from my history
3. As a developer, I want each Queue row to show its name, item count and progress (e.g. "3 of 7 Done"), so that I can see where each Queue stands at a glance
4. As a developer, I want several Queues to be active at once, so that I can run separate batches of work in parallel
5. As a developer, I want a "New Queue" button on the Queues page, so that I can start a Queue without leaving the page
6. As a developer, I want a multi-line textarea for pasted entries, so that I can turn a list from a document or chat into a Queue in one step
7. As a developer, I want a hint describing the `key | title` format and that bare titles get a generated `Q-n` key, so that I do not have to remember the syntax
8. As a developer, I want an optional name field pre-filled with the default "Queue <date>", so that I can accept the default or label the Queue myself
9. As a developer, I want the submit button disabled while the textarea is empty, so that I cannot create an empty Queue by accident
10. As a developer, I want to mix `key | title` lines and bare titles in one paste, so that I can use Jira keys where I have them and generated keys elsewhere
11. As a developer, I want the created Work Items to appear in Inbox in paste order, so that the Queue order matches what I pasted
12. As a developer, I want to land on the new Queue's view after submitting, so that I can immediately see the result
13. As a developer, I want a dismissible banner listing each rejected line with its error, so that I can see which entries were not created and why
14. As a developer, I want a clashing key to reject only its own line, so that one mistake does not discard the rest of my paste
15. As a developer, I want the banner shown even when every line was rejected, with the empty Queue opened, so that the outcome is handled the same way every time
16. As a developer, I want the Queue view to list items in order with position, key, title and Status, so that I can see the sequence I must follow
17. As a developer, I want to click an item to open its Work Item, so that I can act on it with all the regular tools
18. As a developer, I want the next item allowed into Specifying marked "Up next", so that I always know what to pick up
19. As a developer, I want later items shown as waiting, so that the enforced order is visible
20. As a developer, I want a blocked move into Specifying to show the server's rejection message, so that I understand why it did not happen
21. As a developer, I want the server to remain the only place the order rule lives, so that the UI and server can never disagree
22. As a developer, I want "Defer to end" on each item, so that I can push a stuck item to the back without blocking the rest
23. As a developer, I want a Deferred item to carry a "Deferred" marker in the Queue view, so that I can tell it has already come around once
24. As a developer, I want "Remove from Queue" on each item without a confirmation, so that detaching is a quick single click
25. As a developer, I want removal to never delete the Work Item, so that removing is always safe
26. As a developer, I want an "Add" action on the Queue view, so that I can append work I did not paste originally
27. As a developer, I want to pick an existing Work Item from a searchable list, so that I can find it quickly
28. As a developer, I want that list to exclude Work Items already in a Queue, so that I cannot pick one that would be rejected
29. As a developer, I want to pick an Inbox Ticket from the same Add action, so that a pulled Jira Ticket becomes a Work Item in the Queue in one step
30. As a developer, I want a Work Item that belongs to a Queue to show a badge with the Queue name and position, so that I know it is part of an ordered batch
31. As a developer, I want the badge on both the Work Item detail and list rows, so that I see it wherever I meet the Work Item
32. As a developer, I want the badge to link to the Queue view, so that I can jump to the surrounding order
33. As a developer, I want a Queue to move to Finished automatically when all its Work Items are Done, so that I do not tidy up by hand
34. As a developer, I want finished Queues viewable but read-only, so that history cannot be changed by accident
35. As a developer, I want the Queue views to refresh live when Work Items change, so that statuses I change elsewhere appear without a reload
36. As a developer, I want errors from any Queue action shown in the UI with the server's message, so that failures are never silent

## Implementation Decisions

- This is a web-only change: a UI over the existing Queue API (create, list active/finished, view, add Work Item or Inbox Ticket, defer, remove). No server, schema or glossary-term changes are needed beyond adding "Up next" to the glossary.
- New top-level "Queues" navigation entry and page, following the existing routing and navigation pattern of the app.
- Queues page has Active and Finished tabs, backed by the list endpoint's active/finished state. Rows show name, item count and Done progress.
- "New Queue" form: optional name (placeholder/default "Queue <date>", empty means the server default), multi-line entries textarea with a format hint, submit disabled while entries are empty.
- Submit always navigates to the created Queue's view, even when every line is rejected, because the API creates the Queue regardless. The rejected lines returned by the API are shown in a dismissible banner with line number, text and message.
- Queue view lists items in order with position, key, title, Status, a "Deferred" marker where applicable, and an "Up next" marker on the next item allowed into Specifying. Rows link to the Work Item.
- The "Up next" marker is derived from the order and Statuses the view already has; the UI does not block actions. A rejected Specifying move surfaces the server's error message, so the server stays the single source of truth for the order rule.
- "Add" opens a searchable picker of existing Work Items not already in a Queue and of Inbox Tickets; both go through the add-to-queue endpoint.
- "Defer to end" and "Remove from Queue" are single-click actions with no confirmation. Remove only detaches the Work Item.
- Finished Queues are read-only: no Add, Defer or Remove.
- Work Item detail and list rows show a Queue badge (name and position) linking to the Queue view. This requires the Work Item data the UI receives to expose its Queue name, id and position, which is the one possible small server addition. Prefer deriving it from existing responses; add a field only if not available.
- Queue views subscribe to the existing live-update channel (`work-items`, plus `inbox` for the Add picker) like the other views.
- Add "Up next" to `GLOSSARY.md`: the Work Item in a Queue that is next allowed to enter Specifying. No ADR is needed.

## Testing Decisions

- A good test drives the app as a user would through the browser and asserts on visible outcomes and resulting state, never on component internals.
- One seam only: a Playwright end-to-end spec against the real server and database. No new unit or component test seams.
- The spec covers: creating a Queue from a mixed paste; a clashing key rejecting only its line with the banner shown; an all-rejected paste opening an empty Queue with the banner; default and custom names; order and Statuses in the Queue view; adding an existing Work Item and an Inbox Ticket; excluding already-queued Work Items from the picker; defer and remove; the "Up next" marker; a blocked Specifying move showing the server's message; the Queue badge on Work Item views; a Queue moving to Finished when all items are Done and being read-only there.
- Prior art: the existing Playwright smoke test for the e2e setup, and the server-side API tests for Queues, which already cover the rule logic and stay unchanged.

## Out of Scope

- Any change to Queue rules, ordering, deferral, completion or key generation on the server.
- Renaming, reordering by hand, or deleting a Queue.
- Running anything automatically for Queue items; every step stays the user's action.
- Unit or component tests for the UI.

## Further Notes

- Related, already shipped server issues: #67 (create), #69 (add), #70 (order rule and Worktree gate), #72 (defer/remove), #71 (completion and history).
- Use glossary terms throughout: Queue, Work Item, Status, Inbox, Ticket, Deferred. Avoid "batch", "backlog" and "board".
