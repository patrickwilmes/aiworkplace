# Spec A: In-app Feedback

## Problem Statement

While using the app I notice bugs and think of features, but capturing them means leaving the app, opening GitHub and writing an issue by hand. The friction means feedback gets lost, and issues written in a hurry are poorly structured and never reach the agent that could act on them.

## Solution

A speech bubble sits in the lower-right corner of the app. Clicking it opens a dialog with a title, a Markdown description and a Bug checkbox. Submitting files a GitHub issue on this app's own repository. A Bug is filed ready for an agent to pick up; a Feature Request is filed for triage. The bubble only appears once a feedback token has been configured in Settings.

## User Stories

1. As the user, I want a speech bubble always visible in the lower-right corner, so that I can give Feedback from any screen without losing my place.
2. As the user, I want the bubble hidden until a feedback token is stored, so that I never open a form that cannot work.
3. As the user, I want the bubble to appear as soon as I save a token in Settings, so that I don't need to reload.
4. As the user, I want clicking the bubble to open a dialog with a title and a description, so that I can write Feedback quickly.
5. As the user, I want a Bug checkbox that is unchecked by default, so that plain Feedback is a Feature Request unless I say otherwise.
6. As the user, I want the dialog to state "Filing as: Bug" or "Filing as: Feature Request", so that the Feedback Type is never a surprise.
7. As the user, I want the description to accept Markdown, so that I can structure the issue with headings, lists and code.
8. As the user, I want a Write/Preview toggle on the description, so that I can check the formatting before sending.
9. As the user, I want a reminder in the dialog not to paste client data, so that I don't leak confidential information into GitHub.
10. As the user, I want the title required with a maximum of 120 characters, so that issue titles stay scannable.
11. As the user, I want the description required with a maximum of 5,000 characters, so that issues stay reasonable in size.
12. As the user, I want leading and trailing whitespace trimmed, so that blank-looking Feedback isn't accepted.
13. As the user, I want inline validation messages, so that I know what to fix before submitting.
14. As the user, I want a Bug to be filed with the `bug` and `ready-for-agent` labels, so that an agent can reproduce and fix it without my involvement.
15. As the user, I want a Feature Request to be filed with only the `needs-triage` label, so that an agent can judge whether it is clear enough before building it.
16. As the user, I want the issue body to be my description plus a footer marking it as filed from in-app Feedback, so that an agent can tell it apart from a hand-written issue.
17. As the user, I want my title used unchanged as the issue title, so that the issue reads as I wrote it.
18. As the user, I want the Feedback always filed to this app's own repository, so that I never choose or mistype a repo.
19. As the user, I want submit disabled while the request is in flight, so that a double click never files two issues.
20. As the user, I want a toast with a link to the new issue after success, so that I can open it if I want to.
21. As the user, I want the dialog to close after success, so that I can carry on working.
22. As the user, I want the dialog to stay open with my text intact when submitting fails, so that I never lose what I wrote.
23. As the user, I want a clear error message on failure (rejected token, offline, GitHub error), so that I know what to do next.
24. As the user, I want a rejected token reported as "GitHub rejected the token, check it in Settings", so that the fix is obvious.
25. As the user, I want Esc on a dialog with unsaved text to ask for confirmation, so that a stray key press does not discard a half-written report.
26. As the user, I want the bubble to have an accessible label ("Send feedback") and the dialog to be keyboard-operable, so that it works without a mouse.
27. As the user, I want the bubble positioned above the Needs Attention strip and toasts, so that it never covers them.
28. As the user, I want to enter the feedback token in Settings the same way as the Jira token, so that credentials are handled consistently.
29. As the user, I want the token to be least-privilege (Issues read/write on this one repo), so that a leak has a small blast radius.
30. As the user, I want the Feedback endpoint to accept only local requests, so that nothing else on the network can file issues as me.

## Implementation Decisions

- **Feedback** and **Feedback Type** are defined in `GLOSSARY.md`; use them in code, UI copy and tests. Do not call Feedback a Ticket or Work Item.
- **ADR 0002** records the exception to ADR 0001: filing Feedback calls the GitHub REST API directly with a dedicated fine-grained token. This is write-only; no GitHub state is read back or cached. All other forge access stays on `gh` and `glab`.
- **Token storage:** stored in Settings through the same mechanism as the Jira token. Separate from the `GH_TOKEN` used by Sandcastle. Saved without a test call.
- **Availability:** the server exposes whether a feedback token is configured (never the token itself). The web app uses this to show or hide the bubble.
- **Submit contract:** the server accepts title, description and a boolean `bug`; validates with zod (title 1–120 chars, description 1–5,000 chars, both trimmed); creates the issue; returns the issue URL and number. Errors map to distinguishable outcomes: validation, token missing, token rejected (401/403), network/GitHub failure.
- **Target repository:** derived from the app's own checkout's `origin` remote, not user-configurable.
- **Labels:** Bug → `bug`, `ready-for-agent`. Feature Request → `needs-triage`. The app does not create labels; GitHub creates unknown labels on first use for a token with write access.
- **Body format:** the description verbatim (Markdown passes through unchanged) followed by a footer line identifying in-app Feedback. No other metadata, no title prefix.
- **GitHub client:** a small module taking an injectable `fetch`, so the HTTP call is replaceable in tests.
- **Dialog:** Write/Preview toggle rendered with the Markdown renderer already in the app; no editor library or toolbar. Submit is disabled in flight. On failure the form state is preserved. Esc on dirty content confirms before discarding.
- **Access control:** the endpoint is available only on loopback, like the rest of the app. No extra authentication.
- **No background log or auto-attached context** in this spec (deliberately deferred because of the risk of capturing client data).

## Testing Decisions

- A good test exercises external behaviour only: the HTTP request the server sends to GitHub and the responses it gives the UI, and what the user sees in the dialog. It never asserts on internal helpers or component structure.
- **Primary seam: the app's HTTP API**, driven through the existing in-process app test setup with a fake `fetch` standing in for GitHub. Covers: label sets for Bug and Feature Request, body footer, title/description validation, token missing, 401/403 mapping, GitHub failure mapping, availability flag never leaking the token.
- **Secondary seam: the browser**, one new case in the existing Playwright smoke test that opens the dialog, submits against a stubbed endpoint and sees the success toast. No real issue is ever filed in tests. This case also checks the bubble is absent without a token.
- Prior art: the existing server tests for Jira and the existing in-process app tests; the existing Playwright smoke spec and its stub server.

## Out of Scope

- Any agent behaviour (see Spec B).
- Auto-attached logs, console or request history, screenshots or file attachments.
- Choosing a repository, editing or listing previously filed Feedback in the app.
- Creating or managing GitHub labels.
- Scanning the description for sensitive data (only a reminder is shown).
- Authentication beyond loopback-only access.

## Further Notes

Spec A works on its own: until Spec B exists, the user files issues and runs Sandcastle by hand.
