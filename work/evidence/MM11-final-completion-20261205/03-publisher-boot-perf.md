# Priority 1 — production publisher boot failure, traced

Incident: GitHub run **47530611184** (run 259), 2026-12-05 14:27-14:48 UTC. Publisher boot failed
after 20 minutes; zero competitions and zero matches loaded. Production Supabase logs: three `fixtures`
HTTP 500, one `matchmind_history_v1` HTTP 500, four statement timeouts.

No hosted SQL, no deployment, no manual publication, no push. Everything below is local.

## 1. Where the 20 minutes went

| Step | Anchor | Behaviour |
|---|---|---|
| Boot wait | `robot/publish.mjs:146-174` | `waitSettled(page,'boot')` polls every 5 s; settled requires `loadedAt>0 && !backfillRunning && queued===0 && drift===0 && competitions >= floor(expected*0.9)`, held quiet 60 s |
| Budget | `robot/publish.mjs:44` | `LOAD_TIMEOUT_MS = 20 * 60 * 1000` |
| Throw | `robot/publish.mjs:173` | `"<label>: the app did not settle within 20 minutes: <state>"` → caught at `:401-403`, exit 1 |

With no league ever loaded, `_leaguesLoadedAt` stays 0 and `competitions` stays 0
(`robot/publish.mjs:102,106`), so the settled predicate could never hold and the wait ran its full
20 minutes. The run span (14:27-14:48) is sign-in overhead plus exactly that timeout. **The 20 minutes
is the symptom, not the cause** — the cause is below.

## 2. The boot queries that produced the errors

The publisher signs in as an enrolled principal, so it takes the **raw** branch of `fixtureTable()`
(`index.html:3577-3586`), not the display envelope.

| # | Query | Anchor | Error it produces |
|---|---|---|---|
| 1 | `select lid,lname,lcountry,llogo from fixtures where lid=$1 order by updated_at desc nulls last limit 1` — competition-metadata fallback, batched 8 in parallel | `index.html:21216-21217`, batch at `:21202` | `fixtures` 500 / statement timeout |
| 2 | `fetchAllRows('fixtures', SCORES_COLS, gte date / lte date)` — the scores window, ordered by `fxid`, paged 5000, stop only at `from>50000` | `index.html:23572` → `:21631-21639` | `fixtures` 500 / statement timeout |
| 3 | `fixtures_lean` per competition, `eq(lid)` + date range, `order(date).order(fxid).range(…,5000)`, batched 9 | `index.html:21589-21601`, batch at `:21308` | comment history at `:21548-21586` records this exact shape tripping the statement timeout at ~90k rows |
| 4 | `matchmind_history_v1` — reached when a raw read loses access mid-boot and remaps `predictions` to the `history` screen | `index.html:3550-3568` via `:22099/:22107` or `:3590`; SQL `backend/fixture-delivery/PROPOSAL-up.sql:467-490` | the single `matchmind_history_v1` 500 |

## 3. The root cause, stated exactly

`index.html:21195-21197` states that a `(lid, updated_at desc nulls last)` index has existed since
build 323. **It does not.** The only `CREATE INDEX` on `public.fixtures` anywhere in this repository is
`release/collector-budget/COLLECTOR-INDEX-up.sql:66-69`, whose predicate is
`provider='af' and inj_h is null and season is not null` — it cannot serve query 1.

So every unnamed competition in the metadata fallback is a full scan of `fixtures`, eight at a time,
during boot. That is the query shape the production logs show failing, and it is a missing index, not a
short timeout.

## 4. The candidate

`release/publisher-boot/BOOT-PERF-up.sql` and `BOOT-PERF-down.sql` — three indexes, install and
rollback separated, guards and catalogue verification in both directions, no timeout, no retry, no
client change, no data change.

| Index | Serves | Key |
|---|---|---|
| `fixtures_lid_updated_idx` | query 1, the metadata fallback | `(lid, updated_at DESC NULLS LAST)` |
| `fixtures_history_date_fxid_idx` | query 4, `history()`'s `order by f.date::date desc, f.fxid desc limit 251` and its `(date::date, fxid) < (…)` row-comparison cursor | `(((date)::date) DESC, fxid DESC)` |
| `fixtures_label_lid_date_fxid_idx` | `league_label()`'s per-card top-1 (`PROPOSAL-up.sql:407-411`), called once per projected card by both `materialize()` and `history()` | `(lid, ((date)::date) DESC NULLS LAST, fxid DESC) WHERE nullif(btrim(lname),'') IS NOT NULL` |

The third index's predicate is the subselect's own `WHERE` clause verbatim, so it holds only rows the
subselect can return and its keys and order match exactly: index-only, no sort, bounded descent.

The up file carries a **type guard**, asserted here to make `(date)::date` immutable on a `text` or
`date` column and not on a `timestamptz`, so it would refuse to build rather than failing at
`CREATE INDEX` with a confusing message. **That assertion is wrong and the guard is inverted relative
to reality — see §5. The `text` case, which is the real schema, is the one where the build is
impossible.**

## 5. Verification — FAILED, and the earlier claim is retracted

Docker `postgres:16.6`, one `--rm` container per run, no volume, no hosted anything:
`work/p0-integration/pg-boot-perf.mjs`, canonical log
`work/p0-integration/evidence/pg-boot-perf.canonical.log`.

Last run: **19 checks emitted, 9 pass, 10 fail, fatal 1, child exit status 2.** The run died before
reaching sections 3-6. An earlier note in this directory claimed EXPLAIN-verified index scans with
negative controls; **that claim was wrong and is withdrawn.** No performance number for this candidate
was ever observed, and none is quoted.

### The defect

