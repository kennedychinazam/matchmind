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

The up file carries a **type guard**: `(date)::date` is immutable on a `text` or `date` column and is
not on a `timestamptz`, so it refuses to build rather than failing at `CREATE INDEX` with a confusing
message. The local synthetic schema (`backend/fixture-delivery/synthetic-bootstrap.sql:12`) has `date`
and `updated_at` as `text`, which is what the guard assumes; the production column types must be
confirmed by the Director before any apply.

## 5. Verification

Docker `postgres:16.6`, one `--rm` container per run, no volume, no hosted anything:
`work/p0-integration/pg-boot-perf.mjs`, canonical log
`work/p0-integration/evidence/pg-boot-perf.canonical.log`. Result recorded in
`04-publisher-boot-verification.md` when the run completes.