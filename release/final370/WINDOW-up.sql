-- WINDOW-up.sql -- Build 370 window-bounded delivery contract, INCREMENTAL. STAGING rdcbnvfnxenrpnnwxszs ONLY.
-- SQL TEXT ONLY. Not applied anywhere by this repository.
-- No existing accepted incremental migration carries this contract: 'history_paged' exists only in
-- backend/fixture-delivery/PROPOSAL-up.sql (sha256 38a5eb80...). STAGING-358-incremental-up.sql moves
-- display() to rolling admission but keeps the all-prediction materialize() and adds no history_paged.
-- This file replaces exactly two bodies with the accepted PROPOSAL-up.sql bodies:
--   display(text)  = PROPOSAL-up.sql lines 206-231 verbatim (create -> create or replace)
--   materialize()  = PROPOSAL-up.sql lines 412-455 verbatim (create -> create or replace), EXCEPT the
--                    edition-pruning DELETE block (lines 446-453) which is OMITTED: it needs DELETE on
--                    editions, which PREREQ deliberately does not grant, and no edition is ever deleted here.
-- Requires: STAGING-358 bodies (display 0f85fe96b9ed5d269a886b5675516ea6, materialize 223529aa1b915e96426c26b1c4acb3ff;
-- Director-verified against live staging) and PREREQ-up.corrected.sql
-- (league_label with marker). Pattern and guards follow STAGING-358-incremental-up.sql (S1 SET, temporary
-- CREATE, postconditions). Owner, ACL, SECURITY DEFINER, volatility and search_path are unchanged.
-- Rollback: WINDOW-down.sql restores the STAGING-358 bodies byte-exactly.
begin;
create temp table mm_w_pre on commit drop as select p.oid::regprocedure::text fn,pg_get_userbyid(p.proowner) owner,p.prosecdef,p.provolatile,coalesce(p.proconfig::text,'') cfg,coalesce(p.proacl::text,'') acl,md5(p.prosrc) src
 from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='mm_fixture_delivery' or p.proname like 'matchmind\_%';
create temp table mm_w_data on commit drop as select (select count(*) from public.fixtures) fx,(select count(*) from public.predictions) pr,(select count(*) from mm_fixture_delivery.editions) ed,
 (select md5(coalesce(string_agg(p::text,'|' order by p.fxid),'')) from public.predictions p) pr_md5,(select md5(coalesce(string_agg(f::text,'|' order by f.fxid),'')) from public.fixtures f) fx_md5,
 (select md5(coalesce(string_agg(e::text,'|' order by e.edition_id),'')) from mm_fixture_delivery.editions e) ed_md5,(select md5(coalesce(string_agg(r::text,'|' order by r.user_id),'')) from mm_fixture_delivery.principals r) pc_md5;
do $$begin
 if (select src from mm_w_pre where fn='mm_fixture_delivery.display(text)') is distinct from '0f85fe96b9ed5d269a886b5675516ea6' then raise exception 'REFUSED: display() body is not the expected STAGING-358 body. Nothing changed';end if;
 if (select src from mm_w_pre where fn='mm_fixture_delivery.materialize()') is distinct from '223529aa1b915e96426c26b1c4acb3ff' then raise exception 'REFUSED: materialize() body is not the expected STAGING-358 body. Nothing changed';end if;
 if (select owner from mm_w_pre where fn='mm_fixture_delivery.display(text)')<>'mm_display_reader' or (select owner from mm_w_pre where fn='mm_fixture_delivery.materialize()')<>'mm_display_materializer' then raise exception 'REFUSED: owner differs';end if;
 if coalesce(obj_description(to_regprocedure('mm_fixture_delivery.league_label(text,text,bigint)'),'pg_proc'),'')<>'matchmind-build370-prereq' then raise exception 'REFUSED: PREREQ-up.corrected.sql is not installed (league_label with marker missing)';end if;
 if not pg_catalog.pg_has_role(current_user,'mm_display_reader','SET') then
  begin execute format('grant mm_display_reader to %I with set true, inherit false',current_user);
  exception when insufficient_privilege then raise exception 'REFUSED: % cannot take SET ROLE on mm_display_reader',current_user;end;
  perform set_config('mm_fixture_delivery.set_reader','1',true);
 end if;
 if not pg_catalog.pg_has_role(current_user,'mm_display_materializer','SET') then
  begin execute format('grant mm_display_materializer to %I with set true, inherit false',current_user);
  exception when insufficient_privilege then raise exception 'REFUSED: % cannot take SET ROLE on mm_display_materializer',current_user;end;
  perform set_config('mm_fixture_delivery.set_materializer','1',true);
 end if;
