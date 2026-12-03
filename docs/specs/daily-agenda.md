## Problem Statement

Every day I have a scrum meeting where I must say what I did since the last one. Today I reconstruct that from memory by clicking through Work Items, Merge Requests and commits, and I forget things: a note edited, a Checklist Item ticked, a review comment answered. The app already knows all of this, but it only summarises work when a Sprint ends (ADR 0006), and the change log it relies on is written only while a Sprint is active. Outside a Sprint, or between Sprints, there is nothing to ask "what did I do in the last 24 hours?".

## Solution

A new opt-in page, the Daily Agenda. It is switched on in Settings, independently of Sprint Review, and appears as a top-level menu item. The page has one button, "Generate Daily Agenda". Pressing it finds every Work Item that changed in the last rolling 24 hours (Archived ones included), reads what happened on each, and has a local Ollama model write first-person bullets grouped by Work Item. The user picks the model from a dropdown on the page, preselected from the Settings default, and the pick applies to this page only. The result stays on the page until the user regenerates it, and a Copy button puts it on the clipboard as Markdown, ready to read aloud or paste into chat.

## User Stories

1. As a user, I want the Daily Agenda to be off by default and switched on in Settings, so that people who don't run daily meetings never see a menu item they don't need
2. As a user, I want that switch to be independent of Sprint Review, so that I can use the Agenda without bracketing my work into Sprints
3. As a user, I want the Daily Agenda menu item to appear at the top level next to the Dashboard when enabled, so that I can reach it in one click before a meeting
4. As a user, I want the menu item to disappear when I switch the feature off, so that the navigation stays clean
5. As a user, I want the page to work when no Sprint is active, so that it is useful every day and not only inside a Sprint
6. As a user, I want a single "Generate Daily Agenda" button, so that producing the list is one action
7. As a user, I want the page to show the start of the window ("Changes since Wed 09:14"), so that I know exactly which period the list covers
8. As a user, I want the window to be a rolling 24 hours back from the moment I click, so that it matches how I described the meeting
9. As a user, I want every Work Item modified in the window to be considered, so that nothing I did is left out
10. As a user, I want Status changes to count as modifications, so that "moved X to In review" appears in my list
11. As a user, I want added or ticked to-dos to count, so that small progress is visible
12. As a user, I want note edits to count, so that thinking and specifying work is not invisible
13. As a user, I want ticked Checklist Items to count, so that verification steps are reported
14. As a user, I want added References to count, so that research I attached is mentioned
15. As a user, I want a created Link or Worktree to count, so that starting work on a Work Item shows up
16. As a user, I want my own commits on linked branches in the window to count and be read, so that the list says what I actually built
17. As a user, I want commits by other people on a shared branch to be ignored, so that first-person bullets never claim work that isn't mine
18. As a user, I want merge commits to be ignored, so that housekeeping doesn't drown out real work
19. As a user, I want Merge Requests opened, merged or closed in the window to count, so that delivery is reported
20. As a user, I want review comments I posted or received in the window to count, so that review work is reported
21. As a user, I want Merge Request information fetched live from the Forge, so that it is never stale and nothing is mirrored (ADR 0003)
22. As a user, I want a Work Item to still be written up when the Forge cannot be reached, with a visible note that Merge Request information was unavailable, so that one failing CLI doesn't spoil the whole Agenda
23. As a user, I want Archived Work Items that changed in the window to be included, so that what I finished and archived yesterday is still mentioned
24. As a user, I want an Archived Work Item's commits read from its linked branches while they exist, so that finished work still has detail
25. As a user, I want an Archived Work Item whose branch is gone to be listed from its change log and Merge Request information, so that deleted branches don't make finished work disappear
26. As a user, I want each Work Item to get its own heading with its key and title, so that I can follow the list item by item
27. As a user, I want the bullets under each heading written in the first person, so that I can read them aloud as they are
28. As a user, I want one model call per Work Item, so that large diffs stay within the model's limits
29. As a user, I want large diffs trimmed (generated and lock files dropped, biggest files cut) with a note when it happened, so that generation stays reliable and honest
30. As a user, I want the model to receive the Work Item's title, key, Status transitions, change entries, commit messages, diffs and Merge Request information, so that the bullets are grounded in real data
31. As a user, I want the spec text left out of the model's input, so that long specs don't crowd out the actual work
32. As a user, I want a model dropdown on the page, so that I can choose a stronger model for a day I need better prose
33. As a user, I want the dropdown preselected from the Settings default, so that I don't pick on every visit
34. As a user, I want my pick on this page to override the Settings default without changing it, so that experimenting never alters my configuration
35. As a user, I want the dropdown to list only models installed on my configured Ollama, so that I can't pick something that will fail
36. As a user, I want a Settings default that is no longer installed to be labelled "(not installed)", so that I can see why it won't work
37. As a user, I want the page to link to Settings for installing models, so that I know where to go without a second install flow here
38. As a user, I want no cloud model option, so that client code never leaves my machine (ADR 0006)
39. As a user, I want clicking the button to start generation in the background and return immediately, so that the app stays usable while a local model works
40. As a user, I want to see progress such as "3 of 7", so that I know it is working and how long is left
41. As a user, I want generation to keep running when I leave the page, so that browsing the app doesn't cancel it
42. As a user, I want to see progress again when I return mid-generation, so that I'm not left wondering
43. As a user, I want the button disabled while a generation runs, so that I don't start a second one by accident
44. As a user, I want a popup on whichever page I'm on when generation finishes, so that I can do other work and still know it's done
45. As a user, I want a popup with the reason when generation fails as a whole, so that I know what went wrong
46. As a user, I want the finished list to stay on the page until I regenerate it, so that I can reopen it during the meeting
47. As a user, I want the list to survive a reload and a server restart, so that a restart before the meeting doesn't lose it
48. As a user, I want the stored Agenda to show when it was generated, which window it covers and which model wrote it, so that I can judge how fresh and trustworthy it is
49. As a user, I want only the latest Agenda kept, so that the page stays simple
50. As a user, I want a failed regeneration never to replace the last good Agenda, so that a flaky run can't wipe what I had
51. As a user, I want a Copy button that copies the Agenda as Markdown, so that I can paste it into chat or a call
52. As a user, I want a Work Item whose generation failed to show "not generated" with a retry for that item, so that one bad item doesn't cost me the rest
53. As a user, I want a failed item to keep its heading and its raw facts, so that I still have something to say in the meeting
54. As a user, I want a clear message with a Retry button when Ollama is unreachable, so that I can start it and try again
55. As a user, I want the page to tell me when nothing changed in the window, without calling the model, so that I'm not made to wait for an empty answer
56. As a user, I want the change log recorded all the time and not only during a Sprint, so that the Agenda can see what happened on any day
57. As a user, I want the first day after this ships to still produce the best list possible from what exists (recent update times and commits), so that the feature is useful straight away
58. As a user, I want old change log entries pruned after about 30 days, so that the database doesn't grow without bound
59. As a user, I want pruning never to remove entries an active Sprint still needs, so that Sprint Review keeps working
60. As a user, I want Sprint Review's behaviour to stay exactly as it is, so that adding the Agenda breaks nothing
61. As a user, I want nothing about my projects or code to leave my machine, so that the guarantee in ADR 0006 holds

