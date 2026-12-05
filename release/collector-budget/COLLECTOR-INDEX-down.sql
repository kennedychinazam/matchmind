-- PRODUCTION. Removes the collector's partial index fixtures_af_inj_pending_season_idx.
-- No data change. If the index was built CONCURRENTLY, replace the drop with:
--   drop index concurrently if exists public.fixtures_af_inj_pending_season_idx;
-- outside any transaction block.
--
-- Exact ownership check before rollback: an index of this name is dropped only if it is this index
-- (same table, same key order, same partial predicate). A look-alike index created by someone else is
-- refused rather than dropped, and after the drop the catalogue is checked so rollback cannot report
-- success while something remains.

do $guard$
declare keys text[]; pred text; tbl text;
begin
  if to_regclass('public.fixtures_af_inj_pending_season_idx') is null then
    return;
  end if;
  select array_agg(a.attname || ':' || case when (i.indoption[k.ord - 1] & 1) = 1 then 'desc' else 'asc' end
                    order by k.ord),
         pg_get_expr(i.indpred, i.indrelid), i.indrelid::regclass::text
    into keys, pred, tbl
    from pg_index i
    join unnest(i.indkey) with ordinality k(attnum, ord) on true
    join pg_attribute a on a.attrelid = i.indrelid and a.attnum = k.attnum
   where i.indexrelid = 'public.fixtures_af_inj_pending_season_idx'::regclass
   group by i.indpred, i.indrelid, i.indexrelid;
  if keys is distinct from array['season:desc', 'lid:asc']
     or tbl is distinct from 'fixtures'
     or replace(replace(replace(lower(pred), ' ', ''), '(', ''), ')', '')
        is distinct from 'provider=''af''::textandinj_hisnullandseasonisnotnull' then
    raise exception 'refusing to drop public.fixtures_af_inj_pending_season_idx: it is not the collector index (keys=%, table=%, pred=%)',
      keys, tbl, pred;
  end if;
end $guard$;

drop index if exists public.fixtures_af_inj_pending_season_idx;

do $verify$
begin
  if to_regclass('public.fixtures_af_inj_pending_season_idx') is not null then
    raise exception 'rollback did not remove the collector index';
  end if;
  if to_regclass('public.fixtures') is null then
    raise exception 'rollback removed the fixtures table; it must only drop the index';
  end if;
end $verify$;
