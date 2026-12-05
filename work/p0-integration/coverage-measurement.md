# Production coverage measurement (read-only, bounded)

For Director execution. This document specifies four measurements against the hosted database. **It has not been executed here.** No hosted access, no network and no database existed in this worktree. Every number below the SQL is **unverified in-repo** unless it is a repo constant (the 71 ids, the window starts, the column names).

## Read-only guarantee

- Every transaction opens `BEGIN READ ONLY;`. Postgres rejects any write inside it, including a write reached through a function.
- `SET LOCAL default_transaction_read_only = on;` is set again inside the transaction.
- The only statements are `SELECT`, the `SET LOCAL` statements, `BEGIN` and `COMMIT`. No `INSERT`, `UPDATE`, `DELETE`, DDL, `CALL`, `VACUUM`, `ANALYZE`, `REFRESH` or sequence use.
- Every `SELECT` has a hard `LIMIT 100`. The largest possible result is 71 rows (one per `COMP_IDS` entry), so 100 is headroom, not a truncation risk.
- Every statement is under `statement_timeout = '5s'` and `lock_timeout = '1s'`. A timeout aborts the transaction; it cannot leave a partial write because there is no write.
- `LIMIT` bounds rows returned, not rows scanned. The timeout is what bounds work. Do not remove either.

## Repo constants used

- `COMP_IDS` at `index.html:20347` holds 71 ids, in this order: `39,140,135,78,61,88,94,40,71,2,3,848,13,141,136,79,62,89,95,307,292,305,169,253,188,233,288,200,186,98,45,143,137,81,66,90,96,41,42,43,50,51,58,59,60,931,80,170,887,138,942,943,435,436,865,531,15,12,20,533,1,4,6,19,32,29,960,36,5,10,37`.
- `NO_PREDICT_COMPS` at `index.html:20375`: `42,43,50,51,58,59,60,931`. These are collected but never priced.
- Windows from `release/xr/XR-BACKTEST.md:3`: clubs from `2024-07-01`; national teams from `2022-01-01`. National-team ids here: `1,4,5,6,10,19,29,32,36,37,960`.
- Settled status: `FT`, `AET`, `PEN`, per `index.html:4249` and the settled test at `index.html:20183`.
- Column names: `public.fixtures` carries `fxid, lid, date, status, gh, ga, ht_h, ht_a, xg_h, xg_a` — see the select/update lists at `index.html:9147`, `20767`, `20545`. `public.predictions` carries `fxid`, per the select at `index.html:12955` and the schema at `index.html:3201`.
- Production `fixtures.status` values are provider codes normalised through `STATUS_ALIAS` (`index.html:4242`) and the finished set `FINISHED=['FT','AET','PEN']` (`index.html:4249`).

## Statement 0 — shape check

Expected result: exactly one row, `comp_count = 71`, `distinct_lids = 71`.

```sql
BEGIN READ ONLY;
SET LOCAL default_transaction_read_only = on;
SET LOCAL statement_timeout = '5s';
SET LOCAL lock_timeout = '1s';

SELECT count(*) AS comp_count,
       count(DISTINCT lid) AS distinct_lids
FROM (SELECT unnest(ARRAY[39,140,135,78,61,88,94,40,71,2,3,848,13,141,136,79,62,89,95,307,292,305,169,253,188,233,288,200,186,98,45,143,137,81,66,90,96,41,42,43,50,51,58,59,60,931,80,170,887,138,942,943,435,436,865,531,15,12,20,533,1,4,6,19,32,29,960,36,5,10,37]::int[]) AS lid) x
LIMIT 1;

COMMIT;
```

## Measurement 1 — settled fixture coverage per competition in the window

Expected result row count: **exactly 71** (the `comps` CTE is the left side; a competition with no settled row returns zeros). `LIMIT 100` returns all 71. The counts themselves are **unverified in-repo** and are the measurement.

`settled_fixtures` counts fixtures with a settled status inside the window. `with_ft_score` counts those with both `gh` and `ga` present. Provider completeness (denominator) is not in the repo; Director compares these counts with the provider's own count for the same window.

