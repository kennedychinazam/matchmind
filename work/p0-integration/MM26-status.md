# MM-26 status: what exists in code, and what remains

`docs/ISSUE-REGISTER.md:100` lists four MM-26 parts: Goals/BTTS next 3/7-day lookahead, pending signed-in AI verification, notifications delivery verification, and a consistent meaningful offline contract. This file states what the code shows. It makes no claim about production behaviour.

Line numbers are this worktree at HEAD `2b42b1a`. Where an artifact is not present in this worktree (`backend/`, `test/`), the path is marked as read from the primary checkout.

## 1. Goals/BTTS next 3/7-day lookahead — implemented

What exists:

- Horizon selector: `const TIP_HORIZONS = () => [[0, t('Today')], [3, t('Next 3 days')], [7, t('Next 7 days')]];` — `index.html:7274`. Selection state `tipState.days` at `index.html:7273`; the chip handler sets it and re-renders (`index.html:7294-7296`).
- The forward branch: `renderTipList` sends every non-zero window to `renderTipListForward(market, box)` at `index.html:11247`.
- The forward renderer: `renderTipListForward` at `index.html:11280-11305`.
  - Winner uses the robot board: `boardForwardRows(tipState.days)`, filtered through `BOARD_WINNER_TAB_MARKETS`, drawn by `renderTipListFrozen` (`index.html:11282-11287`).
  - Goals and BTTS do **not** use the board. Build 368 applies the same per-market bar as Today over every fixture in the window: `for(const x of tipRankedRows(market, tipState.days))` at `index.html:11291-11292`, with the comment at `index.html:11289-11290`.
  - They are information-only: plain selection and percentage, an `info` chip, no gold, no price, no star (`index.html:11295-11302`).
  - Empty state: `'Listed on the day they are issued.'` at `index.html:11293`. The Winner empty uses `BOARD_FORWARD_EMPTY` at `index.html:11285`; the board-unread state uses `BOARD_UNREAD_TEXT` at `index.html:11281`.
- Window plumbing: `collectUpcoming(maxDays)` at `index.html:10967`; `kickoffPassed` at `index.html:12269`; `boardForwardRows` calls `collectUpcoming(days)` and drops kicked-off fixtures (`index.html:22264-22274`).
- Board horizon: the payload schema fixes `ahead` to 7 — `"ahead":{"type":"number","min":7,"max":7...}` in `index.html:3201`; `BOARD_FORWARD_EMPTY` says "Picks appear up to 7 days ahead" (`index.html:22248`).
- `tipRankedRows` has a separate Goals/BTTS branch independent of the winner call (`index.html:11141-11153`).

What is not established:

- No browser test or production evidence is in this worktree that the Goals/BTTS forward lists render correctly for both 3 and 7 days, both sides where applicable, or that the counts match `collectUpcoming`. The code path exists; acceptance is unverified.
- The lookahead is not an issued record. For Goals/BTTS the numbers are the phone's own, explicitly labelled `info`; only Winner is the robot's board. That is a design choice visible at `index.html:11289-11302`, not a defect claim.

## 2. Notifications delivery verification — code exists, delivery unverified

What exists:

- Service-worker push display: `self.addEventListener('push', ...)` at `sw.js:70-88`. It parses the payload, builds title/body/icon/tag and calls `self.registration.showNotification(title, opts)`. `tag` collapses repeats; digest pushes are silent.
- Click routing: `self.addEventListener('notificationclick', ...)` at `sw.js:91-110`. It focuses an open app and posts `{mm:'open-fixture', fxid}`; otherwise opens the URL with `#match=<fxid>`.
- Resubscription: `pushsubscriptionchange` at `sw.js:113-115` only logs; the app re-subscribes on next open through `ensurePushFresh()` (`index.html:25314`), called on boot at `index.html:26323`.
- Sender lifecycle: the primary checkout has `backend/push-lifecycle/send-push-v9-lifecycle.patch` (adds `sender-guard.mjs`, bumps `FN_VERSION` 98 to 99, records the bound subscription) and `test/push-sender-lifecycle.test.mjs`.

What remains:

- **No delivery verification.** The tests exercise a synthetic sender. `test/push-sender-lifecycle.test.mjs:15-25` asserts refusal, dedupe, deletion and receipt behaviour against mocks. Mocked success proves isolation, not browser delivery. No artifact in the repo shows a notification received on a real device, from a real push service, with a real subscription.
- **No permission/subscription lifecycle evidence** on a device: grant, deny, revoke, expired endpoint, `pushsubscriptionchange`.
- **No evidence that a delivered push opens the right fixture** end to end (`sw.js:91-110` is code, not a result).

## 3. Offline contract — partially implemented, consistency unverified

What exists:

- The service worker caches an app shell: `const SHELL = ['./', './index.html', './manifest.webmanifest', './icon-192.png', './icon-512.png'];` at `sw.js:3`, installed at `sw.js:5-7`.
- Network-first fetch with a cache fallback: `sw.js:44-62`. The version probe is deliberately never cached (`sw.js:17-60`).
- The app labels offline-derived content rather than disguising it: the table panel explains a match restored from the offline cache has no season (`index.html:4767`), and the analysis panel says the offline cache deliberately does not keep some fields (`index.html:15915`).
- Data reads that cannot reach the cloud return an explicit `error: 'offline'` (`index.html:9031`, `index.html:9283`), not a silent empty success.

What remains:

- **No single offline contract.** Three surfaces answer differently: the shell is cached, some data reads fail with `offline`, and some content is restored from a local match cache with fields missing. There is no test that enumerates what is available offline, what is stale, and what is unavailable.
- **No offline acceptance evidence** in this worktree: no browser run, no cold-start-offline trace, no reconnect reconciliation test.
- The `pushsubscriptionchange` path does nothing immediately (`sw.js:113-115`); whether the next-open recovery is sufficient is unverified.

## 4. Signed-in AI verification — not verified

What exists (primary checkout, not this worktree):

- `backend/ai-generation/README.md:1-3` states: "This candidate is not deployed. ... No real provider calls are part of its tests."
- `README.md:37-41` describes a local test with a synthetic SDK/provider and a pinned Postgres 16.6 container, `--network none`.
- `README.md:43` says the before-proof receipts are "synthetic reproductions, not production exploitation evidence".
- `README.md:45-51` makes hosted rollout a separate gate and says "Production provider invocation and physical-phone acceptance require their own evidence."
- Client-side AI code exists in `index.html`; the hosted `ai-analyze` remains v17 with a required SHA-256 baseline (`README.md:7`).

What remains:

- **No signed-in verification.** No real test account, no hosted sign-in, no live provider call, no physical-phone acceptance evidence exists in the repo.
- A signed-in read/write acceptance test requires an isolated account and user authorization for any consequential action. That is not available here and was not attempted.

## Summary

| MM-26 part | Code exists | Verified |
|---|---|---|
| Goals/BTTS next 3/7-day lookahead | Yes (`index.html:7274`, `11247`, `11280-11305`, `22264-22274`) | No browser/production acceptance in repo |
| Notifications delivery | Yes (`sw.js:70-110`; primary `backend/push-lifecycle/`) | No real-device delivery evidence; tests are mocked |
| Offline contract | Partial (`sw.js:3`, `44-62`; `index.html:4767`, `9031`, `9283`, `15915`) | No offline acceptance or consistency test |
| Signed-in AI | Backend candidate exists (primary `backend/ai-generation/`) | Explicitly not deployed; no live verification |

No part of this table claims more than the cited code and documents state.
