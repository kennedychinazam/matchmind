-- PREREQ-up.sql — BUILD370 staging prerequisite (TRACK a groundwork). SQL TEXT ONLY:
-- not executed by this repository; installation requires the Director's explicit stage authorization.
--
-- Target: the verified staging baseline (PostgreSQL 17.11, project rdcbnvfnxenrpnnwxszs, inspected 2026-12-07):
-- the nine-function ecf001f-era mm_fixture_delivery interface. Staging lacks history(date,bigint), league_label,
-- publisher_scope, public.matchmind_history_v1 and public.matchmind_publisher_v1. This file adds exactly those,
-- assembled verbatim from the accepted install baseline backend/fixture-delivery/PROPOSAL-up.sql
-- (sha256 38a5eb804d2d447b...), in the ranges named per block below.
--
-- DECISIONS (see STAGING-PREREQ-NOTES.md):
-- 1. Publisher-authority RPC INCLUDED. index.html (canonical 1bc8e97) line 5424 calls
--    rpc('matchmind_publisher_v1') and gates the entire publishing code path on it; without the RPC the
--    staging page can never open the publish path. robot/publish.mjs calls only matchmind_fixture_access_v1
--    (present on staging); robot/session.mjs calls none of these RPCs.
-- 2. ONE grant narrowing: PROPOSAL-up.sql line 504
--    'grant delete on mm_fixture_delivery.editions to mm_display_materializer' is EXCLUDED. Its only consumer
--    is the rolling-window retention DELETE inside PROPOSAL-up's materialize() (lines 445-452). Staging runs
--    the ecf001f-era materialize(), which never deletes editions, and history() only reads editions as its
--    SECURITY DEFINER owner. Nothing in the combined application or accepted migrations needs DELETE here.
-- 3. The five function-creation statements use 'create or replace function' instead of the source's plain
--    'create function'. Definitions are byte-identical; precondition V1 proves all five objects absent on
--    staging, so CREATE OR REPLACE degenerates to CREATE and a re-run is a verified no-op (idempotency).
-- 4. The S1 guard blocks, temporary CREATE grants and the S1 cleanup block are the accepted bytes verbatim:
--    ownership transfer to mm_display_materializer / mm_display_reader needs SET+INHERIT on the installer
--    and CREATE on the schema, and the grants must not silently no-op (S1 lesson, source lines 8-35).
-- 5. RECOVERY-up objects, pg_cron, LOGOS columns and the capacity edits are NOT prerequisites and are absent.
--
-- One transaction. Re-run safety: CREATE OR REPLACE + idempotent ALTER OWNER/GRANT/REVOKE; the cleanup
-- postconditions abort rather than commit in a degraded state.
begin;

-- [CORRECTION C1] REFUSE, never replace. The delivered file used CREATE OR REPLACE with no in-file
-- precondition, so a pre-existing object of the same signature was silently overwritten. This guard
-- aborts before any privilege change if any of the five prerequisite objects already exists.
do $$declare s text;begin
 foreach s in array array['mm_fixture_delivery.league_label(text,text,bigint)','mm_fixture_delivery.history(date,bigint)','public.matchmind_history_v1(date,bigint)','mm_fixture_delivery.publisher_scope()','public.matchmind_publisher_v1()'] loop
  if to_regprocedure(s) is not null then
   raise exception 'PREREQ-up refused: % already exists (marker: %). Nothing was changed. Run the matching PREREQ-down only if this release installed it',s,coalesce(obj_description(to_regprocedure(s),'pg_proc'),'none');
  end if;
 end loop;
end $$;

-- [16-35] S1 guard, mm_display_reader (SET/INHERIT) — accepted bytes from PROPOSAL-up.sql
do $$begin
 if not pg_catalog.pg_has_role(current_user,'mm_display_reader','SET') then
  begin execute format('grant mm_display_reader to %I with set true',current_user);
  exception when insufficient_privilege then
   raise exception 'Installer % cannot take SET ROLE on mm_display_reader. A role administrator must run this migration',current_user;
  end;
  perform set_config('mm_fixture_delivery.set_reader','1',true);
 end if;
 -- SET ROLE alone is not enough. Transferring ownership checks SET-role ability, but every
 -- later GRANT and REVOKE on an object checks OWNERSHIP privileges, which means INHERIT.
 -- A NOINHERIT installer passes the test above, then every one of those statements emits
 -- `WARNING: no privileges could be revoked` and does nothing, and the migration COMMITS
 -- with the private functions still EXECUTE to PUBLIC. Measured: 10 warnings, a clean
 -- commit, and EXECUTE to PUBLIC left on raw_allowed, raw_expiry, display,
 -- publisher_allowed and materialize. Found by independent review; it is the same
 -- warning-not-error class as S2, on the revoke side.
 if not pg_catalog.pg_has_role(current_user,'mm_display_reader','USAGE') then
  raise exception 'Installer % cannot act as % because it is NOINHERIT. Ownership transfers would succeed and the grants that follow would silently do nothing. Run this migration as a role that inherits, or grant % to % with inherit true first',current_user,'mm_display_reader','mm_display_reader',current_user;
 end if;