```sql
BEGIN READ ONLY;
SET LOCAL default_transaction_read_only = on;
SET LOCAL statement_timeout = '5s';
SET LOCAL lock_timeout = '1s';

WITH comps(lid, start_date) AS (
  SELECT lid,
         CASE WHEN lid = ANY (ARRAY[1,4,5,6,10,19,29,32,36,37,960]::int[])
              THEN DATE '2022-01-01' ELSE DATE '2024-07-01' END
  FROM unnest(ARRAY[39,140,135,78,61,88,94,40,71,2,3,848,13,141,136,79,62,89,95,307,292,305,169,253,188,233,288,200,186,98,45,143,137,81,66,90,96,41,42,43,50,51,58,59,60,931,80,170,887,138,942,943,435,436,865,531,15,12,20,533,1,4,6,19,32,29,960,36,5,10,37]::int[]) AS lid
)
SELECT c.lid,
       c.start_date,
       count(f.fxid) AS settled_fixtures,
       count(f.fxid) FILTER (WHERE f.gh IS NOT NULL AND f.ga IS NOT NULL) AS with_ft_score
FROM comps c
LEFT JOIN public.fixtures f
       ON f.lid = c.lid
      AND (f.date)::date >= c.start_date
      AND (f.date)::date <= CURRENT_DATE
      AND f.status IN ('FT','AET','PEN')
GROUP BY c.lid, c.start_date
ORDER BY c.lid
LIMIT 100;

COMMIT;
```

## Measurement 2 — prediction completeness

Expected result row count: **exactly 71** (left side is `comps`). Numeric values **unverified in-repo**.

`with_prediction` uses `EXISTS` against `public.predictions`, so multiple prediction rows for one fixture cannot fan out the count. `pct` is the share of in-window settled fixtures carrying at least one prediction row.

```sql
BEGIN READ ONLY;
SET LOCAL default_transaction_read_only = on;
SET LOCAL statement_timeout = '5s';
SET LOCAL lock_timeout = '1s';

WITH comps(lid, start_date) AS (
  SELECT lid,
         CASE WHEN lid = ANY (ARRAY[1,4,5,6,10,19,29,32,36,37,960]::int[])
              THEN DATE '2022-01-01' ELSE DATE '2024-07-01' END
  FROM unnest(ARRAY[39,140,135,78,61,88,94,40,71,2,3,848,13,141,136,79,62,89,95,307,292,305,169,253,188,233,288,200,186,98,45,143,137,81,66,90,96,41,42,43,50,51,58,59,60,931,80,170,887,138,942,943,435,436,865,531,15,12,20,533,1,4,6,19,32,29,960,36,5,10,37]::int[]) AS lid
)
SELECT c.lid,
       count(f.fxid) AS settled_in_window,
       count(f.fxid) FILTER (
         WHERE f.fxid IS NOT NULL
           AND EXISTS (SELECT 1 FROM public.predictions p WHERE p.fxid = f.fxid)
       ) AS with_prediction,
       round(100.0 * count(f.fxid) FILTER (
         WHERE f.fxid IS NOT NULL
           AND EXISTS (SELECT 1 FROM public.predictions p WHERE p.fxid = f.fxid)
       ) / NULLIF(count(f.fxid), 0), 2) AS pct
FROM comps c
LEFT JOIN public.fixtures f
       ON f.lid = c.lid
      AND (f.date)::date >= c.start_date
      AND (f.date)::date <= CURRENT_DATE
      AND f.status IN ('FT','AET','PEN')
GROUP BY c.lid
ORDER BY c.lid
LIMIT 100;

COMMIT;
```

## Measurement 3 — half-time availability rate

Expected result row count: **exactly 71**. Numeric values **unverified in-repo**.

`ht_present` requires both `ht_h` and `ht_a` non-null. `ht_impossible` counts the pair that cannot be a half-time score (`ht_h > gh` or `ht_a > ga`) so a bad value is visible rather than counted as present.

