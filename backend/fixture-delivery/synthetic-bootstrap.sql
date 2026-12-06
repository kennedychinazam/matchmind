-- Invented local fixtures only. Does NOT clone or attest production schema/data.
create role anon nologin;
create role authenticated nologin;
create role service_role nologin bypassrls;
create role authenticator login noinherit;
do $$begin execute format('alter role authenticator password %L',(select rolpassword from pg_authid where rolname='postgres'));end $$;
grant anon,authenticated,service_role to authenticator;
create schema auth;
create function auth.uid() returns uuid language sql stable as $$select nullif(current_setting('request.jwt.claims',true)::json->>'sub','')::uuid$$;
grant usage on schema public,auth to anon,authenticated,service_role;
grant execute on function auth.uid() to anon,authenticated,service_role;
-- fixtures.date is PostgreSQL DATE in production, observed 2026-12-06. It was declared text here,
-- and that single line made every local conclusion about (date)::date wrong: the cast is immutable
-- on DATE and folds to the bare column, while on text it is not immutable at all. Every seeded value
-- below is already ::text of a date, so the JSON shape served to clients is unchanged by the type.
create table public.fixtures(fxid bigint primary key,lid bigint not null,lname text not null,lcountry text not null,date date not null,time text,status text not null,elapsed int,home text not null,away text not null,gh int,ga int,ft_h int,ft_a int,ht_h int,ht_a int,updated_at text,provider text,provider_blob jsonb);
create table public.predictions(fxid bigint primary key,lid bigint,lname text,home text,away text,pick text,pick_prob numeric,market text,p_home numeric,p_draw numeric,p_away numeric,xg_home numeric,xg_away numeric,kickoff text,ktime text,made_at text,withheld_at text,final_pick text,build int);
create table public.shared_records(key text primary key,payload jsonb,build int,computed_at text);
create table public.daily_slips(day text,tier text,odds numeric,build int,step text,legs jsonb);
create table public.odds_snapshots(fxid bigint,prices jsonb);
create table public.injuries(fxid bigint,raw jsonb);
create table public.match_context(fxid bigint,raw jsonb);
create table public.predictions_retired(fxid bigint,raw jsonb);
create table public.match_analysis(fxid bigint,raw jsonb);
create table public.venues(fxid bigint,raw jsonb);
create view public.fixtures_lean with(security_invoker=true) as select fxid,lid,date,time,status,elapsed,home,away,gh,ga,ft_h,ft_a,ht_h,ht_a from public.fixtures;
create view public.competitions with(security_invoker=true) as select distinct lid,lname,lcountry from public.fixtures;
create view public.odds_latest as select * from public.odds_snapshots;
create view public.provider_alias as select * from public.fixtures;
create table public.app_state(user_id uuid primary key,fav_leagues jsonb not null default '[]',fav_teams jsonb not null default '[]',fav_matches jsonb not null default '[]',record jsonb not null default '[]',prefs jsonb not null default '{}',updated_at timestamptz);
alter table public.app_state enable row level security;
grant select,insert,update,delete on public.app_state to authenticated;
create policy owned on public.app_state for all to authenticated using(auth.uid()=user_id) with check(auth.uid()=user_id);
do $$declare n text;begin foreach n in array array['fixtures','predictions','daily_slips','shared_records','odds_snapshots','injuries','match_context','predictions_retired','match_analysis','venues'] loop
 execute format('alter table public.%I enable row level security',n);
 execute format('create policy existing_public_read on public.%I for select using(true)',n);
 execute format('grant select on public.%I to public,anon,authenticated',n);
 execute format('grant insert,update,delete on public.%I to authenticated',n);
 execute format('grant select,insert,update,delete on public.%I to service_role',n);
 execute format('create policy existing_publisher_write on public.%I for all to authenticated using(auth.uid()=''%s'') with check(auth.uid()=''%s'')',n,'33333333-3333-4333-8333-333333333333','33333333-3333-4333-8333-333333333333');
