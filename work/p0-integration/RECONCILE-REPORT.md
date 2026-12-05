# Fixture-delivery reconciliation: integration report

## Deliverables

| File | SHA-256 | Lines |
| --- | --- | --- |
| `release/fixture-delivery/RECONCILE-up.sql` | `e4707ceda95eb43333e51fee1105e371baf427708b06ef0884326944f35b9320` | 400 |
| `release/fixture-delivery/RECONCILE-down.sql` | `e4e141379957817cca4958a0a8e4bc2066de38cda7580cb6e4c1469046f16721` | 55 |
| `work/p0-integration/pg-reconcile-integration.mjs` | `ce824186c92135918f5c2ab5e7cac946f61bb353aa0c178bd499cff4cc8f32dc` | 574 |

## Owning contract

The reconciliation candidate (`work/p0-evidence/reconcile-contract.sql`) was integrated into
**`mm_fixture_delivery.materialize()`**, defined in `backend/fixture-delivery/PROPOSAL-up.sql` and
patched since by the lean-tiers and odds-display releases. That function is the one that materialises
and publishes the fixture-delivery edition: it reads the card projection, the prediction inventory,
the shared records and the slips, assembles the payload, validates it with
`mm_fixture_delivery.payload_valid(jsonb)` and inserts the new edition. It is therefore the only
place where a board can be pruned before it reaches the published payload.

## What RECONCILE-up.sql does

1. `create function mm_fixture_delivery.reconcile_board(board jsonb, cards jsonb, issued jsonb)`
   — pure classifier over the board rows against the card projection and the issued inventory
   (`predictions`, `predictions_retired`, `lean_picks`, `daily_slips` legs). Returns
   `nextBoard` (the pruned board), the OK/quarantine/review counts and per-row diagnostics.
2. `create function mm_fixture_delivery.reconcile_or_fail(board jsonb, cards jsonb, issued jsonb)`
   — raises on any ISSUED-NEEDS-REVIEW row (a board row that names a fixture already issued with a
   conflicting identity), otherwise returns the reconciled board. Absent issued inventory is an
   error, never an implicit "nothing issued".
3. Both are `stable security invoker set search_path=pg_catalog`, `revoke all ... from public`, and
   `grant execute ... to mm_display_materializer` only.
4. `grant select(fxid) on public.predictions_retired to mm_display_materializer` plus policy
   `mm_reconcile_retired_read` (select, to that role, `using (true)`) — the minimum read the gate
   needs, since the materializer already reads predictions, lean_picks and daily_slips but not the
   retired table.
5. One exact-once text replacement of the verbatim prior projection line
   `select jsonb_build_object('key',key,'payload',payload,'build',build,'computed_at',computed_at)
   into rec_engine from public.shared_records where key='engine';` — the same `pg_get_functiondef` /
   count-the-anchor / `replace` pattern used by `LEAN-TIERS-up.sql`. The check fails loudly unless
   the anchor occurs exactly once, and re-reads the definition afterwards to confirm the gate landed.
   A nested PL/pgSQL block builds `issued`, calls `reconcile_or_fail`, and rebinds `b`.
   Because the insertion sits before `rec_engine`/`rec_clv` are read and before the payload is
   assembled, the pruned board is what `payload_valid` sees and what the edition stores.

`RECONCILE-down.sql` reverses the replacement (exact-once, of the inserted block plus its anchor,
failing if the block is absent), drops the two functions, drops the policy and revokes the column
grant.

## Harness

`work/p0-integration/pg-reconcile-integration.mjs` is a self-contained TAP harness against
`postgres:16.6` only (no hosted DB, no production, no git). It bootstraps a synthetic database —
`fixtures`, `predictions`, `predictions_retired`, `lean_picks`, `daily_slips`, `shared_records`,
`editions`, role `mm_display_materializer`, and the real
`payload_valid` body extracted from `PROPOSAL-up.sql` with its CAPACITY bounds substituted — then
runs: bootstrap → `RECONCILE-up.sql` → assertions → `RECONCILE-down.sql` → down-assertions. Dates are
derived from `current_date`, so the run is clock-independent.

Incident board: 1152 cards, a 723-row board = 721 in-window rows plus 2 stale rows carrying an fxid
whose issued identity (league/teams/date) no longer matches.

### Result

