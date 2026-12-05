-- PRODUCTION. Removes the collector's partial index fixtures_af_inj_pending_season_idx.
-- One statement, independently runnable, no data change. If the index was built CONCURRENTLY,
-- replace this with: drop index concurrently if exists public.fixtures_af_inj_pending_season_idx;
-- (outside any transaction block).
drop index if exists public.fixtures_af_inj_pending_season_idx;