end loop;end $$;
grant select on public.fixtures_lean,public.competitions,public.odds_latest,public.provider_alias to public,anon,authenticated;
grant select(provider_blob) on public.fixtures to anon;
insert into public.fixtures
select 910000+n,1,'Synthetic League','Synthetic Country','2026-08-01','12:00','FT',null,'Synthetic Home '||n,'Synthetic Away '||n,1,0,1,0,null,null,'2026-08-01T14:00:00.000Z','synthetic',jsonb_build_object('private_raw_marker','RAW-PRIVATE-'||n) from generate_series(1,145)n;
insert into public.predictions select fxid,lid,lname,home,away,'1',.6,'Home',.6,.2,.2,1.5,.7,date::text,time,'2026-07-31T12:00:00.000Z',null,'1',355 from public.fixtures;
insert into public.fixtures values(910999,1,'Synthetic League','Synthetic Country',((now() at time zone 'UTC')::date+1),'12:00','NS',null,'Synthetic Upcoming Home','Synthetic Upcoming Away',null,null,null,null,null,null,to_char(now() at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),'synthetic','{"private_raw_marker":"RAW-UPCOMING"}');
insert into public.fixtures values(910998,1,'Synthetic League','Synthetic Country',((now() at time zone 'UTC')::date-5),'12:00','FT',null,'Synthetic Score-only Home','Synthetic Score-only Away',2,1,2,1,1,0,to_char(now() at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),'synthetic','{"private_raw_marker":"RAW-SCORE-ONLY"}');
insert into public.fixtures values(910997,1,'Synthetic League','Synthetic Country',((now() at time zone 'UTC')::date-20),'12:00','FT',null,'Synthetic Slip-only Home','Synthetic Slip-only Away',1,1,1,1,1,0,to_char(now() at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),'synthetic','{"private_raw_marker":"RAW-SLIP-ONLY"}');
insert into public.daily_slips values(((now() at time zone 'UTC')::date-10)::text,'synthetic',1.8,355,'published',jsonb_build_array(jsonb_build_object('fxid',910997,'d',((now() at time zone 'UTC')::date-20)::text,'t','12:00','h','Synthetic Slip-only Home','a','Synthetic Slip-only Away','code','1X','p',.8,'o',1.8,'market','Double Chance','lid',1,'tab','test','rank',1,'sel','Synthetic Home or Draw')));
insert into public.shared_records values('board',jsonb_build_object('v',1,'ahead',7,'builtAt',to_char(now() at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),'n',1,'notPassed',0,'noBars',0,'rows',jsonb_build_array(jsonb_build_object('f',910999,'l',1,'n','Synthetic League','d',((now() at time zone 'UTC')::date+1)::text,'t','12:00','h','Synthetic Upcoming Home','a','Synthetic Upcoming Away','p','1','q',.6,'m','Home','g',null,'z',false,'pw',.6,'pd',.2,'pq',.2,'xh',1.5,'xa',.7))),355,to_char(now() at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'));
insert into public.shared_records values('engine','{"v":1,"days":{},"total":145,"graded":145,"withheld":0,"excluded":0,"pending":0,"orphan":0,"off":0,"ungradeable":0,"voidLate":0}',355,to_char(now() at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'));
insert into public.odds_snapshots values(910999,'{"raw_private_odds_marker":1.75}');
insert into public.injuries values(910999,'{"private_marker":"injuries"}');
insert into public.match_context values(910999,'{"private_marker":"context"}');
insert into public.predictions_retired values(910999,'{"private_marker":"retired"}');
insert into public.match_analysis values(910999,'{"private_marker":"analysis"}');
insert into public.venues values(910999,'{"private_marker":"venue"}');
insert into public.app_state(user_id,fav_matches) values('11111111-1111-4111-8111-111111111111','["A-private"]'),('22222222-2222-4222-8222-222222222222','["B-private"]');
