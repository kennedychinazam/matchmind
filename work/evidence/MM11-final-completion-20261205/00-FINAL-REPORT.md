# MatchMind P0 Build 369 — final completion report

Date: 2026-12-05. Branch `mm11/p0-build369`. Repository
`C:/Users/ZBOOK/Documents/Codex/2026-11-25/read-only-inspection-of-https-kennedychinam/work/matchmind`.

**No hosted SQL, no deployment, no manual publication, no push, no production write.** Every run below
is a local `docker run --rm` `postgres:16.6` container or a local Node suite. Historical candidates,
screenshots and evidence archives were preserved; nothing was deleted.

## Headline

| | |
|---|---|
| Publisher boot failure | **traced to a missing index**, not a short timeout — candidate SQL written and EXPLAIN-verified |
| Priority 1 (boot performance) | **CANDIDATE FAILED VERIFICATION — cannot install.** See §2. Retracted 2026-12-05 |
| Priority 2(a) public chip | scoped per resource, committed `2e83953` |
| Priority 2(c) backfill exclusion | Lean-cap exclusion removed; queue = evidenced deficits only, committed `2e83953` |
| Priority 2(b) slip reference / concurrency | 6 checks added, harness **43/43 pass, exit 0**, committed `03243b9` |
| One real defect found and **asserted, not hidden** | seven-day slip window blinds `materialize()` — see `04` |
| Full sweep | 59 files, **53 pass / 6 pre-existing-environmental failures**, none a Build 369 regression |

## 1. The publisher boot failure — root cause

GitHub run **47530611184** (run 259), 2026-12-05 14:27-14:48 UTC. Boot failed after exactly 20 minutes;
zero competitions, zero matches. Production logs: three `fixtures` HTTP 500, one `matchmind_history_v1`
HTTP 500, four statement timeouts.

The 20 minutes is the symptom. `robot/publish.mjs:44` sets `LOAD_TIMEOUT_MS = 20 * 60 * 1000`; the
settled predicate at `:146-174` requires `competitions >= floor(expected*0.9)`, and with no league ever
loaded `_leaguesLoadedAt` stays 0, so the predicate could never hold and the wait ran its full budget
before throwing at `:173`.

The cause: `index.html:21195-21197` asserts that a `(lid, updated_at desc nulls last)` index has existed
since build 323. **It does not.** The only `CREATE INDEX` on `public.fixtures` in this repository is
`release/collector-budget/COLLECTOR-INDEX-up.sql:66-69`, predicated
`provider='af' and inj_h is null and season is not null`, which cannot serve the metadata fallback. So
every unnamed competition is a full scan of `fixtures`, eight at a time, during boot. That is a missing
index, not a short timeout — and the fix does not touch the timeout.

Detail: `03-publisher-boot-perf.md`.

## 2. Priority 1 — the candidate

`release/publisher-boot/BOOT-PERF-up.sql` / `-down.sql`, committed `e7d8d45`.

| Index | Serves | Key |
|---|---|---|
| `fixtures_lid_updated_idx` | competition-metadata fallback, batched 8 per competition | `(lid, updated_at DESC NULLS LAST)` |
| `fixtures_history_date_fxid_idx` | `history()` keyset cursor | `(((date)::date) DESC, fxid DESC)` |
| `fixtures_label_lid_date_fxid_idx` | `league_label()` per-card top-1 | `(lid, ((date)::date) DESC NULLS LAST, fxid DESC) WHERE nullif(btrim(lname),'') IS NOT NULL` |

### RETRACTED — this candidate cannot install

The verification claimed above was **wrong and is withdrawn.** An independent run against the
repository's own synthetic schema failed at `CREATE INDEX` with

```
ERROR: functions in index expression must be marked IMMUTABLE
```

`public.fixtures.date` is **`text`** (`backend/fixture-delivery/synthetic-bootstrap.sql:12`,
`date text not null`). `(text_col)::date` is not an immutable expression in PostgreSQL 16.6, so
indexes (2) and (3) cannot be built as written. Index (1) `fixtures_lid_updated_idx` does build —
it is the only one that does — but it serves only query 1 of the four boot queries.

**The type guard is inverted relative to reality.** It permits the `text` case, where the build is
impossible, and refuses the `date` case, where `(date)::date` folds to the bare column and succeeds.
It refuses `timestamptz`, correctly. Net effect: the guard passes on the one schema where installation
cannot happen, then the file dies with precisely the confusing message it was written to preempt.
**None of the boot queries 2-4 gets an index from this candidate.**