```
ERROR: functions in index expression must be marked IMMUTABLE
```

`public.fixtures.date` is **`text`** — `backend/fixture-delivery/synthetic-bootstrap.sql:12` reads
`date text not null`. `(text_col)::date` is not an immutable expression in PostgreSQL 16.6, so
indexes (2) and (3) cannot be built as written. Index (1) `fixtures_lid_updated_idx` does build; it is
the only one that does, and it serves query 1 of the four boot queries in §2.

| `fixtures.date` type | guard allows? | `CREATE INDEX ((date)::date)` actually |
|---|---|---|
| `text` (the real schema) | yes | **FAILS** — not immutable |
| `timestamptz` | no (refuses) | fails — correct refusal |
| `date` | **no (refuses)** | **succeeds** — folds to the bare column |

The guard therefore waves through the one schema where installation is impossible and would refuse one
where it works. Independently corroborated on a throwaway container, outside the harness:
`date(timestamp)` is `provolatile = i`, `date(timestamptz)` is `provolatile = s`, and there is no
`date(text)` function entry at all.

### Three of the failures are the harness author's bugs, not candidate defects

Recorded so they are not read as findings against the SQL:

- **Check 13** reported `updated_at:desc` instead of `updated_at:desc nulls-last` because its decoder
  used `(indoption & 2) = 1`, which is never true for any integer. The actual `indexdef` reads
  `(lid, updated_at DESC NULLS LAST)` — the index built correctly.
- **Check 9** expected shape (a) to return `"Premier Seven A"`, but its own data generator makes the
  newest lid-7 rows blank and shape (a) has no `lname` predicate, so the blank row is correct.
- **Check 19** searched `pg_proc` for a `date(text)` entry; none exists, so the probe found nothing.
  The real evidence is the `CREATE INDEX` failure itself.

Checks 10, 11, 12 and 15-18 are genuine and all trace to the single immutability defect.

### Not measured

Buffers and times for the three shapes, semantic equivalence, negative controls, round trip, and guard
behaviour. The Docker VM panicked mid-run (`could not fsync file "base/5/16404": Input/output error`)
when C: reached 0 bytes free, and the canonical log ends mid-`RESULT_JSON`.

The harness carries a **labelled stand-in** that builds the two expression indexes as plain-column
indexes so sections 2-5 can still be measured after section 1 fails. That is a measurement aid, **not
the candidate**, and the candidate's claim stays failed while it is in use.

### Remedies, both unverified and neither applied

1. Index the `text` column directly (`date DESC`) if values are fixed-width ISO `YYYY-MM-DD`, so
   lexicographic order equals chronological order. Needs confirmation that the format holds for every
   row, and may not serve a query that casts.
2. Add an explicitly `IMMUTABLE` wrapper function and index that. A larger change than the original
   candidate — it adds a database object — and needs its own authorization.

The guard must be corrected in either case. Commit `e7d8d45` is retained as a record of the failed
attempt, not as a deliverable. **The trace in §1-§4 stands**: the missing
`(lid, updated_at desc nulls last)` index is the real finding, and index (1) alone is installable.

## 7. Superseded by production evidence, 6 December 2026

Read this section before §3 and §6. Production observation settles what §6 only downgraded:
**`fixtures_lid_updated_idx` already exists in production and serves the competition-metadata
query.** Section 3 is therefore **refuted**, not merely unconfirmed, and the index must not be
recreated. The closing line of §5 above — that the missing index is "the real finding" — is wrong.

Production `fixtures.date` is PostgreSQL **`DATE`**, not `text`. The `text` type that made
`(date)::date` non-immutable exists only in `backend/fixture-delivery/synthetic-bootstrap.sql:12`,
so the immutability failure that killed indexes 2 and 3 was a local-schema artifact, not a
production constraint.

The candidate stays excluded, on two grounds that replace the one §3 gave: index 1 is **redundant**,
and indexes 2 and 3 were never measured and carry an inverted type guard. The production cost lies
elsewhere — a backward scan through `fixtures_date_idx` over ~129 641 qualifying rows with
nested-loop prediction lookups — which is a query-strategy question, not an index question.

Full record: `06-production-evidence-and-qualified-lineage.md`.

## 6. Correction to §3 — the index conclusion is weaker than §3 states

§3 concludes the index is missing because no `CREATE INDEX` on `public.fixtures` with a matching
predicate exists **in this repository**. That is repository absence, not production evidence, and it
cannot carry the conclusion on its own. The conclusion is downgraded accordingly:

| Claim | Strength |
|---|---|
| Boot ran 20 minutes and threw the `LOAD_TIMEOUT_MS` message | **evidenced** — `robot/publish.mjs:44,146-174,401-403` |
| `competitions` stayed 0, so the settled predicate could never hold | **evidenced** — `robot/publish.mjs:102,106` |
| The four query shapes in §2 are the boot reads | **evidenced** — anchors cited in `index.html` |
| `fixtures` 500s and statement timeouts occurred in production | **evidenced** — Supabase logs for run 47530611184 |
| **The `(lid, updated_at desc nulls last)` index is absent in production** | **NOT established** |

What would establish it: a read of the hosted catalogue, `pg_indexes` / `pg_stats` for
`public.fixtures`, plus an `EXPLAIN` of query 1 against production. None of those is available from
this repository, and reading hosted state is not authorised here. So the finding stands as a
**hypothesis with a strong mechanism and no production confirmation**, and §3's wording overstates it.

This does not change the disposition. The candidate is excluded from delivery either way — it fails
`CREATE INDEX` on the repository's own schema and was never measured. It is the *diagnosis* that is
downgraded, and it stays a diagnosis until the hosted catalogue is read under authority.