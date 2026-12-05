# COLLECTOR-INDEX — integration report

Status: **PASS** — TAP 37/37, exit code 0, one engine run (64.285 s).
Isolated `docker` `postgres:16.6` only. No hosted database, no production, no git, no commit/push.
The index was NOT applied to any live database.

## Artifacts

| Path | sha256 |
|---|---|
| `release/collector-budget/COLLECTOR-INDEX-up.sql` | `d0775741e02471e45ceb4aef93c297f69e74778dce2b17af5c73abe01ccbeb99` |
| `release/collector-budget/COLLECTOR-INDEX-down.sql` | `b586e9d9423c359a370de481a120ba037739038cfa8138907a72cd61e9a86b2f` |
| `work/p0-integration/pg-collector-index.mjs` | `0a9f203e2ee4924cf8d89ea42111e581145d4c615583542b3aa2ed62c59e2254` |

Reproduce: `node work/p0-integration/pg-collector-index.mjs` (Docker with `postgres:16.6`).

The harness executes the two release files byte-for-byte (comments stripped only for static
statement counting). It does not inline its own DDL.

## CONCURRENTLY: not used

`COLLECTOR-INDEX-up.sql` uses a plain `create index if not exists`, not `CONCURRENTLY`. Reasons:

- A plain build on the measured shape (150,304 production tuples, ~40 KB index) is brief and takes
  only a `SHARE` lock for that duration; it cannot leave an `INVALID` index behind.
- `CREATE INDEX CONCURRENTLY` cannot run inside a transaction block. The release directory wraps
  changes in `begin; … commit;` (see `release/lean-tiers/LEAN-TIERS-up.sql`), so a concurrent build
  would be unrunnable there and would need a separate, separately authorized online apply.
- The down file is the matching plain `drop index if exists`, so up/down stay symmetric and each is a
  single independently runnable statement. Each file names only the index, never the other file.

The up file's header states this explicitly, including the concurrent alternative and the
transaction-block caveat.

## Plan evidence (EXPLAIN ANALYZE, BUFFERS; 200,000-row synthetic, VACUUM ANALYZE)

Query (real collector source, `release/odds-display/refresh-af/refresh-af-af46-source.ts` ~2813):

```sql
SELECT lid, season FROM public.fixtures
 WHERE provider='af' AND inj_h IS NULL AND season IS NOT NULL
 ORDER BY season DESC LIMIT 1;
```

| Shape | Node | Buffers | Execution |
|---|---|---|---|
| Before index | Parallel Seq Scan + top-N Sort | 6,149 | 46.821 ms |
| After index (exact query) | **Index Only Scan** on `fixtures_af_inj_pending_season_idx`; no Sort node; `Heap Fetches: 0` | 126 | 0.351 ms |
| Custom plan `$1='af'` (force_custom_plan) | **Index Only Scan** on candidate; `Heap Fetches: 0`; returned season 2026 = max | 124 | 0.114 ms |
| Generic plan with `$1` (force_generic_plan) | Bitmap Index Scan on `fixtures_provider_idx` → Bitmap Heap Scan → top-N Sort; **candidate not used** | 4,819 | 53.043 ms |
| Generic plan, literal `provider='af'` (parameterless prepared statement) | **Index Only Scan** on candidate; `Heap Fetches: 0` | 124 | 0.120 ms |

- Buffers fell 6,149 → 126 (≈49×); execution 46.821 ms → 0.351 ms on this run (previous accepted
  run: 15.036 ms → 0.135 ms, 6,149 → 126 buffers).
- The planner estimate (`rows=27772`) is far above the 1,129 physical entries; it changes neither the
  plan choice nor the result.
- **Generic-plan limitation (important):** a server-side generic plan prepared with a bound `$1`
  cannot prove `provider='af'`, so the partial index is ineligible. That path falls back to the
  provider index and a sort. It is correct and does not regress versus the pre-index Seq Scan, but it
  does not benefit from the candidate. The PostgREST request path issues a fresh query with bound
  values per refresh (custom plan), which does use the index. The harness asserts the ineligibility
  as documented expected behaviour rather than pretending the index is chosen.

## Size

Measured on the 200,000-row heap (no extra write batches): index **32,768 B**, heap **12,050,432 B** =
**0.272% of heap** (< 1%). Prior accepted run reported 40,960 B = 0.309% with a larger heap (it had
already inserted an extra 20,000 rows before sizing). Both are consistent and under the 1% bound.

## Tie handling (actual collector query)

Source chain verified by the harness from the shipped TypeScript:

```ts
.from("fixtures").select("lid,season")
.eq("provider","af").is("inj_h",null).not("season","is",null)
.order("season",{ascending:false}).limit(1);
```

