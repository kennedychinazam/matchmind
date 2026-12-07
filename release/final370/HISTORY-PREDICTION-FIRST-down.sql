-- PRODUCTION (toqfdrcjzwnlydqekude). Reverses HISTORY-PREDICTION-FIRST-up.sql.
-- Replaces the LATERAL history join with the exact plain join the up file replaced, restoring the
-- prior function body byte-for-byte. Both select lists are named explicitly, so the down file
-- works whether the LOGOS projection is present or not. Ownership, SECURITY DEFINER, search_path
-- and grants are kept by CREATE OR REPLACE. One transaction. Each replaced text must occur once.
begin;
do $$
declare fn oid;def text;cnt int;plain_join text;lateral_logos text;lateral_plain text;
begin
 fn=to_regprocedure('mm_fixture_delivery.history(date,bigint)');
 if fn is null then raise exception 'history() missing';end if;
 def=pg_get_functiondef(fn);
 if position('join lateral(' in def)=0 then raise exception 'HISTORY-PREDICTION-FIRST-up.sql is not installed';end if;
 plain_join='from public.predictions p join public.fixtures f on f.fxid=p.fxid';
 lateral_logos='from public.predictions p join lateral(select fxid,lid,lname,lcountry,date,time,status,elapsed,home,away,gh,ga,ft_h,ft_a,ht_h,ht_a,updated_at,provider,home_logo,away_logo,llogo from public.fixtures where fxid=p.fxid offset 0) f on true';
 lateral_plain='from public.predictions p join lateral(select fxid,lid,lname,lcountry,date,time,status,elapsed,home,away,gh,ga,ft_h,ft_a,ht_h,ht_a,updated_at,provider from public.fixtures where fxid=p.fxid offset 0) f on true';
 if position(lateral_logos in def)>0 then
  cnt=(length(def)-length(replace(def,lateral_logos,'')))/length(lateral_logos);
  if cnt<>1 then raise exception 'Expected one logo LATERAL join, found %',cnt;end if;
  execute replace(def,lateral_logos,plain_join);
 elsif position(lateral_plain in def)>0 then
  cnt=(length(def)-length(replace(def,lateral_plain,'')))/length(lateral_plain);
  if cnt<>1 then raise exception 'Expected one plain LATERAL join, found %',cnt;end if;
  execute replace(def,lateral_plain,plain_join);
 else
  raise exception 'No LATERAL history join found';
 end if;
 if (select proowner::regrole::text from pg_proc where oid=fn)<>'mm_display_materializer' then raise exception 'history owner changed';end if;
 if (select prosecdef from pg_proc where oid=fn) is not true then raise exception 'history lost SECURITY DEFINER';end if;
 if (select proconfig from pg_proc where oid=fn) is distinct from array['search_path=pg_catalog'] then raise exception 'history search_path changed';end if;
end $$;
notify pgrst,'reload schema';
commit;