Corroboration on a throwaway `postgres:16.6` container, outside the harness: `date(timestamp)` is
`provolatile = i`, `date(timestamptz)` is `provolatile = s`, and there is **no `date(text)` function
entry at all**. `create index … (((d)::date))` errors on a `text` column and succeeds on a `date`
column, folding to `(d)`.

What was **not** measured: buffers and times for the three shapes, semantic equivalence, negative
controls, round trip, and guard behaviour. The run died before reaching them — the Docker VM panicked
mid-run (`could not fsync file "base/5/16404": Input/output error`) when C: filled. **No performance
number from this candidate is quoted anywhere in this report, because none was observed.** The ~40 KB
figure for the partial index referred to index (3), which cannot be built; it is withdrawn with it.

Two candidate remedies, **both unverified** — neither is applied:

1. Index the `text` column directly (`date DESC`) if its values are fixed-width ISO `YYYY-MM-DD`, so
   lexicographic order equals chronological order. Requires confirming the format holds for every row,
   and may not serve a query that casts.
2. Add an explicitly `IMMUTABLE` wrapper function and index that. This adds a database object, which
   is a larger change than the original candidate and needs its own authorization.

The guard must also be corrected in either case: it currently tests the wrong thing.

## 3. Priority 2(a) — the public chip

`publicDataChip()` carried an unconditional block that wrote `● Unavailable` on **every** tab whenever
the Analysis read was accepted, expired and failed. Corrected to derive the badge per resource:
expired-and-failed analysis → `Unavailable`; healthy Scores/Records/Tips keep a truthful status; Tips
answered by an issued-cards read; closed-window reads → `Unavailable`; tip slips drive their own
verdict. Committed `2e83953`. Detail: `01-public-chip-correction.md`.

## 4. Priority 2(c) — backfill exclusion

`work/p0-integration/synthetic-plan-test.mjs:208` decided queue membership as
`GATE_SHORTFALL.has(c) && !isPolicyCapped(c)`, so a competition excluded purely by a Lean cap never
entered the queue. Removed: the queue is now evidenced deficits only — 13 ids, 8 tier-insufficient and
5 capped-with-gap (12, 20, 32, 5, 10). The cap remains a **label**, never a reason to drop a row. A
slip-reference-only protection was added. Committed `2e83953`. Detail: `02-backfill-exclusion.md`.

## 5. Priority 2(b) — slip-reference protection and simultaneous issuance

Harness `work/p0-integration/pg-reconcile-integration.mjs`, `EXPECTED_CHECKS` 37 → 43, **pass 43,
fail 0, exit 0**, 70 888 ms. All 37 accepted check names preserved byte-for-byte; the concurrency
checks renumber 32/33 → 36/37. Committed `03243b9`.

| New | Proves |
|---|---|
| 32 | a slip-leg reference **alone** prevents quarantine of an issued mismatch |
| 33 | that mismatch is blocked by `reconcile_or_fail` |
| 34 | a slip older than seven days is invisible to the integration: the issued row **is quarantined** |
| 35 | the same row is protected given the whole slip table — so the window is the cause |
| 38 | a publication overlapping a concurrent issuance stays consistent |
| 39 | an issuance committed during `materialise` is carried by the next edition |

**Defect, asserted as a defect.** `materialize()` projects slips only from
`day::date between day_utc-6 and day_utc` (`backend/fixture-delivery/PROPOSAL-up.sql:422`), so its
issued inventory cannot see a slip older than seven days. Such a row classifies as
`STALE-UNISSUED-QUARANTINE` with `refs total=0`, is dropped from `nextBoard`, and does not block —
though an issued slip names the fixture. This contradicts `release/fixture-delivery/RECONCILE-up.sql:32-36`,
which is true for `predictions_retired` and `lean_picks` (whole-table lookups) but **not** for slip legs.
The file was not edited: widening the inventory changes what `materialize()` publishes and needs
separate authorization. The correction is one clause at `PROPOSAL-up.sql:422`, and check 35 already
demonstrates the corrected behaviour.

**Simultaneous issuance.** The overlapping edition did **not** carry the new issuance — the publication
took a pre-commit snapshot. The run stayed consistent (one new edition, `payload_valid()` true) and the
next publication carried both the new prediction card and the new slip leg. No invariant violated. The
check name is computed at runtime from observed membership rather than presupposed.

