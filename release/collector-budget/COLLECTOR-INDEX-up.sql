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
-- SAME-SEASON TIES, stated exactly. The shipped query orders by season alone, and several pending
-- rows usually share the newest season, so which lid it returns is arbitrary among those rows and may
-- change with the plan. That is harmless for the backfill loop because the returned row leaves the
-- predicate once its injuries are written, but it is not a deterministic choice and this index does
-- not pretend otherwise. The index does make a deterministic choice cheap: ORDER BY season DESC, lid
-- is fully served by this index, index-only, with no sort, so a caller that needs a stable row can
-- add the tiebreaker at no cost. Both plans are measured in work/p0-integration/pg-collector-index.mjs.
--
-- GENERIC-PLAN LIMITATION, stated exactly. A custom plan with provider='af' uses this index. A forced
-- generic plan for PREPARE ... WHERE provider=$1 does not, because the planner cannot prove the
-- provider literal and the partial predicate cannot be implied. That is a planner property of partial
-- indexes, not a defect here; the same measurement is recorded in the harness.
--
-- NOT CONCURRENTLY. CREATE INDEX CONCURRENTLY cannot run inside a transaction block. A plain build
-- takes a SHARE lock that blocks writes only for the brief build and cannot leave an INVALID index
-- behind. If a separately authorized apply chooses an online build, use the CONCURRENTLY spelling as
-- its own statement outside any transaction (and the matching concurrent DROP for rollback); never
-- wrap CONCURRENTLY in begin/commit.
--
-- No data, timeout, statistics or grant change. Independently reversible. The guard and verify blocks
-- inspect catalogue state only: the guard refuses to proceed over an index of this name that is not
-- this index, and the verify block proves what was installed (keys, order, predicate, table, owner,
-- validity, and that no constraint depends on it) instead of assuming it.

do $guard$
declare keys text[]; pred text; tbl text; owner text;
begin
  if to_regclass('public.fixtures_af_inj_pending_season_idx') is null then
    return;
  end if;
  select array_agg(a.attname || ':' || case when (i.indoption[k.ord - 1] & 1) = 1 then 'desc' else 'asc' end
                    order by k.ord),
         pg_get_expr(i.indpred, i.indrelid), i.indrelid::regclass::text,
         (select c.relowner::regrole::text from pg_class c where c.oid = i.indexrelid)
    into keys, pred, tbl, owner
    from pg_index i
    join unnest(i.indkey) with ordinality k(attnum, ord) on true
    join pg_attribute a on a.attrelid = i.indrelid and a.attnum = k.attnum
   where i.indexrelid = 'public.fixtures_af_inj_pending_season_idx'::regclass
   group by i.indpred, i.indrelid, i.indexrelid;
  if keys is distinct from array['season:desc', 'lid:asc']
     or tbl is distinct from 'fixtures'
     or replace(replace(replace(lower(pred), ' ', ''), '(', ''), ')', '')
        is distinct from 'provider=''af''::textandinj_hisnullandseasonisnotnull' then
    raise exception 'public.fixtures_af_inj_pending_season_idx exists but is not the collector index (keys=%, table=%, pred=%)',
      keys, tbl, pred;
  end if;
end $guard$;

create index if not exists fixtures_af_inj_pending_season_idx
  on public.fixtures (season desc, lid)
  where provider = 'af'
    and inj_h is null
    and season is not null;

do $verify$
declare keys text[]; pred text; tbl text; r record; dups int;
begin
  select array_agg(a.attname || ':' || case when (i.indoption[k.ord - 1] & 1) = 1 then 'desc' else 'asc' end
                    order by k.ord),
         pg_get_expr(i.indpred, i.indrelid), i.indrelid::regclass::text
    into keys, pred, tbl
    from pg_index i
    join unnest(i.indkey) with ordinality k(attnum, ord) on true
    join pg_attribute a on a.attrelid = i.indrelid and a.attnum = k.attnum
   where i.indexrelid = 'public.fixtures_af_inj_pending_season_idx'::regclass
   group by i.indpred, i.indrelid, i.indexrelid;
  if keys is null then
    raise exception 'the collector index was not created';
  end if;
  if keys is distinct from array['season:desc', 'lid:asc'] then
    raise exception 'collector index keys are %, expected (season DESC, lid ASC)', keys;
  end if;
  if tbl is distinct from 'fixtures' then
    raise exception 'collector index is on % instead of fixtures', tbl;
  end if;
  if replace(replace(replace(lower(pred), ' ', ''), '(', ''), ')', '')
     is distinct from 'provider=''af''::textandinj_hisnullandseasonisnotnull' then
    raise exception 'collector index predicate is %, not the collector predicate', pred;
  end if;
  select c.relkind, i.indisvalid, i.indisready, i.indisunique, i.indisprimary,
         pg_get_expr(i.indpred, i.indrelid) is not null as partial,
         c.relowner = (select t.relowner from pg_class t where t.oid = 'public.fixtures'::regclass) as owner_matches
    into r
    from pg_index i join pg_class c on c.oid = i.indexrelid
   where i.indexrelid = 'public.fixtures_af_inj_pending_season_idx'::regclass;
  if r.relkind <> 'i' or not r.indisvalid or not r.indisready
     or r.indisunique or r.indisprimary or not r.partial or not r.owner_matches then
    raise exception 'collector index catalogue state is wrong (kind=%, valid=%, ready=%, unique=%, primary=%, partial=%, owner_matches=%)',
      r.relkind, r.indisvalid, r.indisready, r.indisunique, r.indisprimary, r.partial, r.owner_matches;
  end if;
  if exists(select 1 from pg_constraint where conindid = 'public.fixtures_af_inj_pending_season_idx'::regclass) then
    raise exception 'a constraint depends on the collector index; it is not a standalone index';
  end if;
  select count(*) into dups from pg_index i
   where i.indrelid = 'public.fixtures'::regclass
     and pg_get_expr(i.indpred, i.indrelid) is not null
     and i.indkey::text = (select j.indkey::text from pg_index j
                            where j.indexrelid = 'public.fixtures_af_inj_pending_season_idx'::regclass)
     and pg_get_expr(i.indpred, i.indrelid) = (select pg_get_expr(j.indpred, j.indrelid) from pg_index j
                            where j.indexrelid = 'public.fixtures_af_inj_pending_season_idx'::regclass);
  if dups <> 1 then
    raise exception 'expected exactly one index with this key and predicate on fixtures, found %', dups;
  end if;
end $verify$;