end $$;

-- [353-372] S1 guard, mm_display_materializer (SET/INHERIT) — accepted bytes from PROPOSAL-up.sql
do $$begin
 if not pg_catalog.pg_has_role(current_user,'mm_display_materializer','SET') then
  begin execute format('grant mm_display_materializer to %I with set true',current_user);
  exception when insufficient_privilege then
   raise exception 'Installer % cannot take SET ROLE on mm_display_materializer. A role administrator must run this migration',current_user;
  end;
  perform set_config('mm_fixture_delivery.set_materializer','1',true);
 end if;
 -- SET ROLE alone is not enough. Transferring ownership checks SET-role ability, but every
 -- later GRANT and REVOKE on an object checks OWNERSHIP privileges, which means INHERIT.
 -- A NOINHERIT installer passes the test above, then every one of those statements emits
 -- `WARNING: no privileges could be revoked` and does nothing, and the migration COMMITS
 -- with the private functions still EXECUTE to PUBLIC. Measured: 10 warnings, a clean
 -- commit, and EXECUTE to PUBLIC left on raw_allowed, raw_expiry, display,
 -- publisher_allowed and materialize. Found by independent review; it is the same
 -- warning-not-error class as S2, on the revoke side.
 if not pg_catalog.pg_has_role(current_user,'mm_display_materializer','USAGE') then
  raise exception 'Installer % cannot act as % because it is NOINHERIT. Ownership transfers would succeed and the grants that follow would silently do nothing. Run this migration as a role that inherits, or grant % to % with inherit true first',current_user,'mm_display_materializer','mm_display_materializer',current_user;
 end if;
end $$;

-- [36-36] temporary CREATE grant, mm_display_reader — accepted bytes from PROPOSAL-up.sql
grant create on schema mm_fixture_delivery to mm_display_reader;

-- [373-373] temporary CREATE grant, mm_display_materializer — accepted bytes from PROPOSAL-up.sql
grant create on schema mm_fixture_delivery to mm_display_materializer;

-- [404-411] league_label (comment + definition) — accepted bytes from PROPOSAL-up.sql
-- League name: 30 production predictions have lname NULL. The rows are immutable and are not
-- edited; the name is resolved here, at projection time, from the prediction, then the fixture,
-- then any other fixture of the same competition, else the neutral label 'Competition'.
create or replace function mm_fixture_delivery.league_label(p_lname text,f_lname text,lid bigint) returns text language sql stable security definer set search_path=pg_catalog as $$
 select coalesce(nullif(btrim(p_lname),''),nullif(btrim(f_lname),''),
  (select f2.lname from public.fixtures f2 where f2.lid=league_label.lid and nullif(btrim(f2.lname),'') is not null order by f2.date::date desc nulls last,f2.fxid desc limit 1),
  'Competition')
$$;

-- [456-456] league_label ownership transfer — accepted bytes from PROPOSAL-up.sql
comment on function mm_fixture_delivery.league_label(text,text,bigint) is 'matchmind-build370-prereq';
alter function mm_fixture_delivery.league_label(text,text,bigint) owner to mm_display_materializer;

