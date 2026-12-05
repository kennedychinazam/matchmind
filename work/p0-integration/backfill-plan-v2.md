# Backfill plan v2: correction of `backfill-plan.md`

This corrects `work/p0d-backlog/backfill-plan.md` (not modified). It keeps that plan's scope, windows, dedupe key, bounds, stop rules, resumability and rollback. It changes exactly two admission rules, and the verification lines those two rules force. Everything else is retained by reference, not copied.

The v1 plan disqualified a fixture for missing xG and disqualified it again for missing half-time. Both were wrong: neither field is an engine input. A fixture without them is admitted and marked degraded.

## Correction 1 — missing xG does not disqualify

**v1 said:** "If an xG value is not observed, the row is rejected." (`backfill-plan.md:88`). That rejected on absence as well as on imputation, and it removed fixtures the engine prices without difficulty.

**v2 rule:**

1. xG is **not** an admission field. A settled fixture with no `xg_h`/`xg_a` is admitted with xG null.
2. An admitted fixture with xG null carries the tag `xg_missing`. The tag feeds the coverage report only; it never rejects and never blocks a price.
3. If an xG value is present, it must be observed. An imputed or unprovenanced value is not written: the fixture is admitted with xG null and tagged `xg_missing`. `xgSource === 'imputed'` is still a rejection of the *value*, not of the fixture.
4. No downstream step may impute, average or backfill an xG value to clear the tag.

Evidence that xG is not a live engine input:

- `index.html:2341-2351` — the live engine predicts from team strengths built on goals. `predict()` reads `strengths(upTo)`, then `marketsFor(lambdaH, lambdaA, goalLevelRates(this, upTo), ...)`.
- `index.html:1921-1926` — `goalLevelRates` derives a goal-level multiplier from the goal rate `r = eng.rates(upTo)`; `rates()` sums `hg`/`ag` only (`index.html:2304-2325`). No xG term.
- `index.html:2487-2497` — `goalsXgH` is `lambdaH * GS`, a projected goal rate under the goal-level multiplier, not an observed xG value.
- `index.html:12418` — the published `xg_home`/`xg_away` are written from `p.goalsXgH`/`p.lambdaH`, i.e. model projections.
- `index.html:14705-14712` records that gating on `xg_h is null` was a real bug and was removed: "`.is("xg_h", null)` asked 'is xG missing' and used the answer as 'does this fixture still need fetching'".
- `index.html:14943` — xG features (`xgDiffH`, `xgEdge`, `xgOverH`) appear only in the M14 feature matrix. `index.html:15043` defines M14 as a research correction layer, and `index.html:15593`/`15788` use xG only as reported coverage, not as a live price input.
- `index.html:20601` — the collector's `xg_h is null` condition is a coverage/backlog signal.

The two gate files carry no xG field: `grep -i "xg" release/goal-level/gates.json release/btts-tabs/gates.json` returns no match.

## Correction 2 — missing half-time does not disqualify by itself

**v1 said:** "Half-time is required, not optional... A row without `hth`/`hta` is half a result and is rejected rather than written with nulls." (`backfill-plan.md:90`). That was wrong on both counts: the display schema marks `ht_h`/`ht_a` nullable, and no priced engine market or gate needs the fixture's own half-time score.

**v2 rule:**

1. A settled fixture missing `hth`/`hta` (or carrying an impossible pair, `hth > hg` or `hta > ag`) is admitted with both null.
2. It carries the tag `ht_missing` and is counted in the `degraded` bucket.
3. It is excluded only from the half-time-dependent judgements: the HT/FT market's training sample and any HT/FT grade on that fixture. Winner, Double Chance, Draw No Bet, Over/Under, BTTS, handicap, team totals and correct score are untouched.
4. If a future priced market is found to read half-time for admission, this rule must be re-opened. None does today.

Evidence for the dependency claim — the only half-time readers, and what they gate:

- `index.html:4514-4516` — `HT_GOALS = { hgOf:m=>m.hth, agOf:m=>m.hta }`, `H2_GOALS`, and `HT_MIN_MATCHES = 30`.
- `index.html:4528-4534` — `halfEngine` filters its own training list to matches with `m.hth != null && m.hta != null && m.hg >= m.hth && m.ag >= m.hta`; below 30 such matches it returns null. This is a per-competition HT model sample, not an admission gate.
- `index.html:4564-4577` — `htftFor` builds the HT/FT grid from `halfEngine(L,'ht')` and `halfEngine(L,'h2')`.
- `index.html:5607-5622` — `gradePick` reaches the half-time branch only for `HTFT_MARKETS` (the nine `1/1` … `2/2` doubles). Without integer `hth`/`hta` it returns `null`, and `index.html:5625-5628` renders "not graded"; every goal and result market is graded above that branch without half-time.
- `index.html:5597-5616` — `RESULT_MARKETS`, `GOAL_MARKETS`, `1D`/`2D` and Draw No Bet do not read `hth`/`hta`.
- `index.html:13911-13922` — `halfSplitFor` skips any match missing `hth`/`hta`; it returns `null` below 10 usable matches. Its two features (`fhGD`, `shGD`) are optional feature values at `index.html:14898`, not admission gates.
- `index.html:2341-2351` — the live full-time engine uses goals only; `hgOf`/`agOf` are overridden only for the half engines (`index.html:1928-1931`).
- `index.html:3201,3234,3243` — the display schema's `allowed` list and `required` list include `ht_h`/`ht_a`, but both are `"nullable": true`, and validation at `:3243` accepts null: `if(r[k]!==null&&...)`.
- `release/goal-level/gates.json` and `release/btts-tabs/gates.json` contain no half-time field. `grep -i "hth\|half"` over both files returns no match.

