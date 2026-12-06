# Production evidence of 6 December 2026, and the qualified delivery lineage

Observed against production at 10:55 UTC by the Director. Nothing here was read from the hosted
database by this work; the observations are taken as given and applied.

## 1. The boot-perf diagnosis is refuted, not merely unconfirmed

`03-publisher-boot-perf.md` §3 concluded that the `(lid, updated_at desc nulls last)` index is
missing, and §6 downgraded that to a hypothesis resting on repository absence. Production evidence
settles it in the opposite direction:

| §3 claim | Production observation | Consequence |
|---|---|---|
| The index is absent | **`fixtures_lid_updated_idx` already exists** and serves the competition-metadata query | §3 is **refuted**. Do not recreate it. |
| `fixtures.date` is `text` | **Production `fixtures.date` is PostgreSQL `DATE`** | The immutability failure was a **local artifact** |
| Boot slowness comes from the metadata fallback | The slow shape is the **history** query: backward scan through `fixtures_date_idx`, ~129 641 qualifying rows, nested-loop prediction lookups | The target moves |

So the candidate is excluded on two independent grounds now, and neither is the one §3 gave:

1. Index 1 is **redundant** — production already has it.
2. Indexes 2 and 3 were never measured, and the type guard is inverted.

The exclusion stands. The reasoning in §3 does not, and §6's "not established" is now superseded:
the index is established to be **present**. The real production cost is the history query's row
volume and its nested-loop prediction lookups, which is a query-strategy question, not an index
question. That is recorded as the open item, unstarted.

## 2. The synthetic bootstrap is unfaithful to production

`backend/fixture-delivery/synthetic-bootstrap.sql:12` declares `date text not null`. Production is
`DATE`. This is a fidelity defect with a concrete consequence: `(date)::date` is immutable on a
`DATE` column and folds to the bare column, while on `text` it is not immutable at all. Every local
conclusion about `(date)::date` — including the immutability failure that killed the boot-perf
candidate — was therefore drawn against a schema production does not have.

**Not changed here.** `date` flows through the `fixtures_lean` view (line 22), the `predictions`
insert (line 42), the board payload (line 47) and every harness that reads them. Altering the
column type is a broad change across all of those, and the Director's standing instruction is to
prioritise implementation over broad cycles. It is recorded as the required correction with its
exact anchor, for a scoped pass of its own.

## 3. The historical slip-reference defect is corrected

Authorised in §2 of the 6 December brief. `materialize()`'s issued inventory was built from its own
seven-day `slips` projection, so a slip older than that window could not be seen: the row classified
`STALE-UNISSUED-QUARANTINE` with `refs total=0`, left `nextBoard` and did not block.
`RECONCILE-up.sql` documents the whole-table lookup as covering slip legs of any age, which is true
for `predictions`, `predictions_retired` and `lean_picks` and was false for slip legs.

The `slips` term now reads `public.daily_slips` for every day and keeps only legs naming one of the
board's own fxids.

| Preserved | How |
|---|---|
| The seven-day presentation window | The `slips` projection that builds the payload and the card member set is untouched |
| Bounded relevant-fixture lookup | Collection is filtered by `=any(fxids)`, so it is bounded by the board, not by table history |
| Strict validation | Each collected slip carries only legs that matched a board fxid, so every leg has a numeric fxid and the validator still fails closed |
| Permissions | No new grant; `mm_display_materializer` could already select `daily_slips` |
| Historical issuance | No table is written, edited or deleted |
| Rollback | `RECONCILE-down.sql`'s verbatim anchor is synced to the new insert text |

### Verification

| Run | SQL | Result |
|---|---|---|
| Corrected | `0cc6075` | `1..45`, **pass 45, fail 0**, exit 0, 85 922 ms |
| **Negative control** | `0cc6075~1` (pre-fix SQL, same harness) | **fails** at `an eight-day-old slip reference reaches the integrated materialize()` |

The negative control is the load-bearing result. Checks 34/35 hand `reconcile_board()` a
pre-built inventory, so they evidence the classifier and name the window as the cause — but they
cannot show what `materialize()` actually collects. The two new checks call the real `materialize()`,
and they fail against the pre-fix SQL and pass against the correction. The correction is therefore
demonstrated, not assumed.

Local `postgres:16.6`, one `--rm` container, no volume, no hosted database.

## 4. MM11 acceptance evidence is recovered

§4 of the brief asks for the original execution logs and containment evidence. They are on record at
`work/evidence/MM11-29case-recheck-20261205/`:

| Side | Command | Exit | tests | pass | fail |
|---|---|---|---|---|---|
| Baseline R2 (`3c8a7605…`) | `MM_SOURCE=…/sources/r2-3507d30/index.html node --test tests/f1… f2… f4…` | 1 | 29 | **21** | **8** |
| Candidate | same harness, current `index.html` | 0 | 29 | **29** | **0** |

Logs `baseline.log` and `candidate.log` are committed, as are the frozen harness and the three case
files. The 21/29 and 29/29 figures are **substantiated by those logs**, not merely reported. The
baseline was extracted from git at the pinned SHA because the canonical `index.html` has moved on
since the pin. No test was run twice for this note; the committed logs are the evidence.

One recorded imperfection stands and is not hidden: the first baseline attempt reported 20/9 because
the extracted file was misnamed and structural case `F2/A10` did not match. It was corrected by
naming, not by editing an assertion.

## 5. Qualified delivery lineage

`e7d8d45` is excluded **structurally**, not by a file list. A new branch
`mm11/p0-build369-qualified` was created from the remote checkpoint
`6873c1bed903a6df5970883683530fed1d73f52d` and the 18 qualified commits were cherry-picked onto it,
skipping `e7d8d45`. Every cherry-pick applied without conflict.

| Check | Result |
|---|---|
| `git merge-base --is-ancestor e7d8d45 HEAD` | **false** — not an ancestor |
| `release/publisher-boot/` on the qualified branch | **does not exist** |
| Commit whose subject is the rejected candidate | none |
| Tree difference from `mm11/p0-build369` | exactly the two `BOOT-PERF-*.sql` files, 172 deletions |
| Commits from the checkpoint | 18 |

The two branches differ by nothing else. That is the proof the exclusion is real: a file-exclusion
list would leave `e7d8d45` in the ancestor chain, and this does not.

`mm11/p0-build369` is untouched and remains the canonical record, including the rejected commit and
the retraction. Neither branch was pushed. Neither was force-pushed. No history was rewritten.

The failed-verification artifacts (`work/p0-integration/pg-boot-perf.mjs`,
`work/p0-integration/evidence/pg-boot-perf.canonical.log`) are retained on both branches. They are
record, not deliverable surface; the only shippable dependent artifact was the SQL pair, and that is
structurally absent.

## 6. Still open

| Item | Why it is open |
|---|---|
| History-query strategy | Production shows ~129 641 rows and nested-loop prediction lookups. A prediction-first strategy is indicated but unstarted, and it must preserve pagination, projection, provenance and security. |
| `synthetic-bootstrap.sql:12` | `date text` versus production `DATE`. Broad ripple; needs its own scoped pass. |
| The 10 visual-audit corrections | Not started in this session. |
| Push | Not authorised. |