-- [461-490] history(date,bigint) (comment + definition) — accepted bytes from PROPOSAL-up.sql
-- HISTORY (B1 FIX, second half). Every prediction outside the edition's window, newest first, in
-- pages of at most 250 cards, keyed on (date,fxid) so a page boundary can neither repeat nor skip
-- a row. The window is taken from the CURRENT EDITION's day, not today's, so the edition plus the
-- history pages partition the prediction table exactly. The caller supplies only the cursor that
-- the previous page returned; no dates, ids, offsets or page sizes. Same envelope and closed card
-- shape as display('history'), so the client validates it with the same checks.
create or replace function mm_fixture_delivery.history(before_date date,before_fxid bigint) returns jsonb language plpgsql stable security definer set search_path=pg_catalog as $$
declare e record;d date;page jsonb;n integer;last_date date;last_fxid bigint;more boolean;
begin
 if (before_date is null)<>(before_fxid is null) then raise exception 'Incomplete history cursor' using errcode='22023';end if;
 select edition_id,as_of,expires_at,edition_day into e from mm_fixture_delivery.editions where as_of<=statement_timestamp() and expires_at>statement_timestamp() order by as_of desc,edition_id desc limit 1;
 if not found then raise exception 'Current presentation unavailable' using errcode='P0002';end if;
 d=e.edition_day;
 with rows as(
  select f.fxid,f.date::date as date,jsonb_build_object(
  'fxid',f.fxid,'lid',f.lid,'lname',left(mm_fixture_delivery.league_label(null,f.lname,f.lid),160),'lcountry',coalesce(f.lcountry,''),'date',f.date,'time',f.time,'status',f.status,'elapsed',f.elapsed,'home',f.home,'away',f.away,
  'gh',f.gh,'ga',f.ga,'ft_h',f.ft_h,'ft_a',f.ft_a,'ht_h',f.ht_h,'ht_a',f.ht_a,'updated_at',f.updated_at,'provider',f.provider,
  'prediction',case when p.fxid is null then 'null'::jsonb else jsonb_build_object('lid',p.lid,'lname',left(mm_fixture_delivery.league_label(p.lname,f.lname,coalesce(p.lid,f.lid)),160),'home',p.home,'away',p.away,'pick',p.pick,'pick_prob',p.pick_prob,'market',p.market,'p_home',p.p_home,'p_draw',p.p_draw,'p_away',p.p_away,'xg_home',p.xg_home,'xg_away',p.xg_away,'kickoff',p.kickoff,'ktime',p.ktime,'made_at',p.made_at,'withheld_at',p.withheld_at,'final_pick',p.final_pick,'build',p.build) end) as card
  from public.predictions p join public.fixtures f on f.fxid=p.fxid
  where not(f.date::date between d-6 and d+7)
   and(before_date is null or (f.date::date,f.fxid)<(before_date,before_fxid))
  order by f.date::date desc,f.fxid desc limit 251)
 select coalesce(jsonb_agg(card order by date desc,fxid desc) filter(where rn<=250),'[]'::jsonb),count(*) filter(where rn<=250),
        max(date) filter(where rn=250),max(fxid) filter(where rn=250),count(*)>250
   into page,n,last_date,last_fxid,more
   from(select *,row_number() over(order by date desc,fxid desc) rn from rows) r;
 return jsonb_build_object('version','matchmind-display/1','edition_id',e.edition_id,'as_of',e.as_of,'expires_at',e.expires_at,'screen','history',
  'cards',page,'board','null'::jsonb,'records','{"engine":null,"clv":null}'::jsonb,'slips','[]'::jsonb,
  'next',case when more then jsonb_build_object('date',last_date,'fxid',last_fxid) else 'null'::jsonb end);
end $$;

-- [491-491] history ownership transfer — accepted bytes from PROPOSAL-up.sql
comment on function mm_fixture_delivery.history(date,bigint) is 'matchmind-build370-prereq';
alter function mm_fixture_delivery.history(date,bigint) owner to mm_display_materializer;

-- [492-492] public.matchmind_history_v1 wrapper — accepted bytes from PROPOSAL-up.sql
create or replace function public.matchmind_history_v1(before_date date default null,before_fxid bigint default null) returns jsonb language sql stable security invoker set search_path=pg_catalog as $$select mm_fixture_delivery.history(before_date,before_fxid)$$;

-- [493-503] publisher authority (comment + publisher_scope + ownership + matchmind_publisher_v1) — accepted bytes from PROPOSAL-up.sql
-- PUBLISHER AUTHORITY (B2 FIX). The client no longer names a publisher email. It asks the server
-- whether the signed-in subject is an enrolled, enabled, unexpired 'publisher' principal. The
-- answer only switches on the client's publishing code paths; every write is still decided by the
-- database (materialize() checks publisher_allowed(), and the source write policies are unchanged).
create or replace function mm_fixture_delivery.publisher_scope() returns boolean language sql stable security definer set search_path=pg_catalog as $$
 select exists(select 1 from mm_fixture_delivery.principals where user_id=mm_fixture_delivery.request_uid() and scope='publisher' and enabled and approved_until>statement_timestamp())
$$;
comment on function mm_fixture_delivery.publisher_scope() is 'matchmind-build370-prereq';
alter function mm_fixture_delivery.publisher_scope() owner to mm_display_reader;
create or replace function public.matchmind_publisher_v1() returns jsonb language sql stable security invoker set search_path=pg_catalog as $$
 select jsonb_build_object('version','matchmind-publisher/1','publisher',mm_fixture_delivery.publisher_scope())
$$;