## Implementation Decisions

- **Settings:**
  - A new boolean setting turns the Daily Agenda on, default off, shown in Settings next to Sprint Review.
  - The existing Ollama model setting remains the default for the page. There is no second model setting.
  - The setting is independent of Sprint Review, and neither reads the other.
- **Navigation:** The top-level menu shows a "Daily Agenda" entry only while the setting is on. The route itself is reachable only when enabled and otherwise sends the user to the default page.
- **Glossary and docs:**
  - **Daily Agenda** is already defined in `GLOSSARY.md`.
  - The Ollama model-dropdown spec says choosing different models for different features is out of scope. It gets a note that the Daily Agenda page overrides the model for itself only, and that no second setting was added.
  - ADR 0006 gets one added consequence: the Daily Agenda reuses the same local-only Ollama rule and is generated on demand rather than at End.
  - No new ADR, because the choices are reversible and follow existing decisions.
- **Change log always on:**
  - The Work Item change log is recorded on every change, not only while a Sprint is active. The comment on its schema ("written only while a Sprint is active") is updated.
  - The kinds of change recorded are widened beyond today's Status changes. This covers to-do added, ticked or removed, note edited, Checklist Item ticked, Reference added or removed, Link or Worktree created, and Merge Request linked.
  - Existing change kinds and their consumers (Sprint membership and the Dashboard) behave as before.
  - Entries older than about 30 days are pruned. Pruning keeps every entry at or after the start of the active Sprint, so Sprint Review is unaffected.
  - There is no backfill. For days before the change ships, the Agenda can only rely on the Work Item's update timestamps and on git.
