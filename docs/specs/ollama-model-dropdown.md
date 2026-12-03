## Problem Statement

In Settings, the Ollama model is a free-text box. The user has to know the exact name of a model installed on their Ollama (e.g. `qwen2.5-coder:7b`) and type it correctly. A typo or an uninstalled model only shows up later, when a Sprint ends and descriptions fail to generate. To use a model they don't have yet, the user has to leave the app and run `ollama pull` in a terminal.

## Solution

The text box becomes a dropdown of the models installed on the Ollama host typed in the form. If the saved model is no longer installed, it stays selected and is labelled "(not installed)", with an Install button. The dropdown also has an "Install another model…" entry, where the user types a model name and installs it from the app. A pull runs in the background with a visible percentage. When it finishes or fails, a popup appears on whatever page the user is on. After a successful install the model is selected in the form, and the user saves settings as usual.

## User Stories

1. As a user, I want the Ollama model setting to be a dropdown of installed models, so that I never have to remember or mistype a model name
2. As a user, I want the dropdown to list the models on the host currently typed in the form, so that I can point at a different Ollama and pick a model in a single save
3. As a user, I want the list to reload when I leave the Ollama host field, so that it reflects the host I just entered without saving first
4. As a user, I want my currently saved model to be preselected when I open Settings, so that I can see what is configured
5. As a user, I want a saved model that is no longer installed to stay selected and be labelled "(not installed)", so that the form never silently swaps my setting
6. As a user, I want an Install button next to a "(not installed)" saved model, so that I can fix it without leaving the app
7. As a user, I want an "Install another model…" entry in the dropdown, so that I can choose a model I have never installed
8. As a user, I want that entry to reveal a name field and an Install button, so that I can type something like `qwen2.5-coder:7b`
9. As a user, I want Install to start the download in the background, so that the app stays usable during a multi-GB pull
10. As a user, I want to see a progress percentage next to the dropdown while a pull runs, so that I know it is working and roughly how long is left
11. As a user, I want the Install buttons disabled while a pull is running, so that I don't start a second download by accident
12. As a user, I want the pull to keep running if I leave Settings, so that browsing the app doesn't cancel a long download
13. As a user, I want to see the progress again when I return to Settings mid-pull, so that I'm not left wondering whether it is still running
14. As a user, I want a popup saying "Model X is ready" on whichever page I'm on when a pull succeeds, so that I can do other work and still know when it's done
15. As a user, I want a popup with Ollama's message when a pull fails (e.g. a mistyped name or no network), so that I know what went wrong
16. As a user, I want the popup to dismiss itself after a few seconds and also be closable by hand, so that it doesn't get in the way
17. As a user using a screen reader, I want the popup announced, so that I don't miss the result
18. As a user, I want the model list to refresh and the new model to be preselected after a successful install, so that I can save right away
19. As a user, I want the newly installed model to stay unsaved until I press Save settings, so that installing never changes behaviour on its own
20. As a user, I want a failed install to leave my previous selection untouched, so that a bad attempt doesn't break my configuration
21. As a user, I want to be told when the app can't reach Ollama, with a Retry button, so that I can start Ollama and try again
22. As a user, I want the dropdown to show only my saved model when Ollama is unreachable, so that I can still save other settings
23. As a user, I want saving to work when Ollama is offline, so that Ollama being down never blocks me (ADR 0006)
24. As a user, I want the default model (`llama3.2`) to remain valid even if not installed, so that a fresh setup still passes validation
25. As a user, I want a popup when I return to a tab that was hidden while a pull finished, so that I don't miss a result that happened in the background
26. As a user, I want that popup to appear only once, so that reloading the page doesn't replay old results
27. As a user, I want a pull on a remote Ollama host to install the model on that host, so that the dropdown and the install target always agree
28. As a user, I want Ollama's own error text when listing models fails, so that I can diagnose connection problems
29. As a user, I want nothing about my projects or code to leave my machine when installing a model, so that ADR 0006's guarantee holds

## Implementation Decisions

