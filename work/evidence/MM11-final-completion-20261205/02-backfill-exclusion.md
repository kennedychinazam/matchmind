# Priority 2(c) — automatic backfill exclusion based solely on a Lean cap, removed

Date: 2026-12-05. Branch `mm11/p0-build369`. No hosted change, no push.

## What was there

`work/p0-integration/synthetic-plan-test.mjs:208` decided queue membership as

```js
const isDataDefect = (c) => GATE_SHORTFALL.has(c) && !isPolicyCapped(c);
```

so a competition with a real, evidenced data deficit was removed from the backfill queue purely
because it carried a Lean XR cap. Four assertions locked that in (checks 23-26 of the old 27).

There is **no** Lean-cap exclusion in any SQL: the only `CREATE INDEX`-adjacent backfill artefact is
`release/collector-budget/COLLECTOR-INDEX-up.sql` (predicate `provider='af' and inj_h is null`, no tier
term), and the client history backfill (`index.html:21690+`) is built from cache and window conditions
only. The exclusion was a planning rule, asserted as policy.

## What changed

The cap term is gone. Queue membership is decided by the evidenced deficit alone; the cap is a label
on the row. The five Lean-capped competitions that also lack a goal-level sample — **12, 20, 32, 5, 10**
(`work/p0-integration/competition-readiness.md` rows 105, 106, 112, 116, 117: no goal-level sample,
n=0; 32 also has BTTS gate `few`) — are now evidenced deficits and are queued. Only **2** and **848**,
capped with no evidenced gap, are absent, and they are absent because there is nothing to fix.

The backfill queue is therefore **13** ids: the eight tier-insufficient ids 137, 81, 531, 15, 533, 4,
19, 37 plus 12, 20, 32, 5, 10.

Unchanged and explicitly not touched: `XR_STRONG_OK` itself (a model-calibration gate, not widened to
make the exclusion disappear) and the eight `NO_PREDICT_COMPS` (42, 43, 50, 51, 58, 59, 60, 931), still
excluded by product policy.

## Assertions, replaced not relaxed

| Check | Assertion |
|---|---|
| 23 | a Lean cap with no evidenced gap (2, 848) is still not a backfill target |
| 24 | a Lean-capped competition with an evidenced gap (12, 20, 32, 5, 10) is queued |
| 25 | the backfill queue is the 13 evidenced deficits, decided without reference to any cap |
| 26 | the cap is a label on a queued row, not a reason to remove it (32, n=0 goal sample) |
| 27 | `NO_PREDICT_COMPS` remain excluded by product policy, unchanged |

The old check "a Lean cap with an adequate sample (32, n=212) is still not a data defect" asserted the
opposite invariant and is replaced by check 26, which asserts the same row is **queued** because its
goal-level sample is n=0.

Result: `node work/p0-integration/synthetic-plan-test.mjs` → `1..28`, **pass 28, fail 0**, exit 0
(the old file was 27 checks; four assertions became five).

## Documents corrected in the same change

| File | Was | Now |
|---|---|---|
| `work/p0d-backlog/backfill-plan.md:12,28,113` | all seven capped ids excluded on purpose; stop rule 7 "leave the 7 alone" | cap is a label; 12, 20, 32, 5, 10 queued; only 2 and 848 out, for lack of a gap |
| `work/p0-integration/backfill-plan-v2.md:55-61` | "never queued, never counted … never listed" | cap never excludes; queue is the thirteen evidenced deficits; stale line citations corrected to `index.html:6864` / `:5326` |
| `work/p0-integration/competition-readiness.md` class table + closing paragraph | "policy cap that is a backfill target: 0 — none" | "policy cap that is also a backfill target: 5 — 12, 20, 32, 5, 10" |