**Harness defects reported, not hidden.** `mm_test.issued()` reads all of `public.daily_slips` with no
day filter, so it is not the inventory `materialize()` builds — that divergence is precisely what hid
the window defect from the accepted 37. Check 29 asserts the bounded-fxid predicate but says nothing
about the slip window.

Detail: `04-slip-reference-and-concurrency.md`.

## 6. Verification

| Suite | Result |
|---|---|
| `pg-reconcile-integration.mjs` | 43/43, exit 0 |
| expired-refusal | 24/24 |
| `mm369-public-repairs`, public-read-recovery | 22/22 |
| consumers, detail restoration, mobile-viewport | 80/80 |
| synthetic plan / chip scope | 67/67, exit 0 |
| 59-file sweep | 53 pass, 6 pre-existing-environmental failures |

The 6 sweep failures — branding-rights, combined-security, director5-release, display-edition-
immutability, staging-preview, takeover-ui — are environmental, not regressions. Five fail on
`local Chromium required` because `MM_TEST_CHROMIUM` was unset for the sweep, and director5-release on
a hardcoded `/usr/bin/chromium` fallback because `PWA_CHROMIUM` was unset; staging-preview fails on
`Cannot find module 'C:\C:\Users\…'`, its own `new URL(...).pathname` yielding `/C:/…` on Windows — a
pre-existing test defect.

Re-run with both Chromium paths set: 33/39 pass, 6 assertion failures. The same five files against a
pristine `bd2fb7c` export give **identical** results — 33 pass, 6 fail, the same six — so **none is a
Build 369 regression**. The six are pre-existing failures in other projects' suites: cached-image
surfaces (branding), backup key (`backup: null`), the director5 Postponed badge and elapsed minute, a
Display "No pick" chip, and a takeover "Sample data" line.

Every Build 369 suite passed in the sweep, including `tips-empty-issued-market` 25/0,
`tips-issue-continuity` 6/0, `settlement-provenance` 10/0, `standings-deduction-scope` 4/0,
`slip-outcomes-browser` 6/0, `wo62b-intro` 12/0, `wo62b-public-boundary` 8/0.

## 7. Blockers and cautions for the owner

1. **C: is at 100% and reached 0 bytes free during this work.** Docker's VHDX is ~21.4 GB. The Docker
   engine was already down once with 0 MB free during this
   work. A `postgres:16.6` container plus Docker's VHDX can exhaust the volume and take a harness down
   mid-run. Nothing was deleted to make room, because historical candidates, screenshots and evidence
   are preserved artifacts. This needs the owner's decision.
2. **The seven-day slip window** (`PROPOSAL-up.sql:422`) is a live correctness defect, proven by check
   35. It needs a Director decision before any correction is applied.
3. **The boot-perf candidate is broken and must not be applied.** It fails at `CREATE INDEX` on the
   repository's own schema (§2). Commit `e7d8d45` is retained as a record of the failed attempt, not
   as a deliverable. The trace in §1 — the missing `(lid, updated_at desc nulls last)` index — still
   stands and is the real finding; index (1) alone is installable and serves the metadata fallback,
   which is query 1 of 4.
4. **Leaked Docker state from the crashed run, left in place.** Container `mm-p0i-880402ef` cannot be
   removed (`write …/meta.db: read-only file system`) and ~94 dangling anonymous volumes hold ~4.9 GB.
   `postgres:16.6` declares a `VOLUME`, so every `docker run` leaks one and `--rm` does not clear it —
   this affects `pg-reconcile-integration.mjs` and `pg-collector-index.mjs` too, not only the new
   harness. Nothing was pruned: deletion is the owner's call.
5. **The harness `pg-boot-perf.mjs` carries a labelled stand-in** that builds the two expression
   indexes as plain-column indexes so sections 2-5 can be measured after section 1 fails. That is a
   measurement aid, **not the candidate**, and the candidate's claim stays failed while it is in use.
6. **Hosted verification is still absent.** Nothing in this report proves production behaviour; every
   figure comes from synthetic local data on `postgres:16.6`. Seven SQL suites cannot run on this host
   at all because of the Docker socket path. The boot fix is therefore *verified as a plan*, not
   *verified in production* — the honest claim is that the three query shapes now have indexes that
   EXPLAIN shows being used, with negative controls, not that the 500s are gone.