```
TAP version 13
ok 1  - RECONCILE-up.sql integrated the gate into materialize()
ok 2  - reconcile functions are executable by the materializer, not PUBLIC
ok 3  - materialize() publishes the incident board without raising
ok 4  - materialize wrote exactly one edition
ok 5  - edition board holds 721 rows and n=721
ok 6  - the two stale fxids are absent from the edition board
ok 7  - the published edition passes payload_valid()
ok 8  - issued tables and the stored board are unchanged
ok 9  - classifier summary is 721 OK / 2 quarantine / 0 issued-review
ok 10 - diagnostics name both stale fxids with zero issued references
ok 11 - reconciling the pruned board again quarantines nothing
ok 12 - issued identity mismatch is ISSUED-NEEDS-REVIEW: kept and blocked
ok 13 - issued conflict diagnostic names refs and the review action
ok 14 - the kept issued presentation still fails payload_valid()
ok 15 - materialize() rejects the issued conflict and writes no edition
ok 16 - conflict run left the issued tables unchanged
ok 17 - absent issued inventory fails closed (raises)
ok 18 - materialize() fails closed when the retired inventory is unreadable
ok 19 - RECONCILE-down.sql drops the reconciliation functions
ok 20 - down restores the exact prior materialize() definition
ok 21 - down removes the narrow predictions_retired read
ok 22 - the restored prior materialize() still parses and publishes the pruned board
1..22
# pass 22
# fail 0
# duration_ms 36853
```

Exit code 0.

## Coverage map

- (a) 723-row incident board → 721 published / 2 quarantined / 0 issued-review: checks 3–11.
- (b) Issued identity mismatch is kept on the board, blocked from publication, and the kept
  presentation still fails `payload_valid`: checks 12–16.
- (c) Absent issued inventory raises, and `materialize()` fails closed when the retired inventory is
  unreadable (provider role denied the read): checks 17–18.
- (d) Down restores the prior `materialize()` `prosrc` byte-for-byte, drops the functions, removes
  the grant and policy, and the restored function still parses and publishes the pruned board:
  checks 19–22.

## Concurrency

The existing `materialize()` takes no lock — no advisory lock, no row lock on `shared_records` or on
the inventory tables — so this integration adds nothing to serialise against. Everything the gate
does is read-only: it reads the inventory and the in-flight board and returns a new board value.
It writes no table and takes no lock, so concurrent `materialize()` runs keep exactly the
interleaving they have today. Editions are immutable inserts, so two concurrent runs still produce
two editions with different ids and neither sees a partially-reconciled payload.

## Not proved / out of scope

- No hosted or production database was touched; all evidence is the synthetic `postgres:16.6`
  database built by the harness.
- The harness does not exercise real concurrency (no parallel `materialize()` sessions); the
  concurrency claim above is by inspection of the code, not by test.
- The payload sizes and CAPACITY bounds in the harness are the substituted bounds, not whatever the
  live deployment currently configures.
- The 723-row board is a reconstructed incident, not a replay of the production incident data.

## Build 369 acceptance corrections (this revision)

The Director's targeted corrections changed the contract in four ways and this report is now measured
against the corrected release, not the earlier one.

1. **Legitimate null boards are preserved.** A published `jsonb null` board returns unchanged as
   `nextBoard` with zeroed counters and `skipped='BOARD-NULL'`; it is not converted into an empty
   board. A SQL `NULL` board is still refused, because `materialize()` refuses it earlier and no
   caller may substitute an empty board for a missing one. Checks 21–22.
2. **Issuance authority is required and validated.** The inventory must declare
   `authority.format='matchmind-issued-inventory/1'` and a non-empty `role`; every issued entry and
   every slip leg must be an object with a numeric `fxid`. Missing or malformed inventory raises
   rather than being read as zero references. Checks 20, 23–26.
3. **Reference collection is bounded by the board, and still historical.** The integration collects
   issued rows only for the board's own fxids (`p.fxid=any(fxids)`) and only the window's own slip
   legs. A retired prediction on a board fxid is still found and blocks publication (check 27);
   20,000 unrelated issued rows change nothing (check 28); the bounded predicate is asserted
   structurally (check 29).
4. **The effective contract is tested, not the bare body.** `LEAN-TIERS-up.sql` and
   `ODDS-DISPLAY-up.sql` are installed from the repository over the canonical body, then
   `RECONCILE-up.sql` on top, so the gate is proven against the body production actually runs
   (check 1). Real concurrency is now exercised: a fixture identity change committed by a second
   connection while publication runs sees one consistent snapshot before commit (check 32) and is
   kept and blocked, never silently reassigned, after commit (check 33).

Counters: `summary{boardRows, ok, quarantined, issuedReview, nextBoardRows, blocked, skipped,
inventory{predictions, predictionsRetired, leans, slips, slipLegs}}`; check 30 asserts they add up to
the board and to the inventory that was supplied.

Least privilege for the approved retired-prediction read is asserted after the grant (fxid only, no
table-level `SELECT`, every other column denied, one `SELECT` policy for exactly this role) and again
after rollback (checks 4–5, 31, 36).

Result: TAP 37/37, exit 0 — `work/p0-integration/evidence/pg-reconcile-integration.canonical.log`.
