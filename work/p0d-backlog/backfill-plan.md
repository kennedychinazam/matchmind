# Bounded, resumable backfill plan

Written against `competition-audit.md` (same directory). Every number the plan depends on is either a repo constant or the measured input from the task; anything I could not verify in the repo is marked **unverified** and the plan refuses to rely on it.

## What this plan is for, and what it refuses to do

The audit says 7 competitions are **limited** and 8 are **insufficient**. The tempting move is to backfill history until every gate flips to ready. That is the wrong move for most of them, because the gate is not short of *matches*, it is short of *rung evidence*:

- The 8 insufficient entries split into two groups that need opposite treatment:
  - **Cups with no goal-level sample at all** — Coppa Italia (137), DFB Pokal (81). The BTTS gate says `few`. These are knockout cups: the fixture supply is genuinely small, and no amount of backfill invents matches that were never played.
  - **Thin cross-competition competitions** — Super Cups and playoffs (531 n=3, 533 n=3, 37 n=6), Euro Championship (4, n=51), FIFA CWC (15, n=63), CHAN (19, n=73). More history exists (CWC has run since 2000, the Euros since 1960), so for these backfill *can* move `n`.
- The 7 limited entries are all Lean-capped XR competitions: 2, 848, 12, 20, 32, 5, 10. They are capped because the **Strong rung** is not allowed outside `XR_STRONG_OK` (`index.html`), not because the sample is thin — Champions League has n=722 and the Conference League n=1130. Backfill will not change their tier. Only a decision to widen `XR_STRONG_OK` could, and that is a modelling decision, not a data one.

  **Correction, 2026-12-05.** A Lean cap is no longer an exclusion on its own. Five of these seven (12, 20, 32, 5, 10) also lack a goal-level sample, which is an evidenced data deficit, and they are now queued for backfill. Only 2 and 848 — capped with no evidenced gap — stay out, and they stay out because they have nothing to fix, not because of the cap.

So the plan's purpose is narrow: **close the coverage gap on settled fixtures that the collectors never picked up, without re-ingesting anything already complete, without touching any settled prediction, and without exceeding the storage and batch bounds.** Its success metric is not "gates go green". It is "every settled fixture that the provider published inside the collection window is present exactly once in `public.fixtures`, with observed half-time and full-time scores".

## Scope

In scope (from `COMP_IDS`, `index.html:20347`): the 63 entries that are *priced* — i.e. everything except the 8 `NO_PREDICT_COMPS` (42, 43, 50, 51, 58, 59, 60, 931). The no-predict entries are displayed for standings only and are excluded so their rows cannot perturb anything a price depends on.

Priority order, highest value first:

| Priority | Competitions | Why first |
|---|---|---|
| P0 | 531, 533, 37 | n=3, 3, 6 respectively — one extra settled match is a measurable change, and a rung is unreadable today |
| P1 | 4 (n=51), 15 (n=63), 19 (n=73) | below the 120 floor; a full historical pull gets each over it |
| P2 | 137, 81 | BTTS gate `few`, no goal sample; cup supply is small so a complete pull is cheap and settles the question either way |
| P3 | 39–98, 141–186, 233–943 (the 48 ready domestics) | the gate is already met; backfill here is about coverage honesty, not tier. Do P3 last and only where the window shows an actual hole |
| Out | 2, 848 | Lean-capped with no evidenced gap; nothing for backfill to fix. (12, 20, 32, 5, 10 moved to In: capped, but a real goal-level gap is evidence.) |

## Collection windows

Taken from `release/xr/XR-BACKTEST.md:3` — the same windows the walk-forward backtest used, so a backfilled fixture lands exactly where the measurement expects it:

- **Club competitions**: from `2024-07-01`.
- **National-team competitions** (1, 4, 6, 19, 29, 32, 36, 37, 5, 10, 960): from `2022-01-01`.
- **Upper bound**: the local date of the run. A fixture whose kickoff is later than "now" is never written as a result.

Rows outside these windows are rejected outright, not clamped. A fixture dated `2024-06-30` in a club competition is a different season and does not belong to the sample the gates were fitted on.

## Dedupe key

The provider fixture id, one column, unique constraint. Not `(date, home, away)`: fixtures get postponed and replayed on a different date, and two clubs can meet twice in a week in a cup and a league. Not `(home, away, date)` normalised through the team-name map: the map is lossy for the second-tier competitions added in build 364 (946 of those names are new), and a lossy key silently drops real fixtures.

If the provider id is absent on an incoming row, the row is rejected — it is not matched by heuristic. Rejected rows are counted and reported, never guessed at.

## Bounds