```sql
BEGIN READ ONLY;
SET LOCAL default_transaction_read_only = on;
SET LOCAL statement_timeout = '5s';
SET LOCAL lock_timeout = '1s';

WITH comps(lid, start_date) AS (
  SELECT lid,
         CASE WHEN lid = ANY (ARRAY[1,4,5,6,10,19,29,32,36,37,960]::int[])
              THEN DATE '2022-01-01' ELSE DATE '2024-07-01' END
  FROM unnest(ARRAY[39,140,135,78,61,88,94,40,71,2,3,848,13,141,136,79,62,89,95,307,292,305,169,253,188,233,288,200,186,98,45,143,137,81,66,90,96,41,42,43,50,51,58,59,60,931,80,170,887,138,942,943,435,436,865,531,15,12,20,533,1,4,6,19,32,29,960,36,5,10,37]::int[]) AS lid
)
SELECT c.lid,
       count(f.fxid) AS settled_in_window,
       count(f.fxid) FILTER (WHERE f.ht_h IS NOT NULL AND f.ht_a IS NOT NULL) AS ht_present,
       count(f.fxid) FILTER (WHERE f.ht_h IS NOT NULL AND f.ht_a IS NOT NULL
                               AND (f.ht_h > f.gh OR f.ht_a > f.ga)) AS ht_impossible,
       round(100.0 * count(f.fxid) FILTER (WHERE f.ht_h IS NOT NULL AND f.ht_a IS NOT NULL)
             / NULLIF(count(f.fxid), 0), 2) AS ht_pct
FROM comps c
LEFT JOIN public.fixtures f
       ON f.lid = c.lid
      AND (f.date)::date >= c.start_date
      AND (f.date)::date <= CURRENT_DATE
      AND f.status IN ('FT','AET','PEN')
GROUP BY c.lid
ORDER BY c.lid
LIMIT 100;

COMMIT;
```

## Measurement 4 — xG availability rate

Expected result row count: **exactly 71**. Numeric values **unverified in-repo**.

`xg_present` requires both `xg_h` and `xg_a` non-null. `xg_negative_or_zero` surfaces values that cannot be observed xG. Nothing here imputes, fills or averages a missing value.

```sql
BEGIN READ ONLY;
SET LOCAL default_transaction_read_only = on;
SET LOCAL statement_timeout = '5s';
SET LOCAL lock_timeout = '1s';

WITH comps(lid, start_date) AS (
  SELECT lid,
         CASE WHEN lid = ANY (ARRAY[1,4,5,6,10,19,29,32,36,37,960]::int[])
              THEN DATE '2022-01-01' ELSE DATE '2024-07-01' END
  FROM unnest(ARRAY[39,140,135,78,61,88,94,40,71,2,3,848,13,141,136,79,62,89,95,307,292,305,169,253,188,233,288,200,186,98,45,143,137,81,66,90,96,41,42,43,50,51,58,59,60,931,80,170,887,138,942,943,435,436,865,531,15,12,20,533,1,4,6,19,32,29,960,36,5,10,37]::int[]) AS lid
)
SELECT c.lid,
       count(f.fxid) AS settled_in_window,
       count(f.fxid) FILTER (WHERE f.xg_h IS NOT NULL AND f.xg_a IS NOT NULL) AS xg_present,
       count(f.fxid) FILTER (WHERE f.xg_h IS NOT NULL AND f.xg_a IS NOT NULL
                               AND (f.xg_h <= 0 OR f.xg_a <= 0)) AS xg_negative_or_zero,
       round(100.0 * count(f.fxid) FILTER (WHERE f.xg_h IS NOT NULL AND f.xg_a IS NOT NULL)
             / NULLIF(count(f.fxid), 0), 2) AS xg_pct
FROM comps c
LEFT JOIN public.fixtures f
       ON f.lid = c.lid
      AND (f.date)::date >= c.start_date
      AND (f.date)::date <= CURRENT_DATE
      AND f.status IN ('FT','AET','PEN')
GROUP BY c.lid
ORDER BY c.lid
LIMIT 100;

COMMIT;
```

## How to read the result

- Each of measurements 1-4 returns exactly 71 rows. If a run returns more, the id array was edited; stop. If it returns fewer, a `GROUP BY` or join defeated the left side; stop.
- The four numerics are measured only when Director runs them. In this repo they are **unverified**: no production connection exists.
- A high `ht_pct` or `xg_pct` does not make a missing value present, and a low one does not disqualify a fixture. Under `backfill-plan-v2.md`, absence is tagged, not rejected.
- Prediction completeness has no repo baseline. A competition in `NO_PREDICT_COMPS` is expected to have few or no predictions by policy, not by failure.

## What is measured vs unverified

| Item | Status |
|---|---|
| 71 ids, order, distinctness | Measured in repo (`index.html:20347`) |
| Window starts (clubs / NT) | Measured in repo (`release/xr/XR-BACKTEST.md:3`) |
| Settled status codes | Measured in repo (`index.html:4249`) |
| Fixture/prediction column names | Measured in repo (select lists and schema) |
| Settled fixture counts per competition | **Unverified** until executed |
| Prediction completeness per competition | **Unverified** until executed |
| Half-time availability rate | **Unverified** until executed |
| xG availability rate | **Unverified** until executed |
| Provider's own fixture counts (the coverage denominator) | **Not in repo**; Director must supply or compare separately |
