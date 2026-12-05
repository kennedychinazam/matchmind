# Priority 2(b) — historical slip-reference protection and simultaneous issuance

Date: 2026-12-05. Harness `work/p0-integration/pg-reconcile-integration.mjs`, one `docker run --rm`
`postgres:16.6` container, no volume, no hosted anything. Committed as `03243b9`.

## Result

`node work/p0-integration/pg-reconcile-integration.mjs` → `1..43`, **pass 43, fail 0**, exit 0,
70 888 ms. `EXPECTED_CHECKS` 37 → 43. All 37 accepted check names preserved byte-for-byte (set-diff
against the previous canonical log: zero names lost, six added); the concurrency checks are renumbered
32/33 → 36/37 because the new checks were inserted before them. Meanings unchanged.

| New check | What it proves |
|---|---|
| 32 | a slip-leg reference **alone** prevents quarantine of an issued mismatch |
| 33 | that slip-leg-only issued mismatch is blocked by `reconcile_or_fail` |
| 34 | a slip older than the seven-day window is invisible to the integration: the issued row **is quarantined** |
| 35 | the same row is protected when the inventory is the whole slip table, so the window is the cause |
| 38 | a publication overlapping a concurrent issuance stays consistent |
| 39 | an issuance committed during `materialise` is carried by the next edition |

The three seeded slip legs in the accepted checks (fxids 2000150/151/152) sit on rows that are already
OK, so the `refs_total > 0` branch of `release/fixture-delivery/RECONCILE-up.sql:339-357` had never
been exercised for its slip term. Checks 32/33 close that with fxids 2000721/2000722/2000723, which
carry no prediction, no retired row and no lean.

## A real defect, asserted as a defect — needs a Director decision

`materialize()` projects slips only from `day::date between day_utc-6 and day_utc`
(`backend/fixture-delivery/PROPOSAL-up.sql:422`), so **its issued inventory cannot see a slip older
than seven days**. A board row whose only issued reference is such a slip classifies as
`STALE-UNISSUED-QUARANTINE` with `refs total=0`, is dropped from `nextBoard`, and does not block — even
though an issued slip names that fixture. Check 35 is the control: handed the whole `daily_slips`
table, the identical row is `ISSUED-NEEDS-REVIEW`, kept and blocked.

This contradicts the header claim at `release/fixture-delivery/RECONCILE-up.sql:32-36` ("slip legs are
looked up per board fxid, so a reference issued in an earlier build is found"). That holds for
`predictions_retired` and `lean_picks`, which are whole-table lookups, but **not** for slip legs, which
arrive through the window-filtered `slips` value.

The file was **not** edited. Widening the slip inventory changes what `materialize()` publishes, so it
needs separate authorization; the correction is one clause at `PROPOSAL-up.sql:422`, and check 35
already demonstrates the corrected behaviour.

## Simultaneous issuance and materialisation — observed, not assumed

Checks 32/33 of the accepted set drove `concurrentFixtureChange()`, a concurrent fixture **identity**
change. The new checks 38/39 commit a new issued row while `materialize()` runs:

- the overlapping edition **did not** carry the new issuance — the publication took a pre-commit snapshot;
- the run stayed consistent: one new edition, `payload_valid()` true;
- the next publication after the commit carried both the new prediction card and the new slip leg;
- no invariant was violated.

The check name is computed at runtime from the observed membership, so the TAP line records whichever
snapshot won rather than presupposing it.

## Harness defects found and reported, not hidden

- `mm_test.issued()` reads **all** of `public.daily_slips` with no day filter, so it is not the
  inventory `materialize()` actually builds. That divergence is exactly what the window defect hides,
  and it is why the accepted 37 never tested the windowed path.
- Check 29 asserts the bounded-fxid predicate but says nothing about the slip window, so the blind spot
  was invisible to the accepted set.
- Two of the agent's own drafting errors were caught before the first run: fxid 2000000 already carries
  a prediction, so "slip alone" would have been false; and an unverified `materialize()` raise was
  asserted. Both replaced.

## Environment warning

The Docker engine was down when this run started, with **C: at 100% and 0 MB free**; one Docker Desktop
restart recovered it. C: had ~1.8 GB free afterwards and is now reported at **166 MB free**. A
`postgres:16.6` container plus Docker's VHDX can exhaust the volume again and take a harness down
mid-run. Nothing was deleted to make room — historical candidates, screenshots and evidence are
preserved — so this needs the owner's decision.