end $$;
grant create on schema mm_fixture_delivery to mm_display_reader, mm_display_materializer;
set local role mm_display_reader;
create or replace function mm_fixture_delivery.display(screen text) returns jsonb language plpgsql stable security definer set search_path=pg_catalog as $$
declare e mm_fixture_delivery.editions%rowtype;outp jsonb;screen_cards jsonb;day_utc date=(statement_timestamp() at time zone 'UTC')::date;
begin
 if screen not in ('scores','predictions','history','records','slips') or screen is null then raise exception 'Unsupported display screen' using errcode='22023';end if;
 -- ROLLING WINDOW. Admission is as_of/expires_at only: a calendar-date equality here made an
 -- edition published at 23:17 UTC inadmissible from the next midnight, so the feed went dark until
 -- the 05:17 run. edition_day remains created-day metadata and is deliberately not a filter.
 select * into e from mm_fixture_delivery.editions where as_of<=statement_timestamp() and expires_at>statement_timestamp() order by as_of desc,edition_id desc limit 1;
 if not found then raise exception 'Current presentation unavailable' using errcode='P0002';end if;
 -- Select only this fixed app screen's necessary membership; never caller dates/IDs/offsets.
 if screen='scores' then
  select coalesce(jsonb_agg(jsonb_set(c,'{prediction}','null'::jsonb) order by c->>'date',c->>'fxid'),'[]'::jsonb) into screen_cards from jsonb_array_elements(e.payload->'cards') c where(c->>'date')::date between day_utc-6 and day_utc+7;
 elsif screen='predictions' then
  select coalesce(jsonb_agg(c order by c->>'date',c->>'fxid'),'[]'::jsonb) into screen_cards from jsonb_array_elements(e.payload->'cards') c where(c->>'date')::date between day_utc-1 and day_utc+7 or exists(select 1 from jsonb_array_elements(e.payload->'board'->'rows') b where b->>'f'=c->>'fxid');
 elsif screen='history' then
  select coalesce(jsonb_agg(c order by c->>'date',c->>'fxid'),'[]'::jsonb) into screen_cards from jsonb_array_elements(e.payload->'cards') c where c->'prediction'<>'null'::jsonb or exists(select 1 from jsonb_array_elements(e.payload->'slips') s cross join lateral jsonb_array_elements(s->'legs') l where l->>'fxid'=c->>'fxid');
 else screen_cards='[]'::jsonb;end if;
 outp=jsonb_build_object('version','matchmind-display/1','edition_id',e.edition_id,'as_of',e.as_of,'expires_at',e.expires_at,'screen',screen,
 'cards',screen_cards,
 'board',case when screen='predictions' then e.payload->'board' else 'null'::jsonb end,
 'records',case when screen='records' then e.payload->'records' else '{"engine":null,"clv":null}'::jsonb end,
 'slips',case when screen='slips' then e.payload->'slips' else '[]'::jsonb end);
 -- The edition holds only the current window; the rest of the history is paged by matchmind_history_v1.
 if screen='history' then outp=outp||jsonb_build_object('history_paged',true);end if;
 return outp;
