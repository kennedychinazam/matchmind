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
 declare issued jsonb;reconciled jsonb;
 begin
  select jsonb_build_object('predictions',coalesce((select jsonb_agg(jsonb_build_object('fxid',p.fxid)) from public.predictions p),'[]'::jsonb),'predictionsRetired',coalesce((select jsonb_agg(jsonb_build_object('fxid',r.fxid)) from public.predictions_retired r),'[]'::jsonb),'leans',coalesce((select jsonb_agg(jsonb_build_object('fxid',l.fxid)) from public.lean_picks l),'[]'::jsonb),'slips',slips) into issued;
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

commit;