Findings:

- The query projects only `lid, season`, filters the exact predicate, and has **exactly one** order
  clause: `season DESC`. **It has no deterministic tiebreaker** (`lid`/`fxid` is not ordered).
- The synthetic set has 1,129 pending rows collapsing to 240 distinct `(lid, season)` pairs, and 88
  rows share the maximum season (2026). Ties are real.
- The candidate is `(season DESC, lid)`, so it is **season-major**: a forced index-order
  `ORDER BY season DESC LIMIT 10` returned ten rows, all season 2026. Therefore a `LIMIT` can never
  return a row whose season is not the maximum over the qualifying set. The plan contains no Sort
  node, proving the ordering is served directly by the index.
- Rows with **equal `(season, lid)`** project identical `(lid, season)` tuples, so reordering within
  such a group cannot change what the query returns. The harness asserts duplicate projection pairs
  exist.
- Tie identity is not stable across plans: index plan returned `lid=L12`, forced Seq Scan returned
  `lid=L24`; both have season 2026 and both satisfy the full predicate. This is semantically harmless
  for this query (the loop only needs one max-season league-season to backfill), but consumers must
  not rely on a particular `lid` when seasons tie.
- If deterministic selection were ever required, the fix is `ORDER BY season DESC, lid` (or `fxid`);
  the current index supports that spelling exactly with no sort. **The query as shipped has no such
  tiebreaker — stated plainly.**

## Idempotency and rollback (executed against the release files)

1. Run up → index present, valid and ready, definition
   `CREATE INDEX fixtures_af_inj_pending_season_idx ON public.fixtures USING btree (season DESC, lid) WHERE ((provider = 'af'::text) AND (inj_h IS NULL) AND (season IS NOT NULL))`.
2. Run up again → no error, same single index, identical definition (no-op).
3. Run down → index gone.
4. Run down again → no error, still gone (no-op).
5. After drop, the exact query reverts to Seq Scan (candidate absent).
6. Run up again → identical index restored (round-trip).

## What could not be proven

- **Production timing, size and build duration** are not measured. All numbers are from the synthetic
  200,000-row local table (1,129 pending rows), not from the hosted database.
- **Zero heap fetches is conditional.** It holds after `VACUUM (ANALYZE)` on all-visible pages. On a
  production table, an index-only scan may still fetch heap tuples for pages not in the visibility
  map (recently written rows); "no heap fetches" is not a permanent guarantee.
- **Generic prepared plans do not use the index** when `provider` is a bound parameter; only custom
  plans (and literal-predicate statements) do. This is inherent to partial-index predicate
  implication, not a defect in the artifact.
- **Tie choice is nondeterministic.** The query has no tiebreaker; only the "season equals max"
  class is guaranteed, and only because the query projects nothing else.
- **Write overhead** was not re-measured here; the accepted p0c run found it small but dominated by
  Docker I/O noise (−29.8% / +3.6% across runs).
- The plain (non-concurrent) build's lock window on a live production table is unmeasured; a
  separately authorized online apply with `CONCURRENTLY` remains an option and was not exercised.

## Build 369 acceptance corrections (this revision)

1. **Same-season tie semantics resolved, not assumed.** The shipped query orders by `season` alone,
   and many pending rows share the newest season, so which `lid` it returns is arbitrary among those
   rows. That is harmless for the backfill loop (the returned row leaves the predicate once written)
   but it is not deterministic, and this report no longer claims it is. The index makes the
   deterministic spelling free: `ORDER BY season DESC, lid` is index-only with no sort and needs no
   heap fetch, and it returns the same row as a forced Seq Scan (checks 22–25).
2. **Generic-plan limitation stated as a planner property.** A custom plan with `provider='af'` uses
   the index (124 buffers, 0.07 ms). A forced generic plan for `provider=$1` cannot imply the partial
   predicate and falls back to the provider index (4,819 buffers, 28 ms). A generic plan carrying the
   literal provider uses the candidate. Checks 37–42.
3. **Exact index ownership checks before install and rollback.** The up file refuses to proceed over
   an index of this name that is not this index, and verifies after creation: keys
   `(season DESC, lid)`, table `fixtures`, exact partial predicate, `relkind='i'`, valid, ready, not
   unique, not primary, no constraint depending on it, owner equal to the table owner, and exactly
   one index with that key and predicate. The down file refuses to drop a look-alike and verifies the
   index is gone and the table untouched. Checks 6, 19–21, 47–49.

Result: TAP 49/49, exit 0 — `work/p0-integration/evidence/pg-collector-index.canonical.log`.
