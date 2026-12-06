-- LOCAL/STAGING ROLLBACK of RECONCILE-up.sql. One transaction.
--
-- Restores the exact prior definition of the owning contract. The prior body is the one in the
-- repository (backend/fixture-delivery/PROPOSAL-up.sql, mm_fixture_delivery.materialize(); the Lean and
-- odds releases, if present, are preserved because this reverses the one inserted block by exact text
-- and does not rewrite the rest of the body). The verbatim prior projection line is the anchor below;
-- reversing the insertion returns that line and everything around it byte-for-byte, verified in
-- work/p0-integration/pg-reconcile-integration.mjs by comparing prosrc before and after.
--
-- It also drops the two reconciliation functions and the one narrow read this release added
-- (SELECT (fxid) on public.predictions_retired and its read policy). It creates nothing, deletes no
-- data, changes no issued record and no edition. Refuses to run if the release is not installed.

begin;
do $$begin
 if to_regprocedure('mm_fixture_delivery.reconcile_or_fail(jsonb,jsonb,jsonb)') is null then
  raise exception 'RECONCILE-down.sql: RECONCILE-up.sql is not installed';
 end if;
 if position('mm_fixture_delivery.reconcile_or_fail(b,cards,issued)' in
            pg_get_functiondef('mm_fixture_delivery.materialize()'::regprocedure)) = 0 then
  raise exception 'RECONCILE-down.sql: materialize() does not carry the integration';
 end if;
end$$;

do $do$
declare def text; cnt int;
 anchor constant text=$a$select jsonb_build_object('key',key,'payload',payload,'build',build,'computed_at',computed_at) into rec_engine from public.shared_records where key='engine';$a$;
 inserted constant text=$i$
 declare issued jsonb;fxids bigint[];reconciled jsonb;
 begin
  select coalesce(array_agg(distinct (br->>'f')::bigint),'{}'::bigint[]) into fxids
    from jsonb_array_elements(case when jsonb_typeof(b)='object' then coalesce(b->'rows','[]'::jsonb) else '[]'::jsonb end) br;
  select jsonb_build_object(
   'authority',jsonb_build_object('format','matchmind-issued-inventory/1','role','mm_display_materializer'),
   'predictions',coalesce((select jsonb_agg(jsonb_build_object('fxid',p.fxid)) from public.predictions p where p.fxid=any(fxids)),'[]'::jsonb),
   'predictionsRetired',coalesce((select jsonb_agg(jsonb_build_object('fxid',p.fxid)) from public.predictions_retired p where p.fxid=any(fxids)),'[]'::jsonb),
   'leans',coalesce((select jsonb_agg(jsonb_build_object('fxid',l.fxid)) from public.lean_picks l where l.fxid=any(fxids)),'[]'::jsonb),
   'slips',case when cardinality(fxids)=0 then '[]'::jsonb else coalesce((
      select jsonb_agg(jsonb_build_object('legs',s.legs) order by s.c)
      from (
       select d.ctid as c,jsonb_agg(m.leg order by m.ord) as legs
       from public.daily_slips d
       cross join lateral jsonb_array_elements(
        case when jsonb_typeof(d.legs)='array' then d.legs else '[]'::jsonb end
       ) with ordinality as m(leg,ord)
       where case when jsonb_typeof(m.leg)='object'
                    and (m.leg->>'fxid') collate "C" ~ '^[0-9]+$'
                    and pg_input_is_valid(m.leg->>'fxid','bigint')
                  then (m.leg->>'fxid')::bigint=any(fxids)
                  else false end
       group by d.ctid
      ) s
     ),'[]'::jsonb) end) into issued;
  reconciled=mm_fixture_delivery.reconcile_or_fail(b,cards,issued);
  b=reconciled->'nextBoard';
 end;
 $i$;
begin
 def=pg_get_functiondef('mm_fixture_delivery.materialize()'::regprocedure);
 cnt=(length(def)-length(replace(def,inserted||anchor,'')))/length(inserted||anchor);
 if cnt<>1 then raise exception 'Expected exactly one reconciliation call, found %',cnt; end if;
 execute replace(def,inserted||anchor,anchor);
 if position('reconcile_or_fail' in pg_get_functiondef('mm_fixture_delivery.materialize()'::regprocedure))>0 then
  raise exception 'materialize() still references reconciliation';
 end if;
 if (select proowner::regrole::text from pg_proc where oid='mm_fixture_delivery.materialize()'::regprocedure)<>'mm_display_materializer' then
  raise exception 'materialize owner changed';
 end if;
end $do$;

drop function mm_fixture_delivery.reconcile_or_fail(jsonb, jsonb, jsonb);
drop function mm_fixture_delivery.reconcile_board(jsonb, jsonb, jsonb);

drop policy if exists mm_reconcile_retired_read on public.predictions_retired;
revoke select(fxid) on public.predictions_retired from mm_display_materializer;

-- The prior privilege state, asserted rather than assumed: after rollback the materializer has no
-- read of predictions_retired at all, no policy names this release, and it still cannot publish.
do $lp$
begin
  if has_column_privilege('mm_display_materializer','public.predictions_retired','fxid','SELECT') then
    raise exception 'rollback left the predictions_retired fxid read behind';
  end if;
  if has_table_privilege('mm_display_materializer','public.predictions_retired','SELECT') then
    raise exception 'rollback left a wider predictions_retired read behind';
  end if;
  if exists(select 1 from pg_policies where schemaname='public' and tablename='predictions_retired'
             and policyname='mm_reconcile_retired_read') then
    raise exception 'rollback left the read policy behind';
  end if;
end $lp$;

commit;
