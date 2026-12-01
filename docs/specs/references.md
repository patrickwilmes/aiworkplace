# Spec: Work Item References

## Problem Statement

A Work Item is rarely just a branch and a Merge Request. The material around it (design docs, Figma files, Slack threads, a related Ticket, a runbook) lives in browser tabs, chat history and my head. I paste URLs into the Markdown notes, but they are buried in prose and not one click away when I come back to the Work Item days later.

## Solution

Each Work Item gets a **Reference** list on its detail page, directly below the notes. A Reference is a titled web address. I can add one with a title and a URL, remove one, and click one to open it in a new browser tab. The list keeps the order I added them in. References are curated by hand; they are separate from the Work Item's Ticket and Merge Requests, and they survive Archive.

## User Stories

1. As the user, I want a References section on the Work Item detail page below the notes, so that related material sits next to what I wrote about the work.
2. As the user, I want to add a Reference with a title and a URL, so that I can tell what each address is without opening it.
3. As the user, I want the title to be required, so that every Reference is recognizable in the list.
4. As the user, I want the title trimmed and limited to 200 characters, so that blank-looking or runaway titles are not accepted.
5. As the user, I want the URL trimmed and limited to 2048 characters, so that pasted whitespace does not break it and the list stays sane.
6. As the user, I want only `http` and `https` URLs accepted, so that I never click a `javascript:` or `file:` address by accident.
7. As the user, I want an inline error when the title or URL is invalid, so that I know what to fix.
8. As the user, I want the form to keep my text when validation fails, so that I do not retype a long URL.
9. As the user, I want adding a URL that is already on this Work Item rejected with a clear message, so that the list does not fill with duplicates.
10. As the user, I want the same URL allowed on different Work Items, so that shared material can be referenced wherever it is relevant.
11. As the user, I want the duplicate check to compare the trimmed URL exactly, so that behaviour is predictable.
12. As the user, I want to click a Reference to open it in a new browser tab, so that I keep my place in the app.
13. As the user, I want Reference links to open with `noopener noreferrer`, so that the target page cannot reach back into the app.
14. As the user, I want to remove a Reference with one click and no confirmation, so that tidying up is quick; re-adding is cheap.
15. As the user, I want References listed in the order I added them, so that the list does not reshuffle.
16. As the user, I want the add form to be inline in the section, so that I never leave the detail page or open a modal.
17. As the user, I want the form cleared and the new Reference visible after adding, so that I can add several in a row.
18. As the user, I want the section to show an empty state when there are none, so that I know where to add the first one.
19. As the user, I want Enter in the form to submit it, so that adding is keyboard-friendly.
20. As the user, I want each Reference's remove button to have an accessible label that names the Reference, so that it works with a screen reader.
21. As the user, I want References kept when I Archive a Work Item and still visible on the archived item, so that I can find the material later.
22. As the user, I want References removed with their Work Item if it is ever deleted, so that no orphans remain.
23. As the user, I want adding or removing a Reference not to count as activity on the Work Item, so that curating links does not hide a stale Work Item from Needs Attention.
24. As the user, I want Reference management to be accepted only from local requests, like the rest of the app, so that nothing else on the network can edit them.
25. As the user, I want References on the detail page only and the board and list cards unchanged, so that the overview stays uncluttered.
26. As the user, I want References not to be copied from or into the Ticket or Merge Request links, so that each list means one thing.

## Implementation Decisions

- **Reference** is defined in `GLOSSARY.md`; use it in code, UI copy and tests. Do not call it a Link: **Link** is already the term used by the spec and the `links` table for a Work Item's repo/branch/Worktree/Merge Request tuple.
- **Data:** a new table of References belonging to a Work Item (cascade delete with the Work Item), holding title, URL and creation time. Identity and ordering come from the creation order. A uniqueness constraint on (Work Item, URL) backs the duplicate rule. This needs a new migration.
- **Validation (zod, server-side, authoritative):** title trimmed, 1–200 chars; URL trimmed, 1–2048 chars, parseable, protocol `http:` or `https:` only. The client mirrors these rules for inline messages but the server is the source of truth.
- **API contract:** list a Work Item's References; add one (title, URL) returning the created Reference; delete one by id. No update endpoint (edit is remove and re-add). Distinguishable errors: validation failure (with field), duplicate URL, Work Item not found.
- **Duplicates:** compared on the trimmed URL string with no further normalization (no case folding, trailing-slash or fragment handling).
- **Activity:** adding or removing a Reference must not update the Work Item's last-activity timestamp. Existing routes that touch it for nested resources must not include References.
- **Archive:** References are left untouched by Archive and remain readable and listable on archived Work Items.
- **UI:** a section below the notes on the Work Item detail page: list of title links (`target="_blank"`, `rel="noopener noreferrer"`), a remove button per item, and an inline add row with title and URL fields. Server validation errors render inline and preserve form input. Empty state when none. No modal, no confirmation on remove, no reordering.
- **Access control:** same as other Work Item endpoints (loopback only, no extra authentication).

## Testing Decisions

- A good test exercises external behaviour only: the HTTP requests and responses of the API, and what the user sees and can do on the detail page. It does not assert on table internals or component structure.
- **Primary seam: the app's HTTP API**, driven through the existing in-process app test setup. Covers: add and list, order of addition, title and URL validation including non-http(s) schemes and length limits, trimming, duplicate rejection within a Work Item and acceptance across Work Items, delete, unknown Work Item, cascade when a Work Item is removed, survival and listing on an archived Work Item, and that add and remove do not change the Work Item's last-activity timestamp.
- **Secondary seam: the browser**, one new case in the existing Playwright smoke test: open a Work Item, add a Reference, see it as a link that opens in a new tab (check `target` and `rel`), reject a `javascript:` URL inline, remove it.
- Prior art: the existing to-do tests and routes (a nested per-Work-Item collection with add and delete), the in-process app tests, and the existing Playwright smoke spec.

## Out of Scope

- Editing a Reference in place (remove and re-add instead).
- Reordering, grouping, tagging or folders of References.
- Auto-populating References from the Ticket, Merge Requests or notes.
- Fetching page titles, favicons or link previews, or checking whether a URL is alive.
- Non-http(s) schemes (`file:`, `vscode:`, `slack:` and similar).
- Showing References or a count on board or list cards.
- URL normalization for duplicate detection.

## Further Notes

The glossary term **Reference** was agreed during the design session; the name was chosen specifically to avoid the existing **Link** tuple. No ADR is needed: the decisions are easy to reverse and not surprising.