- **Ollama client:** The existing local-model client gains two operations alongside `generate`. `listModels(host)` returns the installed model names from Ollama's tag listing. `pull(host, model, onProgress)` starts a streamed pull and reports progress as completed/total bytes, resolving when it finishes and rejecting with Ollama's message on failure. Both throw when the host is unreachable. Host normalisation (adding `http://`) is shared with `generate`. Pulls need no 120s timeout, because they legitimately take minutes.
- **Models endpoint:** `GET /api/ollama/models?host=<host>` returns `{ models: string[] }`, sorted. If `host` is omitted it uses the saved host. If Ollama is unreachable it returns an error response carrying a readable message, which the UI turns into the inline message and Retry.
- **Pull endpoint:** `POST /api/ollama/pull` takes `{ host, model }`, starts the pull in the background and returns immediately. If a pull is already running it answers with a conflict. An empty model name is rejected.
- **Status endpoint:** `GET /api/ollama/pull` returns the current pull (`{ model, host, completed, total }`, or none) and the last finished result (`{ id, model, ok, error? }`, or none).
- **Pull state:** Held in memory in the server only, one active pull at a time, plus the last finished result with a unique id. Nothing is persisted, consistent with ADR 0003's in-memory approach.
- **Completion event:** When a pull ends, the server publishes an `ollama-pull-finished` event on the existing event hub, with `{ id, model, ok, error? }` as data. The event envelope is already generic, so there is no schema change to the envelope. Progress is deliberately not pushed over the event stream. Today any non-hello event invalidates every cached query in the app, so progress ticks would trigger constant refetching. The single completion event is cheap, and its invalidation also refreshes the model list.
- **Settings page:**
  - The model field becomes a native select. Its options are the installed models, then the saved model labelled "(not installed)" if it is missing, then "Install another model…".
  - Picking the last entry reveals a name field and an Install button.
  - The list reloads when the host field loses focus.
  - Settings polls the status endpoint about once a second, only while a pull is active and the page is open, to show the percentage.
  - On a successful pull the list is refreshed and the new model is selected in the form without saving.
- **Toast host:** A small generic toast component is mounted once in the shared root layout. It stacks in a corner, is announced to assistive tech, auto-dismisses after about 6 seconds and has a close control. It is generic so later features can reuse it. No new dependency.
- **Toast triggering:** The root layout listens for `ollama-pull-finished` and shows a success toast ("Model X is ready") or a failure toast with Ollama's message. When the tab becomes visible again (the event stream is closed while hidden), the client fetches the status once. If the last finished result's id hasn't been toasted yet, it toasts then. Toasted ids are remembered in client memory only, so a reload doesn't replay.
- **Validation:** The saved `ollamaModel` setting stays a non-empty string, with the default unchanged. The server does not check that the model is installed.
- **Docs:** ADR 0006 gets one added consequence. Installing a model downloads weights from Ollama's registry and sends only the model name out, so no project or client code leaves the machine. No new ADR and no `GLOSSARY.md` change, because no new domain concept is introduced.

## Testing Decisions

- **What a good test looks like:** It exercises external behaviour only, meaning HTTP responses and published events, and ignores internal state shape or call order.
- **Primary seam: the app booted with an injected fake Ollama client.** This is the same pattern as `descriptions.test.ts` and `snapshots.test.ts`. The fake gains `listModels` and `pull`, with controllable modes (ok, unavailable, error, slow, to hold a pull open and check the single-pull rule).
- **Server behaviour to cover:**
  - Listing returns installed models, sorted.
  - Listing uses the `host` query parameter, and falls back to the saved host.
  - An unreachable Ollama gives a readable error.
  - Starting a pull returns immediately.
  - Status shows progress during a pull and the finished result afterwards.
  - A second pull while one is running is rejected with a conflict.
  - A failed pull records `ok: false` with Ollama's message and publishes the event.
  - A successful pull publishes `ollama-pull-finished` exactly once, with a stable id.
  - Saving settings with a model that isn't installed still succeeds.
- **Pure web helpers:** Unit tests for the option builder (installed, "(not installed)" saved model, "Install another model…" last, no duplicates) and for the rule that decides whether a finished result still needs a toast (new id yes, already toasted no). The repo doesn't appear to have web component tests, so no UI rendering tests are proposed.

## Out of Scope

- Cancelling a pull.
- Deleting or updating installed models.
- Listing models from, or pulling from, a cloud service or any registry other than the configured Ollama.
- Pushing progress through the event stream.
- Persisting pull state across server restarts.
- macOS system notifications.
- Checking for free disk space or showing download size before pulling.
- Choosing different models for different features. There is still one Ollama model setting. (The Daily Agenda page overrides the model for itself only, from its own dropdown; no second setting was added. See `docs/specs/daily-agenda.md`.)
- HTTP/2 or any transport change. The existing event stream covers the push.

## Further Notes

- HTTP/2 server push was considered and rejected. Browsers can't hand pushed responses to JavaScript, and Chrome has removed the feature. The existing event stream does the job over plain HTTP/1.1.
- ADR 0006 says nothing leaves the machine and Ollama being down never blocks anything. Pulling only brings model weights in and sends the model name out. The dropdown and the offline fallback keep the "never blocks" rule.
