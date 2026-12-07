-- PREREQ-down.sql — NON-DESTRUCTIVE rollback of PREREQ-up.sql (BUILD370 staging prerequisite).
-- SQL TEXT ONLY: not executed by this repository; rollback requires the Director's explicit authorization.
--
-- Drops exactly the five objects PREREQ-up.sql created, in reverse dependency order, with IF EXISTS
-- guards and NO CASCADE:
--   public.matchmind_publisher_v1()      (created by PREREQ-up.sql, PROPOSAL-up.sql lines 501-503)
--   mm_fixture_delivery.publisher_scope() (lines 497-500)
--   public.matchmind_history_v1(date,bigint) (line 492)
--   mm_fixture_delivery.history(date,bigint) (lines 467-491)
--   mm_fixture_delivery.league_label(text,text,bigint) (lines 407-411, 456)
-- The wrappers are dropped before the private functions they call, so no CASCADE is needed.
--
-- It does NOT touch any pre-existing staging object: mm_fixture_delivery.editions, materialize(),
-- display(text), the other baseline functions, the mm_display_reader / mm_display_materializer
-- roles, or any grant or policy. The function ACLs vanish with the functions. The temporary
-- CREATE grants and any installer-created role memberships were already handed back by
-- PREREQ-up.sql's own S1 cleanup block; this file grants nothing and alters no role.
--
-- Guards: IF EXISTS makes a double-run a verified no-op. NO CASCADE means an unexpected dependency
-- (for example a later migration whose body references history()) is a hard blocker, never a
-- silent removal.
--
-- Rollback semantics note: if HISTORY-PREDICTION-FIRST-up.sql was applied after PREREQ-up.sql and
-- only the optimisation should be undone, run HISTORY-PREDICTION-FIRST-down.sql instead — it
-- restores the exact plain-join body and keeps the prerequisite objects. PREREQ-down.sql removes
-- the prerequisite objects entirely, whatever body history() carries at that point.
-- [CORRECTION C3] Marker-gated. The delivered file used DROP FUNCTION IF EXISTS, which also deleted
-- a pre-existing look-alike object. This version drops an object only when it carries the marker
-- written by PREREQ-up.corrected.sql, and refuses (changing nothing) if any present object lacks it.
begin;
do $$declare s text;
 sigs text[]:=array['mm_fixture_delivery.league_label(text,text,bigint)','mm_fixture_delivery.history(date,bigint)','public.matchmind_history_v1(date,bigint)','mm_fixture_delivery.publisher_scope()','public.matchmind_publisher_v1()'];
begin
 foreach s in array sigs loop
  if to_regprocedure(s) is not null and coalesce(obj_description(to_regprocedure(s),'pg_proc'),'')<>'matchmind-build370-prereq' then
   raise exception 'PREREQ-down refused: % exists without the build370 prerequisite marker. Nothing was dropped',s;
  end if;
 end loop;
 foreach s in array sigs loop
  if to_regprocedure(s) is not null then execute 'drop function '||s; end if;
 end loop;
end $$;
notify pgrst,'reload schema';
commit;