Dependency verdict: no priced 90-minute market and no gate needs a fixture's own half-time. The half-time-dependent judgement is HT/FT only. HT/FT itself is constrained by `HT_MIN_MATCHES = 30` per competition and, per `index.html:5593`, the published ladder cannot issue an HT/FT pick.

## Policy caps are not data targets

The seven Lean-capped competitions (2, 848, 12, 20, 32, 5, 10) are capped by `XR_STRONG_OK` (`index.html:6864`) through the `1.01` return at `index.html:5326`. Their Strong tier cannot move by adding history.

  **Correction, 2026-12-05.** A cap is a label, never an exclusion. Queue membership is decided by the evidenced data deficit alone (`work/p0-integration/synthetic-plan-test.mjs`, checks 23-27). Where a capped competition also lacks a goal-gate row (12, 20, 32, 5, 10), that gap is evidence and it queues the competition. Only 2 and 848, capped with no evidenced gap, are absent — absent because there is nothing to fix, not because of the cap.

The eight `NO_PREDICT_COMPS` (42, 43, 50, 51, 58, 59, 60, 931) remain out of scope by policy.

The backfill targets are the thirteen evidenced deficits: the eight tier-insufficient ids 137, 81, 531, 15, 533, 4, 19, 37, plus the five Lean-capped ids with no goal-level sample, 12, 20, 32, 5, 10.

## Unchanged from v1 (by reference)

- Scope: the 63 priced entries in `COMP_IDS` (`index.html:20347`), priority P0/P1/P2/P3, `backfill-plan.md:16-28`.
- Windows: clubs from `2024-07-01`; national teams from `2022-01-01`; upper bound is the local run date; outside-window rows rejected, not clamped. Source `release/xr/XR-BACKTEST.md:3`; `backfill-plan.md:30-38`.
- Dedupe key: provider fixture id, one column, unique; a row without it is rejected and counted. `backfill-plan.md:40-44`.
- Bounds: 3000 cards / 4 MiB per edition payload (`release/capacity3/CAPACITY3-up.sql:1,5-8`), 250 cards per history page (`index.html:3324-3336`), one collector run, 50 provider fixtures per page, 2000 rows per ingest transaction, 452.56 MB storage (external, **unverified in-repo**), 80% headroom pre-flight. `backfill-plan.md:46-59`.
- Resumability: per-competition checkpoint `(comp, cursor, rows_committed, started_at, updated_at)`; page+write+cursor in one transaction; stale cursor refused. `backfill-plan.md:61-70`.
- Stop rules 1-6 verbatim. None of them mentions xG or half-time, so neither correction weakens a stop. `backfill-plan.md:72-81`.
- Rollback: `delete from public.fixtures where backfill_batch = $1`, then restore the prior checkpoint; predictions, issuances and settlements never touched. `backfill-plan.md:101-103`.
- Order of operations: re-verify budget, snapshot gate files, P0, gate/diff, P1, gate/diff, P2, P3 only on a measured hole. `backfill-plan.md:105-113`.

## Honesty rules after correction

- **No post-hoc results.** Unchanged: settled status and both full-time scores are required.
- **No imputed xG.** Kept, and now separate from absence: a missing value is admitted; an imputed value is not written.
- **Predictions are append-only.** Unchanged.
- **Half-time is optional.** Replaces the v1 mandatory-input rule. Missing half-time is tagged, not rejected.
- **Observed data is not replaced with a guess.** A present-but-unverified xG is dropped to null rather than trusted.

## Degraded bucket and coverage report

Every admitted fixture is classified once:

| Class | Condition | Action |
|---|---|---|
| complete | xG observed or absent-with-tag accounted, HT present | admitted |
| `xg_missing` | no observed xG | admitted; coverage report only |
| `ht_missing` | no valid half-time pair | admitted; excluded from HT/FT training and HT/FT grading only |
| `degraded` | carries `xg_missing` and/or `ht_missing` | admitted; counted once in the degraded bucket |

The per-competition coverage report prints: window rows seen, rows admitted, rows rejected with reason, `xg_missing` count and rate, `ht_missing` count and rate, and `degraded` count and rate. Neither tag can appear in a rejection reason. The four production measurements are specified in `coverage-measurement.md`.

## Verification after each batch (forced changes only)

v1 steps 1, 2, 4, 5, 6 stand (`backfill-plan.md:94-99`). Step 3 changes:

- v1 step 3: "Zero rows with `hth` or `hta` null in the written set."
- v2 step 3: **Report** the `ht_missing` and `xg_missing` counts. Zero is not expected and is not a pass condition. Assert instead that every tagged row is admitted, that no rejected row carries either tag as its reason, and that the degraded total equals `xg_missing ∪ ht_missing`.
- v2 addition: for a competition with fewer than 30 HT-scored matches, assert that the HT/FT model returns null and no HT/FT leg is issued; a fixture-level `ht_missing` must not remove any other market.

## Success metric after correction

v1's metric required "observed half-time and full-time scores" (`backfill-plan.md:14`). v2's metric: every settled fixture the provider published inside the window is present exactly once in `public.fixtures`, with observed full-time scores; half-time and xG are reported, not required. Priced coverage is complete when the untagged rows meet the gate floors, and the tagged remainder is visible in the degraded bucket.

User-facing rule where this touches the app: bad data is never shown as good. A missing field is reported, not filled. No new user-facing sentence is introduced by this plan.