-- [505-509] grants (505-509; 504 deliberately excluded, see header) — accepted bytes from PROPOSAL-up.sql
revoke all on function mm_fixture_delivery.league_label(text,text,bigint),mm_fixture_delivery.history(date,bigint),mm_fixture_delivery.publisher_scope() from public,anon,authenticated;
revoke all on function public.matchmind_history_v1(date,bigint),public.matchmind_publisher_v1() from public,anon,authenticated;
grant execute on function mm_fixture_delivery.league_label(text,text,bigint) to mm_display_materializer;
grant execute on function mm_fixture_delivery.history(date,bigint),public.matchmind_history_v1(date,bigint) to anon,authenticated;
grant execute on function mm_fixture_delivery.publisher_scope(),public.matchmind_publisher_v1() to authenticated;

-- [550-598] S1 cleanup (temporary privileges handed back + postconditions) — accepted bytes from PROPOSAL-up.sql
-- S1 CLEANUP. Hand back exactly what was taken, before this transaction commits.
-- CREATE on the private schema is removed from both owner roles: they are created by this
-- migration and had none before it, so this restores them to no-CREATE. The installer's
-- SET-role membership is revoked ONLY when this migration added it, and only the SET option
-- is dropped, so an administratively granted membership that was already there is untouched.
-- Note for the reviewer, stated rather than implied: the installer keeps ADMIN on roles it
-- created and could grant itself SET again at will. This is least-privilege hygiene, not a
-- security boundary against whoever already holds the installing role.
revoke create on schema mm_fixture_delivery from mm_display_reader, mm_display_materializer;
do $$begin
 -- Revoke the WHOLE membership this migration created, identified by its grantor, not merely
 -- its SET option. Dropping only SET leaves an empty edge behind, and the edge also carries
 -- an INHERIT option that would hand the installer the owner role's privileges outright.
 -- GRANTED BY current_user names our edge exactly, so the administratively granted edge that
 -- the platform created alongside it is left as it was.
 if current_setting('mm_fixture_delivery.set_reader',true)='1' then
  execute format('revoke mm_display_reader from %I granted by %I',current_user,current_user);
 end if;
 if current_setting('mm_fixture_delivery.set_materializer',true)='1' then
  execute format('revoke mm_display_materializer from %I granted by %I',current_user,current_user);
 end if;
 -- The guard must name the edge THIS script could have created: granted by the installer
 -- AND held by the installer. Without the member test it also fires on an unrelated
 -- membership the installer granted to someone else - say an audit role - and then
 -- accuses this script of leaking a membership it never made. Reproduced in review:
 -- `grant mm_display_reader to <other>` by the installer aborted the revert.
 if exists(select 1 from pg_catalog.pg_auth_members a
           join pg_catalog.pg_roles r on r.oid=a.roleid
           join pg_catalog.pg_roles g on g.oid=a.grantor
           join pg_catalog.pg_roles m on m.oid=a.member
           where r.rolname in ('mm_display_reader','mm_display_materializer')
             and g.rolname=current_user and m.rolname=current_user) then
  raise exception 'An installer-created membership on an owner role was left behind';
 end if;
 -- POSTCONDITION, not a precondition: whatever the installer's privilege shape, no function in
 -- the private schema may be left EXECUTE to PUBLIC. This kills the whole silent-no-op class
 -- rather than the one cause above, because a GRANT or REVOKE that is refused for lack of
 -- privilege is a WARNING, which ON_ERROR_STOP does not catch.
 if exists(select 1 from pg_catalog.pg_proc p
           join pg_catalog.pg_namespace n on n.oid=p.pronamespace
           cross join lateral aclexplode(coalesce(p.proacl,acldefault('f',p.proowner))) a
           where n.nspname='mm_fixture_delivery' and a.grantee=0 and a.privilege_type='EXECUTE') then
  raise exception 'A private function is still EXECUTE to PUBLIC: a grant or revoke in this migration silently did nothing';
 end if;
 if pg_catalog.has_schema_privilege('mm_display_reader','mm_fixture_delivery','CREATE')
  or pg_catalog.has_schema_privilege('mm_display_materializer','mm_fixture_delivery','CREATE') then
  raise exception 'Temporary CREATE on the private schema was not given back';
 end if;
end $$;

-- [CORRECTION C2] marker so PREREQ-down drops only what this file created. Comments on the three
-- private functions sit before their ownership transfer: after it the installer is not the owner.
comment on function public.matchmind_history_v1(date,bigint) is 'matchmind-build370-prereq';
comment on function public.matchmind_publisher_v1() is 'matchmind-build370-prereq';

-- [599-599] PostgREST schema reload — accepted bytes from PROPOSAL-up.sql
notify pgrst,'reload schema';

commit;
