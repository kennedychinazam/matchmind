-- PRODUCTION (toqfdrcjzwnlydqekude), after PROPOSAL-up.sql and LOGOS-up.sql.
-- Rewrites mm_fixture_delivery.history(date,bigint) so the immutable predictions table drives and
-- fixtures is a primary-key lookup per prediction. The shipped plain join lets the planner drive
-- backward from fixtures_date_idx instead; production's planner estimated a backward scan over
-- ~129,641 qualifying rows with a nested-loop prediction probe per row. The LATERAL subquery with
-- OFFSET 0 is not inlined, so the planner cannot pull the fixtures lookup up and re-drive the scan
-- from the date index. fixtures.fxid is the primary key (fixtures_pkey), so the lookup is a PK
-- probe, not a scan.
--
-- ORDER: after LOGOS-up.sql. LOGOS-up.sql rewrites the card projection to read f.home_logo,
-- f.away_logo and f.llogo, and grants those columns to mm_display_materializer. When that
-- projection is present this migration adds the three columns to the LATERAL select list, so the
-- rewritten projection still resolves. On a schema without the LOGOS projection (PROPOSAL-up.sql
-- alone) the select list omits them, so the same file is safe on both install paths. Selecting
-- them unconditionally would fail on a PROPOSAL-up.sql-only install, where the column grant does
-- not exist yet.
--
-- Rows, order, page bound, cursor, projection, edition binding, ownership, SECURITY DEFINER,
-- search_path and grants are unchanged. HISTORY-PREDICTION-FIRST-down.sql restores the exact
-- prior function body. One transaction. Each replaced text must occur exactly once.
begin;
do $$
declare fn oid;def text;cnt int;old_join text;new_join text;logos boolean;
begin
 fn=to_regprocedure('mm_fixture_delivery.history(date,bigint)');
 if fn is null then raise exception 'history() missing';end if;
 def=pg_get_functiondef(fn);
 if position('join lateral(' in def)>0 then raise exception 'HISTORY-PREDICTION-FIRST-up.sql is already installed';end if;
 old_join='from public.predictions p join public.fixtures f on f.fxid=p.fxid';
 cnt=(length(def)-length(replace(def,old_join,'')))/length(old_join);
 if cnt<>1 then raise exception 'Expected one history join, found %',cnt;end if;
 logos=position($x$'home_logo',nullif(f.home_logo,'')$x$ in def)>0;
 if logos then
  new_join='from public.predictions p join lateral(select fxid,lid,lname,lcountry,date,time,status,elapsed,home,away,gh,ga,ft_h,ft_a,ht_h,ht_a,updated_at,provider,home_logo,away_logo,llogo from public.fixtures where fxid=p.fxid offset 0) f on true';
 else
  new_join='from public.predictions p join lateral(select fxid,lid,lname,lcountry,date,time,status,elapsed,home,away,gh,ga,ft_h,ft_a,ht_h,ht_a,updated_at,provider from public.fixtures where fxid=p.fxid offset 0) f on true';
 end if;
 execute replace(def,old_join,new_join);
 if (select proowner::regrole::text from pg_proc where oid=fn)<>'mm_display_materializer' then raise exception 'history owner changed';end if;
 if (select prosecdef from pg_proc where oid=fn) is not true then raise exception 'history lost SECURITY DEFINER';end if;
 if (select proconfig from pg_proc where oid=fn) is distinct from array['search_path=pg_catalog'] then raise exception 'history search_path changed';end if;
end $$;
notify pgrst,'reload schema';
commit;
