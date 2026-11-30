# Spec B: Agent handling of Feedback

Depends on Spec A (in-app Feedback). Works on issues however they were filed, but is designed around Feedback issues.

## Problem Statement

Feedback filed as a GitHub issue still needs a human to triage it, reproduce bugs, build features and open Merge Requests. Today Sandcastle only implements issues already labelled `ready-for-agent`, commits to a local branch and closes the issue itself; it never judges ambiguity, never opens a Merge Request, and leaves no visible record of what changed.

## Solution

Sandcastle handles Feedback end to end. Bugs are reproduced and fixed without the user. Feature Requests are triaged: if too ambiguous the issue is left open with questions for the user; otherwise the agent implements it. Throughout, the agent documents its findings and plan on the issue, with before/after screenshots for UI-visible behaviour, and delivers every change as a Merge Request whose description explains what changed. A later gate lets clear, passing, approved changes merge automatically.

## User Stories

1. As the user, I want a Feature Request labelled `needs-triage` to be assessed by the agent, so that I don't have to read every request myself.
2. As the user, I want an ambiguous Feature Request to receive a comment with specific questions and the `needs-info` label, so that I know exactly what to clarify.
3. As the user, I want the issue to stay open and untouched by the agent until I answer, so that nothing is built on a guess.
4. As the user, I want to answer on the issue and relabel it myself to resubmit it, so that the loop stays under my control.
5. As the user, I want a clear Feature Request relabelled `ready-for-agent` by the triage step, so that it moves on to implementation without me.
6. As the user, I want a Bug (`ready-for-agent`) to be reproduced before any fix is attempted, so that the fix addresses a real defect.
7. As the user, I want a Bug that cannot be reproduced to get a comment describing what was tried and the `needs-info` label, so that the agent doesn't guess at a fix.
8. As the user, I want the agent to comment its diagnosis or implementation plan on the issue, so that I have one running record of its reasoning.
9. As the user, I want that comment to include "before" screenshots of the current state when the behaviour is visible in the UI, so that I can see the problem or starting point.
10. As the user, I want a follow-up comment with "after" screenshots once the fix or feature is done, so that I can see the result.
11. As the user, I want every agent change delivered as a Merge Request, so that nothing reaches `main` unseen.
12. As the user, I want the Merge Request to reference its issue with `Closes #n`, so that GitHub links and closes them together.
13. As the user, I want the agent to never close the issue itself, so that closure follows the merge.
14. As the user, I want the Merge Request description to start with a plain-language "What changed", so that I grasp it at a glance.
15. As the user, I want UI-affecting Merge Requests to include captioned screenshots naming the screen and state, so that I can verify visually.
16. As the user, I want before/after screenshot pairs where a "before" exists, so that the difference is obvious.
17. As the user, I want purely server-side changes to get the summary without screenshots, so that the description isn't padded.
18. As the user, I want brand-new screens to show only an "after" screenshot, so that no meaningless comparison is made.
19. As the user, I want screenshots stored on a dedicated `pr-screenshots` branch under a folder per Merge Request, so that images stay out of `main` and survive branch deletion.
20. As the user, I want the screenshot links to render in the private repository for me, so that they are actually visible when I review.
21. As the user, I want screenshots produced by running the app with fixture data and driving it with Playwright, so that they are reproducible and contain no real client data.
22. As the user, I want the agent to push its branch and open the Merge Request itself, so that I don't do it by hand.
23. As the user, I want a change the reviewer cannot fix, or that turns out ambiguous, to leave the Merge Request open labelled `ready-for-human` with an explanatory comment, so that I know it needs me.
24. As the user (later gate), I want a change merged automatically only when the reviewer explicitly approves and the pipeline passes, so that automatic merges are trustworthy.
25. As the user (later gate), I want changes that touch the Sandcastle machinery or the Feedback endpoint never to be auto-merged, so that Feedback cannot rewrite its own gate.
26. As the user, I want bug fixes and features treated the same by the gate, so that the rules are simple.

## Implementation Decisions

- **Label vocabulary** is the existing set in `docs/agents/triage-labels.md` plus `bug`. `needs-triage` → triage step; `ready-for-agent` → implementation; `needs-info` → waiting on the user; `ready-for-human` → needs the user.
- **New triage phase** in the Sandcastle loop before implementation, run on `needs-triage` issues. Its output is either `ready-for-agent` (clear) or a comment with questions plus `needs-info` (ambiguous). Respect the `needs-info` convention: only the user relabels to resubmit.
- **Bugs are reproduced first.** The implementer must establish a failing check (preferably an automated test) before fixing. Failure to reproduce → comment and `needs-info`; no speculative fix.
- **Issue documentation:** the agent posts a plan/diagnosis comment, and a completion comment, on the issue. UI-visible work includes before/after screenshots in these comments.
- **Merge Request delivery:** after the reviewer phase the branch is pushed and a Merge Request opened with `Closes #n`. The implementer prompt no longer closes the issue. The agent's GitHub token needs Contents and Pull requests write in addition to Issues.
- **Merge Request description:** "What changed" in plain language, then screenshots for UI changes, each captioned with screen and state, before/after where a before exists.
- **Screenshot hosting:** an orphan branch `pr-screenshots`, one folder per Merge Request number, embedded via `?raw=true` links (the repository is private, so these render for the signed-in user). Screenshot capture runs the app against fixture data and uses the existing Playwright setup; the sandbox image therefore needs Chromium installed.
- **UI detection:** the agent decides whether a change is UI-affecting (changes under the web client). Server-only changes skip screenshots.
- **Auto-merge gate (later phase of this spec):** merge only on explicit reviewer approval and passing pipeline (typecheck, test, lint, e2e). Never auto-merge changes to the Sandcastle machinery or the Feedback endpoint. Otherwise the Merge Request stays open with `ready-for-human` and a comment. A CI pipeline does not exist yet and must be added as part of this phase.
- **Triggering:** Sandcastle remains started by hand; the app does not spawn it.
- **Terminology:** the user-facing docs say Merge Request even though the forge object here is a GitHub Pull Request, per `GLOSSARY.md`.

## Testing Decisions

- A good test checks externally visible outcomes: which labels and comments end up on an issue, what a Merge Request contains, never prompt wording or internal call order.
- Agent prompts are not unit-testable; the testable seam is the orchestration around them. Keep the deterministic parts (label decisions from agent verdicts, branch/MR/screenshot-path conventions, `ready-for-human` fallback, auto-merge eligibility including the never-auto-merge path exclusion) in small pure functions with unit tests.
- Verify the whole pipeline with a manual end-to-end run on a throwaway issue before relying on it; screenshot capture gets a smoke check that the fixture-data app starts and a known screen renders.
- Prior art: the existing server unit tests and the Playwright smoke test with its stub server.

## Out of Scope

- Triggering Sandcastle from the app or from GitHub Actions.
- Changes to the in-app Feedback UI (Spec A).
- Auto-attached logs or telemetry to help reproduce bugs.
- Resubmitting `needs-info` issues automatically when the user comments.
- Auto-merge in the first iteration; it is the final phase and depends on adding CI.

## Further Notes

- Deliver in phases: (1) Merge Request delivery with description, (2) triage and `needs-info`, (3) screenshots and issue comments, (4) CI plus the auto-merge gate. Phase 1 is useful by itself.
- Risk to keep visible: Feedback text becomes agent input. The self-modification exclusion in the gate and loopback-only access in Spec A are the two controls that matter.
