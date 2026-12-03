---
status: accepted
---

# While Sprint Review is on, ending a Sprint is the only way to Archive

With Sprint Review switched on, ending a Sprint archives every Done Work Item in one combined, confirmed step, and manual Archive is not offered. We rejected keeping manual Archive alongside it: an item archived by hand mid-Sprint would drop off the Dashboard before the demo, and the Snapshot of what was accomplished would depend on when the user happened to archive.

## Consequences

- Ending a Sprint shows one confirmation listing every Done item with its Archive plan problems (dirty files, unpushed commits, protected branches). A blocked item can be skipped; it stays Done and is archived at the next End.
- Every Done Work Item is archived, including ones that were never part of the Sprint, so none is left without a way to be retired.
- The order on End is: freeze membership and sections, read Merge Request states, generate descriptions, then archive. Archiving does not count as a change that pulls an item into the Sprint.
- Sprint Review cannot be switched off while a Sprint is active, so manual Archive never returns mid-Sprint.