- **Finding changed Work Items:** A Work Item is included when, within the window, any of the following is true: it has change log entries, its update or activity time falls in the window (covers pre-existing data), it has an author-matching commit on a linked branch, or a linked Merge Request had activity. Archived Work Items are included on the same terms.
- **Commit reading:**
  - It reuses the commit and diff reading already used for Sprint descriptions. It is scoped to the window, to the Repository's configured git author, and excludes merge commits.
  - For an Archived Work Item it reads the linked branches (local, then remote). If neither exists, it returns no commits and the Work Item falls back to its change log and Merge Request information.
  - Git remains the source of truth (ADR 0001).
- **Merge Request information:**
  - It is fetched live through the Forge CLIs and is never stored (ADR 0003).
  - It covers opened, merged or closed in the window, plus review comments posted or received in the window.
  - A CLI failure for a Work Item marks that item's input with "Merge Request information unavailable" and generation continues.
- **Model input per Work Item:** The model gets the title, key, Status transitions and other change entries in the window, commit messages and trimmed diffs, and Merge Request information. It does not get the spec. Diffs are trimmed as in ADR 0006 (generated and lock files dropped, biggest files cut) and the output says when it was truncated. The prompt asks for short first-person bullets, in past tense, with no invented facts.
- **Output assembly:** The Work Item heading (key and title) is produced by code, never by the model. The model writes only the bullets. The Agenda is assembled as Markdown with one section per Work Item. Work Items are ordered by the most recent change first.
- **Generation as a background job:**
  - It follows the same pattern as the model-install pull. The server runs a single job at a time and keeps progress (completed and total Work Items) in memory only.
  - Starting a job returns immediately. A second start while one runs is rejected with a conflict.
  - A job that runs to completion publishes one completion event on the existing event hub, with a stable id and an ok or error result. Progress is deliberately not pushed over the event stream, because any non-hello event invalidates every cached query.
  - The page polls a status endpoint about once a second, only while a job is active and the page is open.
  - The toast host from the model-dropdown work shows the completion popup on any page, with the same "tab became visible" catch-up and the same remembered-ids rule so a reload doesn't replay.
- **Per-item failure and retry:**
  - A Work Item whose model call fails is recorded as "not generated" with its error, and the rest continue.
  - A per-item retry regenerates just that Work Item against the same window and model used by the stored Agenda, and replaces that section.
  - If Ollama is unreachable for the whole job, the job fails as a whole. The page shows the error and a Retry button.
  - A whole-job failure never replaces the stored Agenda.
- **Stored Agenda:**
  - Exactly one Agenda is stored: the Markdown text, the per-item results (including "not generated" markers and their errors), the generated-at time, the window start, and the model used.
  - It is replaced as a whole when a new job completes successfully, including a job that finished with some items not generated.
  - There is no history, and it is not part of any Snapshot.
- **Empty window:** If no Work Item qualifies, the server answers "nothing changed" without calling the model, and does not replace the stored Agenda.
- **Model list:** The page reuses the existing endpoint that lists installed models for the saved host. Options are the installed models, plus the Settings default labelled "(not installed)" if missing. The page's selection is held in the page only and is sent with the generate request. It is never written to settings. There is no install flow on this page, only a link to Settings.
- **Endpoints (contracts):**
  - A generate endpoint takes the chosen model and starts the job, returning immediately or a conflict if one is running.
  - A status endpoint returns the active job's progress, or none, plus the last finished result's id.
  - A read endpoint returns the stored Agenda or none.
  - A per-item retry endpoint takes a Work Item and regenerates that section.
  - All of them are available only while the feature is enabled.
