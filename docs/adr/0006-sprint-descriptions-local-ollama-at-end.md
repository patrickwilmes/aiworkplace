---
status: accepted
---

# Sprint descriptions come from a local Ollama, generated when the Sprint ends

Each Work Item in a Snapshot gets a short description of what was done, written by a local model reached through Ollama. It reads the code changes (commits on the linked branches during the Sprint window, or the whole branch against its base for an Explicit Member) and the spec when there is one. Nothing leaves the machine, and there is no cloud fallback. Descriptions are generated during End, before Archive removes the Worktrees, and are then frozen in the Snapshot. We rejected a cloud model because client code must not leave the machine, and we rejected lazy generation on click because the Worktrees are gone after End and the diffs would have to be rebuilt from branches or the archive.

## Consequences

- Ollama being unavailable never blocks End. Affected items are marked "not generated yet" and can be generated later with a button.
- A new Settings section holds the Ollama host (default `localhost:11434`) and model name.
- Large diffs are trimmed (generated and lock files dropped, biggest files cut) and the description says when it was truncated.
- Installing a model from Settings downloads weights from Ollama's registry. Only the model name leaves the machine; no project or client code does.
- A Snapshot's Merge Request list and states are frozen at End as well, so a later merge never rewrites history.
- The Daily Agenda reuses the same local-only Ollama rule and the same host setting. It is generated on demand rather than at End, and nothing leaves the machine.