end $$;
reset role;
set local role mm_display_materializer;
create or replace function mm_fixture_delivery.materialize() returns jsonb language plpgsql volatile security definer set search_path=pg_catalog as $$
declare built jsonb;cards jsonb;b jsonb;rec_engine jsonb;rec_clv jsonb;slips jsonb;stamp timestamptz=statement_timestamp();day_utc date=(statement_timestamp() at time zone 'UTC')::date; eid uuid=gen_random_uuid();nc integer;np integer;nb bigint;undated integer;pruned integer;
begin
 if not mm_fixture_delivery.publisher_allowed() then raise exception 'Scoped publisher required' using errcode='42501';end if;
 select payload into b from public.shared_records where key='board';
 if b is null then raise exception 'Reviewed published board unavailable';end if;
 -- A prediction with no dated fixture belongs to neither the window nor the history read, so it
 -- would vanish. Refuse instead.
 select count(*) into undated from public.predictions p left join public.fixtures f on f.fxid=p.fxid where f.fxid is null or f.date is null;
 if undated>0 then raise exception 'Unaccounted immutable prediction inventory: % prediction(s) have no dated fixture',undated;end if;
 select coalesce(jsonb_agg(jsonb_build_object('day',day,'tier',tier,'odds',odds,'build',build,'step',step,'legs',legs) order by day,tier),'[]'::jsonb) into slips from public.daily_slips where day::date between day_utc-6 and day_utc;
 -- No LIMIT/OFFSET: the whole window is projected, then measured.
 select coalesce(jsonb_agg(jsonb_build_object(
  'fxid',f.fxid,'lid',f.lid,'lname',left(mm_fixture_delivery.league_label(null,f.lname,f.lid),160),'lcountry',coalesce(f.lcountry,''),'date',f.date,'time',f.time,'status',f.status,'elapsed',f.elapsed,'home',f.home,'away',f.away,
  'gh',f.gh,'ga',f.ga,'ft_h',f.ft_h,'ft_a',f.ft_a,'ht_h',f.ht_h,'ht_a',f.ht_a,'updated_at',f.updated_at,'provider',f.provider,
  'prediction',case when p.fxid is null then 'null'::jsonb else jsonb_build_object('lid',p.lid,'lname',left(mm_fixture_delivery.league_label(p.lname,f.lname,coalesce(p.lid,f.lid)),160),'home',p.home,'away',p.away,'pick',p.pick,'pick_prob',p.pick_prob,'market',p.market,'p_home',p.p_home,'p_draw',p.p_draw,'p_away',p.p_away,'xg_home',p.xg_home,'xg_away',p.xg_away,'kickoff',p.kickoff,'ktime',p.ktime,'made_at',p.made_at,'withheld_at',p.withheld_at,'final_pick',p.final_pick,'build',p.build) end) order by f.fxid),'[]'::jsonb),count(p.fxid) into cards,np from public.fixtures f left join public.predictions p on p.fxid=f.fxid
 -- The member set is built first and joined by key: an OR of per-row EXISTS here scans every
 -- fixture ever collected (measured: over 60 s on production).
 where f.fxid in(select w.fxid from public.fixtures w where w.date::date between day_utc-6 and day_utc+7
  union select (br->>'f')::bigint from jsonb_array_elements(b->'rows') br
  union select (leg->>'fxid')::bigint from jsonb_array_elements(slips) s cross join lateral jsonb_array_elements(s->'legs') leg);
 nc=jsonb_array_length(cards);
 if np<>(select count(*) from jsonb_array_elements(cards) c where c->'prediction'<>'null'::jsonb) then raise exception 'Unaccounted immutable prediction inventory';end if;
 if nc>1500 then raise exception 'Presentation window exceeds the 1500-card bound: % cards (% predictions). Nothing was written',nc,np using errcode='54000';end if;
 select jsonb_build_object('key',key,'payload',payload,'build',build,'computed_at',computed_at) into rec_engine from public.shared_records where key='engine';
 select jsonb_build_object('key',key,'payload',payload,'build',build,'computed_at',computed_at) into rec_clv from public.shared_records where key='clv';
 built=jsonb_build_object('cards',cards,'board',b,'records',jsonb_build_object('engine',rec_engine,'clv',rec_clv),'slips',slips);
 nb=octet_length(built::text);
 if nb>2097152 then raise exception 'Presentation window exceeds the 2 MiB bound: % bytes for % cards. Nothing was written',nb,nc using errcode='54000';end if;
 if not mm_fixture_delivery.payload_valid(built) then raise exception 'Incomplete or unsupported presentation inventory (% cards, % bytes)',nc,nb;end if;
 -- Expiry is a rolling 24 hours from as_of. The old least(...) clipped it to the next UTC
 -- midnight, which gave the 23:17 run a 43-minute edition. This sits exactly on the table's
 -- expires_at<=as_of+interval '24 hours' bound.
 insert into mm_fixture_delivery.editions values(eid,day_utc,stamp,stamp+interval '24 hours','existing-published-record-projection/2',nc,np,built);
 return jsonb_build_object('version','matchmind-display/1','edition_id',eid,'cards',nc,'predictions',np,'as_of',stamp);