- **Schema changes:** One new table holds the single stored Agenda. The change log table gains no required columns, but its comment and its set of kinds are widened. No other tables change.
- **Web helpers:** The Copy button writes the stored Markdown. The window label ("Changes since Wed 09:14") is produced by a small pure helper from the window start and the current locale.

## Testing Decisions

- **What a good test looks like:** It exercises external behaviour only, meaning HTTP responses, published events and the stored Agenda as read back through the API. It ignores internal state shape, prompt wording and call order.
- **Primary seam: the app booted with injected fakes**, the same pattern as the Sprint snapshot and description tests. The fake Ollama client gains controllable modes (ok, unavailable, fail for one named Work Item, slow to hold a job open). The existing git fixture and its fake Forge reading supply commits, branches and Merge Request information. There is one seam: the booted app over HTTP.
- **Server behaviour to cover:**
  - The feature is unavailable until the setting is on, and independent of Sprint Review.
  - A change log entry is written outside a Sprint for each widened change kind.
  - Entries older than 30 days are pruned, and an active Sprint's entries are kept.
  - A Work Item changed 23h ago is included, and one changed 25h ago is not.
  - An Archived Work Item changed in the window is included.
  - Only the user's own commits are read, and merge commits are ignored.
  - An Archived Work Item with a deleted branch is still listed from its change log.
  - A Forge failure still generates the item and records the "unavailable" note.
  - The model is chosen per request and never changes saved settings.
  - Generation returns immediately, reports progress while running, and rejects a second start.
  - A finished job publishes exactly one completion event with a stable id.
  - A per-item failure leaves "not generated" for that item and completes the others, and a per-item retry fixes it.
  - A whole-job failure with Ollama down leaves the previous stored Agenda intact.
  - An empty window answers "nothing changed" without calling the model.
  - The stored Agenda survives an app restart, and a successful regeneration replaces it.
  - Sprint Review's existing change, dashboard and End behaviour are unchanged.
- **Pure web helpers:** Unit tests for the window label, for the model option builder (the "(not installed)" default and no duplicates), and for the rule deciding whether a finished job still needs a toast. The repo doesn't appear to have web component tests, so no UI rendering tests are proposed.
- **Prior art:** `snapshots.test.ts` and `descriptions.test.ts` (injected fake Ollama, git fixture, Ollama down, per-item failure), `changes.test.ts` (change log), `commits.test.ts` and `diff.test.ts` (commit and diff reading), `forgeRead.test.ts` and `mrview.test.ts` (Forge reading), `settings.test.ts` (settings), and the model-dropdown spec's tests for the pull job, completion event and toast rule.

## Out of Scope

- A history of past Agendas, or exporting one to a file.
- A different window, such as since the previous working day or a custom range.
- Cloud models, or any model host other than the configured Ollama.
- Installing, deleting or updating models from the Daily Agenda page.
- A second, Agenda-specific model setting, because the page choice is not saved.
- Cancelling a running generation.
- Posting the Agenda anywhere (Slack, Jira, email), or scheduling it automatically.
- Editing the generated bullets inside the app.
- Backfilling the change log for days before this ships.
- Including the spec text in the model's input.
- Any change to Sprint Review, Snapshots or the Dashboard.

## Further Notes

- The always-on change log reverses an earlier choice that it exists only for Sprints. This is why the schema comment changes and why pruning protects the active Sprint.
- Rolling 24 hours will miss Friday on a Monday. The window label makes that visible, and a wider window is a deliberate follow-up, not part of this spec.
- Heading text coming from code, not the model, is intentional. It guarantees every changed Work Item is represented even if the model misbehaves.
- ADR 0006's promise holds: nothing leaves the machine, and Ollama being down never blocks anything else in the app.
