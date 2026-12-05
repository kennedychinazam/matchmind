# Priority 2(a) — the global Analysis failure override, corrected

Date: 2026-12-05. Branch `mm11/p0-build369`. No hosted change, no push.

## The defect

`publicDataChip()` in `index.html` carried an unconditional block **before** it resolved the active
resource. Whenever the Analysis read was accepted, its edition was past `expires_at` and its state was
`failed`, it wrote `● Unavailable` into `#dataChip` and returned, on **every** tab.

Three consequences, all observed in the code before the change:

| # | Consequence | Anchor (pre-change) |
|---|---|---|
| 1 | A healthy cloud Scores edition read `Unavailable` on the Scores tab | block at `index.html:3281-3286`, ahead of `publicActiveResource()` at `:3287` |
| 2 | A loaded engine / shared record read `Unavailable` on the More tab | same block; `records` state never consulted |
| 3 | Loaded Tips slips read `Unavailable`, and the analysis `s.state` drove the label even though Tips is served by the issued-cards read | `:3291` set only `accepted`; `:3297-3298` tested `s.state` |
| 4 | The wrong label was **sticky**: `refreshDataChip()` and the five-minute interval both return early while `publicDataChip()` holds the chip, so no later correct repaint could land | `:4213-4216`, `:4196` |

## The repair

Scoped to `publicDataChip()` and the one other cross-resource writer:

- the unconditional block is **removed**; the expired-and-failed verdict is now derived per resource
  from the state of the resource that is actually on screen;
- Tips is answered by the issued-cards read (`_sharedSlips.loaded` / `.error`), which carries no
  edition window of its own, so it no longer inherits the Analysis edition's `asOf`/`until`;
- a cold-load retry owed on Analysis no longer holds a Tips or Scores screen in `Loading`;
- the verdict written from inside the Analysis failure catch (`'Edition not accepted'` /
  `'No edition published'`) now runs only while `publicActiveResource()==='analysis'`;
- a window that has closed and cannot be reopened reads `Unavailable` — the unasserted
  `'Edition expired'` label is gone from this function, so an expired edition can never be shown as
  current on any tab.

`_dataSourceExplicit` precedence, the read fencing, the deadlines, `publicReadRetry` and
`publicReadRecover` are unchanged.

## Verification

| Suite | Result |
|---|---|
| `mm369-public-repairs` + `public-read-recovery` | 22/22, exit 0 |
| `display-edition-rolling-window` + `launch-readiness` | 24/24 after the expiry rule; 23/24 with the first attempt (see below) |
| `tips-empty-issued-market`, `tips-issue-continuity`, `launch-readiness`, `mm369-public-repairs`, `public-read-recovery` | 67/67, exit 0 |
| `fixture-delivery-consumers`, `published-detail-restoration`, `mobile-viewport-scaling`, `chips-odds-366` | 80/80, exit 0 |

`MM_TEST_CHROMIUM = C:/Program Files/Google/Chrome/Application/chrome.exe`; offline suites only, no
hosted endpoint.

## One failure, diagnosed rather than worked around

The first attempt left `display-edition-rolling-window`'s
"admitted right up to `expires_at` and refused one millisecond later" failing: the chip read
`● Edition expired` where the assertion requires `/Unavailable/`. That page is on the **Scores** view,
so scoping alone exposed a second, older behaviour: an expired edition whose own read did not record a
`failed` state fell through to the unasserted `Edition expired` label. The repair makes a closed window
read `Unavailable` on the resource on screen, which is what the established assertion asks for and what
the MM09 invariant requires. No assertion was edited and no test was skipped.