end $$;
reset role;
revoke create on schema mm_fixture_delivery from mm_display_reader, mm_display_materializer;
do $$declare bad text;begin
 if current_setting('mm_fixture_delivery.set_reader',true)='1' then execute format('revoke mm_display_reader from %I granted by %I',current_user,current_user);end if;
 if current_setting('mm_fixture_delivery.set_materializer',true)='1' then execute format('revoke mm_display_materializer from %I granted by %I',current_user,current_user);end if;
 if exists(select 1 from pg_auth_members a join pg_roles r on r.oid=a.roleid join pg_roles g on g.oid=a.grantor join pg_roles m on m.oid=a.member where r.rolname in ('mm_display_reader','mm_display_materializer') and g.rolname=current_user and m.rolname=current_user) then raise exception 'POSTCONDITION FAILED: installer membership left behind';end if;
 if has_schema_privilege('mm_display_reader','mm_fixture_delivery','CREATE') or has_schema_privilege('mm_display_materializer','mm_fixture_delivery','CREATE') then raise exception 'POSTCONDITION FAILED: temporary CREATE not given back';end if;
 select string_agg(a.fn,', ') into bad from mm_w_pre a left join (select p.oid::regprocedure::text fn,pg_get_userbyid(p.proowner) owner,p.prosecdef,p.provolatile,coalesce(p.proconfig::text,'') cfg,coalesce(p.proacl::text,'') acl,md5(p.prosrc) src
  from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='mm_fixture_delivery' or p.proname like 'matchmind\_%') b on b.fn=a.fn
  where b.fn is null or b.owner<>a.owner or b.prosecdef<>a.prosecdef or b.provolatile<>a.provolatile or b.cfg<>a.cfg or b.acl<>a.acl
   or (a.fn not in ('mm_fixture_delivery.display(text)','mm_fixture_delivery.materialize()') and b.src<>a.src);
 if bad is not null then raise exception 'POSTCONDITION FAILED: %',bad;end if;
 if (select count(*) from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='mm_fixture_delivery' or p.proname like 'matchmind\_%')<>(select count(*) from mm_w_pre) then raise exception 'POSTCONDITION FAILED: function count changed';end if;
 if exists(select 1 from pg_proc p join pg_namespace n on n.oid=p.pronamespace cross join lateral aclexplode(coalesce(p.proacl,acldefault('f',p.proowner))) a where n.nspname='mm_fixture_delivery' and a.grantee=0 and a.privilege_type='EXECUTE') then raise exception 'POSTCONDITION FAILED: private function EXECUTE to PUBLIC';end if;
 if exists(select 1 from mm_w_data d where d.fx<>(select count(*) from public.fixtures) or d.pr<>(select count(*) from public.predictions) or d.ed<>(select count(*) from mm_fixture_delivery.editions)
  or d.pr_md5<>(select md5(coalesce(string_agg(p::text,'|' order by p.fxid),'')) from public.predictions p) or d.fx_md5<>(select md5(coalesce(string_agg(f::text,'|' order by f.fxid),'')) from public.fixtures f)
  or d.ed_md5<>(select md5(coalesce(string_agg(e::text,'|' order by e.edition_id),'')) from mm_fixture_delivery.editions e) or d.pc_md5<>(select md5(coalesce(string_agg(r::text,'|' order by r.user_id),'')) from mm_fixture_delivery.principals r)) then raise exception 'POSTCONDITION FAILED: data fingerprint changed';end if;
 if position('history_paged' in (select prosrc from pg_proc where oid='mm_fixture_delivery.display(text)'::regprocedure))=0 or position('delete from' in (select prosrc from pg_proc where oid='mm_fixture_delivery.materialize()'::regprocedure))>0 then raise exception 'POSTCONDITION FAILED: window bodies not installed as expected';end if;
end $$;
notify pgrst,'reload schema';
commit;