| Bound | Value | Source |
|---|---|---|
| Max cards in one edition payload | 3000 | `release/capacity3/CAPACITY3-up.sql:1,5-6,8` (production, applied 2026-11-21 18:26 UTC) |
| Max payload size | 4 MiB | `release/capacity3/CAPACITY3-up.sql:1,7-8` |
| Max cards per history page | 250 | `index.html:3322-3324` (`matchmind_history_v1`, keyset pages, max 400 pages) |
| Max parallel collector runs | 1 | single cron; a second run while one is in flight duplicates work |
| Max page size | 50 provider fixtures | collector convention; keeps a single failed page cheap |
| Max rows per ingest transaction | 2000 | plan choice. The collector's own run budget is `TIME_BUDGET = 78 s` (`release/collector-budget/README.txt:5`), so an ingest batch must not approach it |
| DB storage budget | 452.56 MB | **measured input from the task, not found in the repo** — treat as an external fact and re-verify before the first real run |
| Pre-flight headroom | do not start a batch whose projected growth exceeds 80% of remaining budget | plan choice, so a doomed batch fails before writing |

The 3000-card and 4 MiB bounds are hard: a batch that would cross either is refused **whole**, so the store is left exactly as it was and the operator sees why.

## Resumability

Per-competition checkpoint row: `(comp, cursor, rows_committed, started_at, updated_at)`. The invariant is boring and testable:

1. Cursor starts at 0.
2. A page is fetched, filtered, and written in one transaction that also advances the cursor to `cursor + page.length`.
3. A run that crashes mid-page leaves the cursor where it was; the next run re-fetches that page and the dedupe key makes the re-fetch a no-op.
4. A run that starts with a cursor that does not match the stored one is refused (`cursor-mismatch`) rather than writing at a guessed offset.

`work/p0d-backlog/synthetic-plan-test.mjs` (identical to `test-plan-invariants.mjs`) executes exactly these rules against a fake store and asserts all of them (TAP 1..15, exit 0). It also asserts the honesty rules below, because those are the ones that would do real damage if they regressed.

## Stop rules

The backfill halts the whole run, not just the offending competition, when any of these happen. A silent skip is the failure mode this project has paid for most; every stop is loud.

1. `cursor-mismatch` — the checkpoint disagrees with the request.
2. Edition bound or storage headroom exceeded.
3. Two consecutive provider errors on the same competition (rate limit, auth, 5xx).
4. A page returns more than 50 rows (the paging contract broke).
5. A row the filters would admit has no provider fixture id.
6. Any attempt to write to a settled prediction, issuance, or settlement row.

## Honesty rules (non-negotiable)

These are asserted in the test file, and they exist because a backfill is the easiest place to accidentally manufacture a result after the fact.

- **No post-hoc results.** A row is written only if its status is settled *and* both scores are present. A live or scheduled fixture is never persisted as a result. This matters because MM-13's accuracy view counts settled vs void vs pending; a fake settled row corrupts that count immediately.
- **No imputed xG.** If an xG value is not observed, the row is rejected. The engine does not price from xG (`matches[]` carries no xG field), so there is nothing to gain and an accuracy table to lose.
- **Predictions are append-only.** A backfilled fixture does not get a retroactive prediction. If a prediction row already exists for that fixture id, the backfill may not overwrite it — it reports a conflict and stops that competition.
- **Half-time is required, not optional.** The mandatory engine inputs are `date, home, away, hg, ag, hth, hta, ft_h, ft_a, updated_at, provider, prediction`. A row without `hth`/`hta` is half a result and is rejected rather than written with nulls.

## Verification after each batch

1. `count(*)` per competition vs the provider's own count for the same window — must match exactly.
2. `count(distinct provider_id) = count(*)` — proves the dedupe constraint did what it claims.
3. Zero rows with `hth` or `hta` null in the written set.
4. Zero rows whose `date` falls outside the competition's window.
5. Distribution check on `status` — settled share should look like the provider's, not like 100% (100% settled is the signature of a fabrication bug).
6. Re-run the two gates on the widened sample and diff the result against the pre-backfill gate files. Expected: P0/P1 competitions move `n`; P3 does not move tier; the 7 Lean-capped entries do not move at all.

## Rollback

The batch id is stamped on every row it writes. Rollback is `delete from public.fixtures where backfill_batch = $1` for the batch being undone, then reset that competition's checkpoint to the value it had before the batch. Because predictions, issuances, and settlements were never touched, the rollback cannot leave a priced market orphaned.

## Order of operations

1. Re-verify the storage budget (the one number not in the repo).
2. Snapshot both gate files to a timestamped copy — this is the diff baseline for step 6.
3. Run P0 (531, 533, 37).
4. Gate, diff, then P1.
5. Gate, diff, then P2.
6. P3 only if the dry-run coverage query shows a real hole; never blanket.
7. A Lean cap never excludes a competition from backfill on its own. Queue membership is decided by the evidenced data deficit alone; the cap is a label on the row. Only a deliberate decision to widen `XR_STRONG_OK` changes a tier.
