-- PRODUCTION. Build 369: one partial index for the collector's injuries backfill.
-- Serves the refresh-af backfill loop (release/odds-display/refresh-af/refresh-af-af46-source.ts ~2813):
--
--   SELECT lid, season
--     FROM public.fixtures
--    WHERE provider = 'af'
--      AND inj_h IS NULL
--      AND season IS NOT NULL
--    ORDER BY season DESC
--    LIMIT 1;
--
-- The predicate is the query's WHERE clause verbatim, so the index holds only rows the query can
-- return. season DESC is the leading key, so the ORDER BY needs no sort and the LIMIT 1 is a bounded
-- descent; lid is the second key and the only other projected column, so the scan is index-only and
-- needs no heap fetch. Production size estimate (Build 368 baseline, 150,304 tuples): about 40 KB.
--
-- NOT CONCURRENTLY. This is one bounded statement and it is safe inside the release transaction
-- wrapper used by this directory; CREATE INDEX CONCURRENTLY cannot run inside a transaction block.
-- A plain build takes a SHARE lock that blocks writes only for the brief build, and it cannot leave
-- an INVALID index behind. If a separately authorized apply chooses an online build, use the
-- CONCURRENTLY spelling as its own statement outside any transaction (and the matching concurrent
-- DROP for rollback); never wrap CONCURRENTLY in begin/commit.
--
-- No data, timeout, statistics or grant change. Independently reversible.
create index if not exists fixtures_af_inj_pending_season_idx
  on public.fixtures (season desc, lid)
  where provider = 'af'
    and inj_h is null
    and season is not null;
