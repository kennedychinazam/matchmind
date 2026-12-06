// Isolated local docker regression for the INTEGRATED fixture-delivery reconciliation.
//
// Local synthetic docker only (postgres:16.6). No hosted database, no network service, no volume,
// no production connection, no git command. One bounded run on a unique --rm container.
//
// It models the real owning contract: the base mm_fixture_delivery.materialize() is loaded verbatim
// from backend/fixture-delivery/PROPOSAL-up.sql, with schema_valid()/payload_valid() extracted from
// the same file and the reviewed CAPACITY bounds applied. The EFFECTIVE contract is then built by
// installing the shipped release/lean-tiers/LEAN-TIERS-up.sql and release/odds-display/
// ODDS-DISPLAY-up.sql over that body, and release/fixture-delivery/RECONCILE-up.sql on top of them,
// so the gate is proven against the body that actually runs, not the bare candidate body.
//
// Assertions (integrated path, not a standalone function call):
//   (a) the 723-row strict-invalid incident board publishes 721 OK / 2 quarantine / 0 review:
//       materialize() writes an edition whose board has 721 rows, the two stale fxids are gone,
//       the edition passes payload_valid(), and the source board/rules are unchanged;
//   (b) an issued row whose identity mismatches is kept, marked ISSUED-NEEDS-REVIEW, blocks the
//       edition (materialize raises, writes nothing) and the kept presentation still fails
//       payload_valid();
//   (c) absent-issued raises, and the integrated materialize() fails closed when the retired
//       inventory cannot be read;
//   (d) RECONCILE-down.sql restores the exact prior prosrc byte-for-byte, drops the reconcile
//       functions and the narrow retired read, and the restored prior function still parses and
//       publishes the already-pruned board.
//
// Prints TAP totals, enforces a real wall-clock deadline, exits nonzero on any failure.

import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import net from 'node:net';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, '..', '..');

// The worktree may not carry backend/. Resolve the canonical checkout from the .git pointer.
function resolveCanonicalRoot() {
  const pointer = path.join(REPO, '.git');
  if (!fs.existsSync(pointer) || !fs.statSync(pointer).isFile()) return null;
  const text = fs.readFileSync(pointer, 'utf8');
  const match = /^gitdir:\s*(.+)$/m.exec(text);
  if (!match) return null;
  return path.resolve(match[1].trim(), '..', '..', '..');
}

const CANONICAL = resolveCanonicalRoot();
const PROPOSAL_CANDIDATES = [
  path.join(REPO, 'backend', 'fixture-delivery', 'PROPOSAL-up.sql'),
  ...(CANONICAL ? [path.join(CANONICAL, 'backend', 'fixture-delivery', 'PROPOSAL-up.sql')] : []),
  'C:/Users/ZBOOK/Documents/Codex/2026-11-25/read-only-inspection-of-https-kennedychinazam/work/matchmind/backend/fixture-delivery/PROPOSAL-up.sql',
];
const PROPOSAL_PATH = PROPOSAL_CANDIDATES.find((candidate) => fs.existsSync(candidate)) || PROPOSAL_CANDIDATES[0];
const UP_PATH = path.join(REPO, 'release', 'fixture-delivery', 'RECONCILE-up.sql');
const DOWN_PATH = path.join(REPO, 'release', 'fixture-delivery', 'RECONCILE-down.sql');
const LEAN_UP_PATH = path.join(REPO, 'release', 'lean-tiers', 'LEAN-TIERS-up.sql');
const ODDS_UP_PATH = path.join(REPO, 'release', 'odds-display', 'ODDS-DISPLAY-up.sql');
const LOCK_ROOTS = [REPO, ...(CANONICAL && CANONICAL !== REPO ? [CANONICAL] : [])];
const DEADLINE_MS = 300000;
const EXPECTED_CHECKS = 47;
const STARTED = Date.now();
const remaining = () => DEADLINE_MS - (Date.now() - STARTED);

const tap = new Map();
let container = null;
let exitCode = 0;

function addTap(text) {
  if (!text) return;
  const re = /NOTICE:\s+ok (\d+) - (.+)/g;
  let m;
  while ((m = re.exec(text)) !== null) {
    const n = Number(m[1]);
    if (!tap.has(n)) tap.set(n, m[2].trim());
  }
}

function run(args, input) {
  const left = remaining();
  if (left <= 1000) return { status: null, stdout: '', stderr: 'DEADLINE-EXCEEDED' };
  return spawnSync('docker', args, {
    input,
    encoding: 'utf8',
    timeout: Math.min(left, 90000),
    maxBuffer: 64 * 1024 * 1024,
    windowsHide: true,
  });
}

function psqlArgs() {
  return ['exec', '-i', container, 'psql', '-U', 'p0i', '-d', 'p0i', '-X', '-v', 'ON_ERROR_STOP=1', '-f', '-'];
}

function psql(input) {
  return run(psqlArgs(), input);
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function freePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const port = server.address().port;
      server.close(() => resolve(port));
    });
  });
}

function extractFunction(source, name) {
  const start = source.indexOf(`create function mm_fixture_delivery.${name}(`);
  if (start < 0) throw new Error(`Cannot find ${name} in ${PROPOSAL_PATH}`);
  const end = source.indexOf('\nend $$;', start);
  if (end < 0) throw new Error(`Cannot find end of ${name} in ${PROPOSAL_PATH}`);
  return source.slice(start, end + '\nend $$;'.length);
}

function cleanup() {
  if (!container) return;
  const name = container;
  container = null;
  if (!/^mm-p0i-[0-9a-f]{8}$/.test(name)) return;
  try {
    spawnSync('docker', ['rm', '-f', name], { encoding: 'utf8', timeout: 20000, windowsHide: true });
  } catch { /* best effort; the container carries our unique owned name */ }
}

const TS = `(to_char(now() at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS"Z"'))`;
const TODAY = `to_char(current_date,'YYYY-MM-DD')`;

const bootstrapSql = String.raw`
create schema mm_fixture_delivery;
create schema mm_test;
create role mm_display_materializer nologin noinherit;
create role mm_display_reader nologin noinherit;
create role authenticated nologin;
create role anon nologin;
create role service_role nologin;
-- The shipped installers take SET/INHERIT membership for postgres. The container's superuser is p0i,
-- so the role they name is created here to keep their statements verbatim.
create role postgres nologin superuser;
create function mm_fixture_delivery.publisher_scope() returns boolean language sql stable as $fn$select true$fn$;
create function mm_fixture_delivery.raw_allowed() returns boolean language sql stable as $fn$select true$fn$;

create table public.fixtures(fxid bigint primary key, lid bigint not null, lname text not null,
  lcountry text not null, date text not null, time text, status text not null, elapsed int,
  home text not null, away text not null, gh int, ga int, ft_h int, ft_a int, ht_h int, ht_a int,
  updated_at text, provider text);
create table public.predictions(fxid bigint primary key, lid bigint, lname text, home text, away text,
  pick text, pick_prob numeric, market text, p_home numeric, p_draw numeric, p_away numeric,
  xg_home numeric, xg_away numeric, kickoff text, ktime text, made_at text, withheld_at text,
  final_pick text, build int);
create table public.predictions_retired(fxid bigint primary key);
create table public.daily_slips(day text, tier text, odds numeric, build int, step text, legs jsonb);
create table public.odds_snapshots(fxid bigint, prices jsonb, mins_to_kick int, h numeric, d numeric, a numeric,
  o15 numeric, u15 numeric, o25 numeric, u25 numeric, o35 numeric, u35 numeric, bttsy numeric,
  bttsn numeric, dc1x numeric, dc12 numeric, dcx2 numeric, dnbh numeric, dnba numeric);
alter table public.odds_snapshots enable row level security;
create table public.shared_records(key text primary key, payload jsonb, build int, computed_at text);
create table mm_fixture_delivery.editions(
  edition_id uuid primary key, edition_day date not null, as_of timestamptz not null,
  expires_at timestamptz not null, source_review text not null,
  expected_cards integer not null, expected_predictions integer not null, payload jsonb not null);
create table mm_test.tap(n serial primary key, name text not null);
create table mm_test.prior(src_md5 text, src text);
create table mm_test.saved(next_board jsonb);

create function mm_test.row(p_fxid bigint, p_home text, p_away text, p_date text, p_time text, p_pick text)
returns jsonb language sql immutable as $row$
select jsonb_build_object('f',p_fxid,'l',42,'n','Synthetic League','d',p_date,'t',p_time,
  'h',p_home,'a',p_away,'p',p_pick,
  'q',case when p_pick is null then null else 0.71 end,
  'm',case when p_pick is null then null else 'match_result' end,
  'g',null,'z',false,'pw',null,'pd',null,'pq',null,'xh',1.4,'xa',1.1)
$row$;

-- 721 current window fixtures, 428 further window fixtures, 3 boundary fixtures: 1152 cards in total.
insert into public.fixtures
select 2000000+i,42,'Synthetic League','XX',${TODAY},'19:45','NS',null,
  'Home '||i,'Away '||i,null,null,null,null,null,null,null,'synthetic'
from generate_series(0,720) i;
insert into public.fixtures
select 3000000+j,42,'Synthetic League','XX',${TODAY},'19:45','NS',null,
  'Window Home '||j,'Window Away '||j,null,null,null,null,null,null,null,'synthetic'
from generate_series(0,427) j;
insert into public.fixtures values
 (1637927,42,'Synthetic League','XX',to_char(current_date-1,'YYYY-MM-DD'),'19:45','NS',null,'Alpha FC','Beta FC',null,null,null,null,null,null,null,'synthetic'),
 (1638135,42,'Synthetic League','XX',to_char(current_date-2,'YYYY-MM-DD'),'20:00','NS',null,'Gamma Utd','Delta City',null,null,null,null,null,null,null,'synthetic'),
 (4000001,42,'Synthetic League','XX',to_char(current_date+2,'YYYY-MM-DD'),'20:00','NS',null,'Real Home','Real Away',null,null,null,null,null,null,null,'synthetic');

insert into public.predictions
select 2000000+i,42,'Synthetic League','Home '||i,'Away '||i,'Pick '||i,0.71,'match_result',
  0.5,0.3,0.2,1.4,1.1,${TODAY},'19:45',null,null,null,368
from generate_series(0,39) i;
insert into public.predictions_retired values (2100000),(2100001);
insert into public.daily_slips values
 (${TODAY},'Standard',3.2,368,'synthetic',jsonb_build_array(jsonb_build_object('fxid',2000150,'d',
   to_char(current_date,'YYYY-MM-DD'),'t','19:45','h','Home 150','a','Away 150','lid',42,'code','1',
   'p',0.7,'market','match_result','tab','test','rank',1,'sel','synthetic'))),
 (${TODAY},'Standard',2.4,368,'synthetic',jsonb_build_array(jsonb_build_object('fxid',2000151,'d',
   to_char(current_date,'YYYY-MM-DD'),'t','19:45','h','Home 151','a','Away 151','lid',42,'code','X',
   'p',0.6,'market','match_result','tab','test','rank',1,'sel','synthetic'))),
 (${TODAY},'Strong',1.9,368,'synthetic',jsonb_build_array(jsonb_build_object('fxid',2000152,'d',
   to_char(current_date,'YYYY-MM-DD'),'t','19:45','h','Home 152','a','Away 152','lid',42,'code','2',
   'p',0.65,'market','match_result','tab','test','rank',1,'sel','synthetic')));

-- The incident: 723 board rows. The two 1637xxx rows are identity-mismatched and have no issued
-- reference, so they are stale-unissued.
insert into public.shared_records(key,payload,build,computed_at)
select 'board',jsonb_build_object('v',1,'ahead',7,'builtAt',${TS},'n',count(*),
  'notPassed',4,'noBars',0,'rows',jsonb_agg(r order by ord)),368,${TS}
from (
  select 0 as ord, mm_test.row(2000000+i,'Home '||i,'Away '||i,to_char(current_date,'YYYY-MM-DD'),'19:45','Pick '||i) as r
  from generate_series(0,720) i
  union all select 1, mm_test.row(1637927,'Beta FC','Alpha FC',to_char(current_date-2,'YYYY-MM-DD'),'19:45','Pick 1637927')
  union all select 2, mm_test.row(1638135,'Delta City','Gamma Utd',to_char(current_date-3,'YYYY-MM-DD'),'18:00','Pick 1638135')
) s;
insert into public.shared_records values
 ('engine','{"v":1,"days":{},"total":0,"graded":0,"withheld":0,"excluded":0,"pending":0,"orphan":0,"off":0,"ungradeable":0,"voidLate":0}'::jsonb,368,${TS}),
 ('clv','{"v":1,"raw":null,"devig":null,"beat":0,"tie":0,"lost":0,"from":null,"to":null}'::jsonb,368,${TS});
create table mm_test.orig_board as select payload from public.shared_records where key='board';

create function mm_test.check(p_name text, p_ok boolean) returns void language plpgsql as $check$
begin
  if p_ok is null or not p_ok then raise exception 'FAILED: %', p_name; end if;
  insert into mm_test.tap(name) values (p_name);
  raise notice 'ok % - %', (select count(*) from mm_test.tap), p_name;
end $check$;

-- The owning contract's runtime dependencies, reduced to their observable contract.
create function mm_fixture_delivery.publisher_allowed() returns boolean language sql stable security definer
set search_path=pg_catalog as $fn$select true$fn$;
create function mm_fixture_delivery.league_label(p_lname text,f_lname text,lid bigint) returns text
language sql stable security definer set search_path=pg_catalog as $fn$
select coalesce(nullif(btrim(p_lname),''),nullif(btrim(f_lname),''),'Competition')$fn$;

grant usage on schema public, mm_fixture_delivery to mm_display_materializer;
grant select,insert,delete on mm_fixture_delivery.editions to mm_display_materializer;
alter table mm_fixture_delivery.editions enable row level security;
create policy materializer_editions on mm_fixture_delivery.editions for all to mm_display_materializer
  using(true) with check(true);
grant select on public.fixtures, public.predictions, public.shared_records, public.daily_slips
  to mm_display_materializer;
alter table public.fixtures enable row level security;
create policy materializer_read on public.fixtures for select to mm_display_materializer using(true);
alter table public.predictions enable row level security;
create policy materializer_read on public.predictions for select to mm_display_materializer using(true);
alter table public.shared_records enable row level security;
create policy materializer_read on public.shared_records for select to mm_display_materializer using(true);
alter table public.daily_slips enable row level security;
create policy materializer_read on public.daily_slips for select to mm_display_materializer using(true);
-- public.lean_picks and its materializer read are created by the real LEAN-TIERS-up.sql below.
-- Deliberately no grant and no policy on predictions_retired: RECONCILE-up.sql must add the narrow read.
alter table public.predictions_retired enable row level security;
`;

const assertionsSql = String.raw`
do $a$declare n int;begin
 perform mm_test.check('RECONCILE-up.sql integrated the gate into materialize()',
  position('mm_fixture_delivery.reconcile_or_fail(b,cards,issued)' in
    pg_get_functiondef('mm_fixture_delivery.materialize()'::regprocedure))>0
  and to_regprocedure('mm_fixture_delivery.reconcile_board(jsonb,jsonb,jsonb)') is not null
  and to_regprocedure('mm_fixture_delivery.reconcile_or_fail(jsonb,jsonb,jsonb)') is not null
  and (select proowner::regrole::text from pg_proc
       where oid='mm_fixture_delivery.materialize()'::regprocedure)='mm_display_materializer');
end$a$;

do $a$begin
 perform mm_test.check('reconcile functions are executable by the materializer, not PUBLIC',
  has_function_privilege('mm_display_materializer',
    'mm_fixture_delivery.reconcile_board(jsonb,jsonb,jsonb)','EXECUTE')
  and has_function_privilege('mm_display_materializer',
    'mm_fixture_delivery.reconcile_or_fail(jsonb,jsonb,jsonb)','EXECUTE')
  and not exists(select 1 from pg_proc p, aclexplode(coalesce(p.proacl,acldefault('f',p.proowner))) a
    where p.oid in ('mm_fixture_delivery.reconcile_board(jsonb,jsonb,jsonb)'::regprocedure,
                    'mm_fixture_delivery.reconcile_or_fail(jsonb,jsonb,jsonb)'::regprocedure)
      and a.grantee=0 and a.privilege_type='EXECUTE'));
end$a$;

do $a$declare c record; wide int:=0; begin
 for c in select a.attname from pg_attribute a
           where a.attrelid='public.predictions_retired'::regclass
             and a.attnum>0 and not a.attisdropped and a.attname<>'fxid' loop
  if has_column_privilege('mm_display_materializer','public.predictions_retired',c.attname,'SELECT') then wide:=wide+1; end if;
 end loop;
 perform mm_test.check('the retired read is least privilege: fxid only, no table-level SELECT',
  has_column_privilege('mm_display_materializer','public.predictions_retired','fxid','SELECT')
  and wide=0
  and not has_table_privilege('mm_display_materializer','public.predictions_retired','SELECT'));
end$a$;

do $a$begin perform mm_test.check('the retired read policy is one SELECT policy for the materializer',
  (select count(*)=1 from pg_policies where schemaname='public' and tablename='predictions_retired'
     and policyname='mm_reconcile_retired_read' and cmd='SELECT'
     and roles=array['mm_display_materializer']::name[])); end$a$;

do $a$begin perform mm_fixture_delivery.materialize();
 perform mm_test.check('materialize() publishes the incident board without raising', true); end$a$;

do $a$begin perform mm_test.check('materialize wrote exactly one edition',
  (select count(*)=1 from mm_fixture_delivery.editions)); end$a$;

do $a$begin perform mm_test.check('edition board holds 721 rows and n=721',
  (select (payload->'board'->>'n')::int=721
     and jsonb_array_length(payload->'board'->'rows')=721
   from mm_fixture_delivery.editions)); end$a$;

do $a$begin perform mm_test.check('the two stale fxids are absent from the edition board',
  (select not exists(select 1 from jsonb_array_elements(payload->'board'->'rows') x
     where x->>'f' in ('1637927','1638135'))
   from mm_fixture_delivery.editions)); end$a$;

do $a$begin perform mm_test.check('the published edition passes payload_valid()',
  (select mm_fixture_delivery.payload_valid(payload) from mm_fixture_delivery.editions)); end$a$;

do $a$begin perform mm_test.check('issued tables and the stored board are unchanged',
  (select count(*)=1152 from public.fixtures) and (select count(*)=40 from public.predictions)
  and (select count(*)=2 from public.predictions_retired)
  and (select count(*)=5 from public.lean_picks)
  and (select sum(jsonb_array_length(legs))=3 from public.daily_slips)
  and (select (payload->>'n')::int=723 from public.shared_records where key='board')); end$a$;

do $a$declare r jsonb; cards jsonb; begin
 select payload->'cards' into cards from mm_fixture_delivery.editions;
 select mm_fixture_delivery.reconcile_board((select payload from public.shared_records where key='board'),
   cards, mm_test.issued()) into r;
 perform mm_test.check('classifier summary is 721 OK / 2 quarantine / 0 issued-review',
  (r->'summary'->>'boardRows')::int=723 and (r->'summary'->>'ok')::int=721
  and (r->'summary'->>'quarantined')::int=2 and (r->'summary'->>'issuedReview')::int=0
  and (r->'summary'->>'nextBoardRows')::int=721 and r->'summary'->>'blocked' is null);
 insert into mm_test.saved(next_board) values (r->'nextBoard');
end$a$;

do $a$declare r jsonb; d text; n int:=0; bad int:=0; begin
 select mm_fixture_delivery.reconcile_board((select payload from public.shared_records where key='board'),
   (select payload->'cards' from mm_fixture_delivery.editions), mm_test.issued()) into r;
 for d in select value from jsonb_array_elements_text(r->'diagnostics') loop
  n:=n+1;
  if not (d like 'STALE-UNISSUED-QUARANTINE fxid=%' and d like '%refs=predictions:0 retired:0 leans:0 slips:0%'
      and d like '%action=quarantine-stale-unissued%') then bad:=bad+1; end if;
 end loop;
 perform mm_test.check('diagnostics name both stale fxids with zero issued references', n=2 and bad=0);
end$a$;

do $a$declare r jsonb; r2 jsonb; begin
 select mm_fixture_delivery.reconcile_board((select payload from public.shared_records where key='board'),
   (select payload->'cards' from mm_fixture_delivery.editions), mm_test.issued()) into r;
 r2 := mm_fixture_delivery.reconcile_board(r->'nextBoard',
   (select payload->'cards' from mm_fixture_delivery.editions), mm_test.issued());
 perform mm_test.check('reconciling the pruned board again quarantines nothing',
  (r2->'summary'->>'quarantined')::int=0 and (r2->'summary'->>'issuedReview')::int=0
  and (r2->'summary'->>'nextBoardRows')::int=721);
end$a$;

do $a$declare r jsonb; card jsonb; cb jsonb; begin
 update public.shared_records set payload=jsonb_build_object('v',1,'ahead',7,'builtAt',${TS},
  'n',1,'notPassed',0,'noBars',0,'rows',jsonb_build_array(
    mm_test.row(2000000,'Away 0','Home 0',to_char(current_date,'YYYY-MM-DD'),'19:45','Pick 0')))
  where key='board';
 select c.value into card from jsonb_array_elements(
   (select payload->'cards' from mm_fixture_delivery.editions)) c where c.value->>'fxid'='2000000';
 select payload into cb from public.shared_records where key='board';
 r := mm_fixture_delivery.reconcile_board(cb, jsonb_build_array(card), mm_test.issued());
 perform mm_test.check('issued identity mismatch is ISSUED-NEEDS-REVIEW: kept and blocked',
  (r->'summary'->>'ok')::int=0 and (r->'summary'->>'quarantined')::int=0
  and (r->'summary'->>'issuedReview')::int=1
  and r->'summary'->>'blocked'='ISSUED-REVIEW-REQUIRED'
  and jsonb_array_length(r->'nextBoard'->'rows')=1
  and r->'nextBoard'->'rows'->0->>'f'='2000000');
 perform mm_test.check('issued conflict diagnostic names refs and the review action',
  exists(select 1 from jsonb_array_elements_text(r->'diagnostics') d
   where d like 'ISSUED-NEEDS-REVIEW fxid=2000000%'
     and d like '%refs=predictions:1 retired:0 leans:0 slips:%'
     and d like '%action=keep-and-review-issued%' and d like '%HOME-AWAY-SWAPPED%'));
 perform mm_test.check('the kept issued presentation still fails payload_valid()',
  not mm_fixture_delivery.payload_valid((select payload from mm_fixture_delivery.editions)||
    jsonb_build_object('board', r->'nextBoard')));
end$a$;

do $a$declare caught boolean:=false; msg text; n int; begin
 select count(*) into n from mm_fixture_delivery.editions;
 begin perform mm_fixture_delivery.materialize(); exception when others then caught:=true; msg:=sqlerrm; end;
 perform mm_test.check('materialize() rejects the issued conflict and writes no edition',
  caught and msg like 'ISSUED-NEEDS-REVIEW:%' and (select count(*)=n from mm_fixture_delivery.editions));
 update public.shared_records set payload=(select payload from mm_test.orig_board) where key='board';
 perform mm_test.check('conflict run left the issued tables unchanged',
  (select count(*)=40 from public.predictions) and (select count(*)=2 from public.predictions_retired)
  and (select count(*)=5 from public.lean_picks)
  and (select sum(jsonb_array_length(legs))=3 from public.daily_slips)
  and (select (payload->>'n')::int=723 from public.shared_records where key='board'));
end$a$;

do $a$declare caught boolean:=false; msg text; begin
 begin perform mm_fixture_delivery.reconcile_or_fail(
   (select payload from public.shared_records where key='board'),
   (select payload->'cards' from mm_fixture_delivery.editions), null); exception when others then caught:=true; msg:=sqlerrm; end;
 perform mm_test.check('absent issued inventory fails closed (raises)',
  caught and msg like '%Issuance authority%');
end$a$;

do $a$declare caught boolean:=false; msg text; begin
 begin perform mm_fixture_delivery.reconcile_board('null'::jsonb,
   '[]'::jsonb, mm_test.issued()); exception when others then caught:=true; msg:=sqlerrm; end;
 declare r jsonb; begin
  r := mm_fixture_delivery.reconcile_board('null'::jsonb,'[]'::jsonb,mm_test.issued());
  perform mm_test.check('a legitimate null board is preserved, not emptied or refused',
   not caught and r->'nextBoard'='null'::jsonb and r->'summary'->>'skipped'='BOARD-NULL'
   and (r->'summary'->>'boardRows')::int=0 and r->'summary'->>'blocked' is null);
 end;
end$a$;

do $a$declare caught boolean:=false; msg text; begin
 begin perform mm_fixture_delivery.reconcile_board(null::jsonb,'[]'::jsonb,mm_test.issued());
  exception when others then caught:=true; msg:=sqlerrm; end;
 perform mm_test.check('a SQL NULL board is refused, never substituted with an empty board',
  caught and msg like '%missing board is not an empty board%');
end$a$;

do $a$declare caught boolean:=false; msg text; bad jsonb; begin
 bad := mm_test.issued() - 'authority';
 begin perform mm_fixture_delivery.reconcile_board(
   (select payload from public.shared_records where key='board'),
   (select payload->'cards' from mm_fixture_delivery.editions), bad); exception when others then caught:=true; msg:=sqlerrm; end;
 perform mm_test.check('a missing issuance authority is rejected, not read as zero references',
  caught and msg like '%Issuance authority missing%');
end$a$;

do $a$declare caught boolean:=false; msg text; bad jsonb; begin
 bad := jsonb_set(mm_test.issued(),'{authority}','{"format":"matchmind-issued-inventory/1"}'::jsonb);
 begin perform mm_fixture_delivery.reconcile_board(
   (select payload from public.shared_records where key='board'),
   (select payload->'cards' from mm_fixture_delivery.editions), bad); exception when others then caught:=true; msg:=sqlerrm; end;
 perform mm_test.check('an authority without a role is rejected',
  caught and msg like '%empty role%');
end$a$;

do $a$declare caught boolean:=false; msg text; bad jsonb; begin
 bad := jsonb_set(mm_test.issued(),'{predictions}','[{"fxid":"not-a-number"}]'::jsonb);
 begin perform mm_fixture_delivery.reconcile_board(
   (select payload from public.shared_records where key='board'),
   (select payload->'cards' from mm_fixture_delivery.editions), bad); exception when others then caught:=true; msg:=sqlerrm; end;
 perform mm_test.check('a malformed issued entry is rejected',
  caught and msg like '%issued entry without a numeric fxid%');
end$a$;

do $a$declare caught boolean:=false; msg text; bad jsonb; begin
 bad := jsonb_set(mm_test.issued(),'{slips}','[{"legs":[{"d":"x"}]}]'::jsonb);
 begin perform mm_fixture_delivery.reconcile_board(
   (select payload from public.shared_records where key='board'),
   (select payload->'cards' from mm_fixture_delivery.editions), bad); exception when others then caught:=true; msg:=sqlerrm; end;
 perform mm_test.check('a malformed slip leg is rejected',
  caught and msg like '%slip leg without a numeric fxid%');
end$a$;

-- Every historical reference for a board fixture is still found, even though collection is bounded by
-- the board: a retired prediction on a board fxid turns its quarantine into issued-review.
insert into public.predictions_retired values (1638135);
do $a$declare caught boolean:=false; msg text; n int; r jsonb; begin
 select count(*) into n from mm_fixture_delivery.editions;
 begin perform mm_fixture_delivery.materialize(); exception when others then caught:=true; msg:=sqlerrm; end;
 perform mm_test.check('bounded collection still finds a retired reference to a board fixture',
  caught and msg like 'ISSUED-NEEDS-REVIEW:%' and msg like '%fxid=1638135%'
  and msg like '%retired:1%' and (select count(*)=n from mm_fixture_delivery.editions));
end$a$;
delete from public.predictions_retired where fxid=1638135;

-- Collection is bounded: 20,000 issued rows that reference no board fixture change nothing.
insert into public.predictions_retired select 9000000+g from generate_series(0,19999) g;
do $a$declare n int; begin
 select count(*) into n from mm_fixture_delivery.editions;
 perform mm_fixture_delivery.materialize();
 perform mm_test.check('20,000 unrelated issued rows do not change the reconciled edition',
  (select count(*)=n+1 from mm_fixture_delivery.editions)
  and (select (payload->'board'->>'n')::int=721 and mm_fixture_delivery.payload_valid(payload)
        from mm_fixture_delivery.editions order by as_of desc limit 1));
end$a$;
delete from public.predictions_retired where fxid>=9000000;

do $a$begin perform mm_test.check('the integration collects references with a bounded fxid predicate',
  pg_get_functiondef('mm_fixture_delivery.materialize()'::regprocedure) like '%p.fxid=any(fxids)%'
  and pg_get_functiondef('mm_fixture_delivery.materialize()'::regprocedure) not like '%from public.predictions p),''[]''::jsonb%');
end$a$;

do $a$declare r jsonb; begin
 select mm_fixture_delivery.reconcile_board((select payload from public.shared_records where key='board'),
   (select payload->'cards' from mm_fixture_delivery.editions order by as_of desc, edition_id desc limit 1),
   mm_test.issued()) into r;
 perform mm_test.check('counters stay meaningful and add up to the board',
  (r->'summary'->>'boardRows')::int=(r->'summary'->>'ok')::int+(r->'summary'->>'quarantined')::int
    +(r->'summary'->>'issuedReview')::int
  and (r->'summary'->'inventory'->>'predictions')::int=(select count(*) from public.predictions)
  and (r->'summary'->'inventory'->>'slips')::int=(select count(*) from public.daily_slips));
end$a$;

revoke select(fxid) on public.predictions_retired from mm_display_materializer;
do $a$declare caught boolean:=false; msg text; n int; begin
 select count(*) into n from mm_fixture_delivery.editions;
 begin perform mm_fixture_delivery.materialize(); exception when others then caught:=true; msg:=sqlerrm; end;
 perform mm_test.check('materialize() fails closed when the retired inventory is unreadable',
  caught and msg like '%permission denied%'
  and (select count(*)=n from mm_fixture_delivery.editions));
end$a$;
grant select(fxid) on public.predictions_retired to mm_display_materializer;

-- ---------------------------------------------------------------------------------------------
-- Three additional checks. They extend coverage only: no check above is restated, weakened or
-- renumbered, and every one of them restores the database it touched.
-- ---------------------------------------------------------------------------------------------

-- Fixture 2000721 carries no prediction, no retired row and no lean, so a slip leg on it is the
-- only possible issued reference. Checks 15/16 evidence an issued row through a prediction
-- (refs=predictions:1); the three seeded slip legs sit on rows that are already OK, so the
-- refs_total>0 branch is never reached through its slip term.
insert into public.fixtures values
(2000721,42,'Synthetic League','XX',to_char(current_date,'YYYY-MM-DD'),'19:45','NS',null,
'Home 721','Away 721',null,null,null,null,null,null,null,'synthetic');
insert into public.daily_slips values
(to_char(current_date,'YYYY-MM-DD'),'Standard',4.1,368,'synthetic',jsonb_build_array(jsonb_build_object('fxid',2000721,'d',
to_char(current_date,'YYYY-MM-DD'),'t','19:45','h','Home 721','a','Away 721','lid',42,'code','1',
'p',0.7,'market','match_result','tab','test','rank',1,'sel','synthetic')));
do $a$declare cb jsonb; cards jsonb; r jsonb; refs jsonb; caught boolean:=false; msg text; begin
update public.shared_records set payload=jsonb_build_object('v',1,'ahead',7,'builtAt',${TS},
'n',1,'notPassed',0,'noBars',0,'rows',jsonb_build_array(
mm_test.row(2000721,'Away 721','Home 721',to_char(current_date,'YYYY-MM-DD'),'19:45','Pick 721')))
where key='board';
select payload into cb from public.shared_records where key='board';
select jsonb_build_array(jsonb_build_object('fxid',f.fxid,'lid',f.lid,'home',f.home,
'away',f.away,'date',f.date,'time',f.time)) into cards
from public.fixtures f where f.fxid=2000721;
r := mm_fixture_delivery.reconcile_board(cb, cards, mm_test.issued());
select value->'refs' into refs from jsonb_array_elements(r->'entries') value;
perform mm_test.check('a slip-leg reference alone prevents quarantine of an issued mismatch',
(r->'summary'->>'ok')::int=0 and (r->'summary'->>'quarantined')::int=0
and (r->'summary'->>'issuedReview')::int=1 and r->'summary'->>'blocked'='ISSUED-REVIEW-REQUIRED'
and jsonb_array_length(r->'nextBoard'->'rows')=1 and r->'nextBoard'->'rows'->0->>'f'='2000721'
and (refs->>'predictions')::int=0 and (refs->>'predictionsRetired')::int=0
and (refs->>'leans')::int=0 and (refs->>'slipRefs')::int=1 and (refs->>'total')::int=1);
begin perform mm_fixture_delivery.reconcile_or_fail(cb, cards, mm_test.issued());
exception when others then caught:=true; msg:=sqlerrm; end;
perform mm_test.check('a slip-leg-only issued mismatch is blocked by reconcile_or_fail',
caught and msg like 'ISSUED-NEEDS-REVIEW:%fxid=2000721%'
and msg like '%refs=predictions:0 retired:0 leans:0 slips:1%'
and msg like '%action=keep-and-review-issued%' and msg like '%HOME-AWAY-SWAPPED%');
end$a$;
delete from public.daily_slips where step='synthetic' and odds=4.1;
delete from public.fixtures where fxid=2000721;
update public.shared_records set payload=(select payload from mm_test.orig_board) where key='board';

-- (2) A slip outside the seven-day projection window. Every other seeded daily_slips row carries
-- day=TODAY, inside the "day::date between day_utc-6 and day_utc" window that materialize()
-- projects, so the historical path is never reached. This slip is dated one day older than the
-- window opens and references fixture 2000722, which has no prediction, no retired row and no lean.
-- FINDING: materialize() projects slips from that window only, so its issued inventory cannot see
-- this slip at all. The classifier is handed zero references for the row and quarantines it, even
-- though an issued slip names that fixture. Handed the whole daily_slips table instead, the same
-- row is protected. Both outcomes are asserted below; the first is the defect, not a pass.
insert into public.fixtures values
(2000722,42,'Synthetic League','XX',to_char(current_date,'YYYY-MM-DD'),'19:45','NS',null,
'Home 722','Away 722',null,null,null,null,null,null,null,'synthetic');
insert into public.daily_slips values
(to_char(current_date-7,'YYYY-MM-DD'),'Standard',4.2,368,'synthetic',jsonb_build_array(jsonb_build_object('fxid',2000722,'d',
to_char(current_date-7,'YYYY-MM-DD'),'t','19:45','h','Home 722','a','Away 722','lid',42,'code','1',
'p',0.7,'market','match_result','tab','test','rank',1,'sel','synthetic')));
do $a$declare cb jsonb; cards jsonb; r jsonb; e jsonb; win jsonb; windowed boolean; begin
update public.shared_records set payload=jsonb_build_object('v',1,'ahead',7,'builtAt',${TS},
'n',1,'notPassed',0,'noBars',0,'rows',jsonb_build_array(
mm_test.row(2000722,'Away 722','Home 722',to_char(current_date,'YYYY-MM-DD'),'19:45','Pick 722')))
where key='board';
select payload into cb from public.shared_records where key='board';
select jsonb_build_array(jsonb_build_object('fxid',f.fxid,'lid',f.lid,'home',f.home,
'away',f.away,'date',f.date,'time',f.time)) into cards
from public.fixtures f where f.fxid=2000722;
-- The inventory materialize() actually builds: slips restricted to its own projection window.
windowed := pg_get_functiondef('mm_fixture_delivery.materialize()'::regprocedure)
 like '%day::date between day_utc-6 and day_utc%';
win := jsonb_set(mm_test.issued(),'{slips}',coalesce((select jsonb_agg(jsonb_build_object('legs',legs))
 from public.daily_slips where day::date between current_date-6 and current_date),'[]'::jsonb));
r := mm_fixture_delivery.reconcile_board(cb, cards, win);
select value into e from jsonb_array_elements(r->'entries') value;
perform mm_test.check(
'a slip older than the seven-day window is invisible to the integration: the issued row is quarantined',
windowed
and (e->>'cls')='STALE-UNISSUED-QUARANTINE' and (e->>'action')='quarantine-stale-unissued'
and ((e->'refs')->>'predictions')::int=0 and ((e->'refs')->>'slipRefs')::int=0
and ((e->'refs')->>'total')::int=0
and jsonb_array_length(r->'nextBoard'->'rows')=0
and (r->'summary'->>'blocked') is null and (r->'summary'->>'quarantined')::int=1);
r := mm_fixture_delivery.reconcile_board(cb, cards, mm_test.issued());
select value->'refs' into e from jsonb_array_elements(r->'entries') value;
perform mm_test.check(
'the same row is protected when the inventory is the whole slip table, so the window is the cause',
(e->>'slipRefs')::int=1 and (e->>'total')::int=1 and (e->>'predictions')::int=0
and (r->'summary'->>'issuedReview')::int=1 and r->'summary'->>'blocked'='ISSUED-REVIEW-REQUIRED'
and jsonb_array_length(r->'nextBoard'->'rows')=1
and (select count(*)=1 from public.daily_slips where step='synthetic' and odds=4.2));
end$a$;
delete from public.daily_slips where step='synthetic' and odds=4.2;
delete from public.fixtures where fxid=2000722;
update public.shared_records set payload=(select payload from mm_test.orig_board) where key='board';

-- (3) The correction, evidenced on the integrated path. Checks 34/35 drive reconcile_board() with a
-- hand-built inventory, so they evidence the classifier's behaviour and name the window as the
-- cause; they cannot show what materialize() actually collects. These two checks call the real
-- materialize(), whose issued inventory is built inside the function. Before the correction that
-- inventory came from materialize()'s own seven-day slips projection, so an eight-day-old slip was
-- invisible and the issued row was quarantined. It now reads public.daily_slips for every day,
-- bounded to this board's own fxids, so the same board is kept and blocked instead of pruned.
insert into public.fixtures values
(2000723,42,'Synthetic League','XX',to_char(current_date,'YYYY-MM-DD'),'19:45','NS',null,
'Home 723','Away 723',null,null,null,null,null,null,null,'synthetic');
insert into public.daily_slips values
(to_char(current_date-7,'YYYY-MM-DD'),'Standard',4.4,368,'synthetic',jsonb_build_array(jsonb_build_object('fxid',2000723,'d',
to_char(current_date-7,'YYYY-MM-DD'),'t','19:45','h','Home 723','a','Away 723','lid',42,'code','1',
'p',0.7,'market','match_result','tab','test','rank',1,'sel','synthetic')));
do $a$declare caught boolean:=false; msg text; n int; def text; begin
 select count(*) into n from mm_fixture_delivery.editions;
 update public.shared_records set payload=jsonb_build_object('v',1,'ahead',7,'builtAt',${TS},
 'n',1,'notPassed',0,'noBars',0,'rows',jsonb_build_array(
 mm_test.row(2000723,'Away 723','Home 723',to_char(current_date,'YYYY-MM-DD'),'19:45','Pick 723')))
 where key='board';
 begin perform mm_fixture_delivery.materialize(); exception when others then caught:=true; msg:=sqlerrm; end;
 perform mm_test.check('an eight-day-old slip reference reaches the integrated materialize()',
 caught and msg like 'ISSUED-NEEDS-REVIEW:%fxid=2000723%' and msg like '%slips:1%'
 and msg like '%action=keep-and-review-issued%' and msg like '%HOME-AWAY-SWAPPED%'
 and (select count(*)=n from mm_fixture_delivery.editions));
 def:=pg_get_functiondef('mm_fixture_delivery.materialize()'::regprocedure);
 perform mm_test.check('the issued slip collection reads daily_slips, not the presentation window',
 def like '%from public.daily_slips d%'
 and def not like '%jsonb_typeof(slips)=%'
 and (select count(*)=1 from public.daily_slips where day::date<current_date-6
   and step='synthetic' and odds=4.4));
 update public.shared_records set payload=(select payload from mm_test.orig_board) where key='board';
end$a$;
delete from public.daily_slips where step='synthetic' and odds=4.4;
delete from public.fixtures where fxid=2000723;

-- (4) Hardening of the same collection, from the Workstream C review. Widening the lookup from the
-- seven-day window to every day widened two hazards that the window used to contain:
--   * jsonb_array_elements() on a legs column that is not an array raises, and before the guard any
--     malformed historical row would abort materialize() outright rather than being skipped;
--   * the fxid predicate '^[0-9]+$' admits a digit string longer than bigint, so the cast could
--     raise 22P02 value-out-of-range on a row that names no fixture at all.
-- Both are now guarded: legs must be a jsonb array, legs must be objects, and fxid must be at most
-- 18 digits. A leg that fails those guards names no fixture, so skipping it cannot invent a
-- reference. These checks assert materialize() survives both shapes and that nothing was altered.
insert into public.daily_slips values
(to_char(current_date-9,'YYYY-MM-DD'),'Standard',4.5,368,'synthetic','{"not":"an array"}'::jsonb);
insert into public.daily_slips values
(to_char(current_date-11,'YYYY-MM-DD'),'Standard',4.6,368,'synthetic',jsonb_build_array(
jsonb_build_object('fxid','99999999999999999999999995','d',to_char(current_date-11,'YYYY-MM-DD'),
't','19:45','h','Overflow Home','a','Overflow Away','lid',42,'code','1','p',0.5,
'market','match_result','tab','test','rank',1,'sel','synthetic')));
do $a$declare ok boolean:=false; msg text; caught boolean:=false; n int; wide int; begin
 select count(*) into n from public.daily_slips;
 begin perform mm_fixture_delivery.materialize(); ok:=true;
 exception when others then caught:=true; msg:=sqlerrm; end;
 perform mm_test.check('a non-array legs column and an over-wide fxid do not abort materialize()',
 ok and not caught and (select count(*)=n from public.daily_slips));
 select count(*) into wide from public.daily_slips
 where step='synthetic' and odds in (4.5,4.6)
 and position('99999999999999999999999995' in coalesce(legs::text,''))>0;
 perform mm_test.check('the over-wide fxid row is preserved and never cast to bigint',
 wide=1 and (select count(*)=2 from public.daily_slips where step='synthetic' and odds in (4.5,4.6)));
 update public.shared_records set payload=(select payload from mm_test.orig_board) where key='board';
end$a$;
delete from public.daily_slips where step='synthetic' and odds in (4.5,4.6);
`;

const downAssertionsSql = String.raw`
do $a$begin perform mm_test.check('RECONCILE-down.sql drops the reconciliation functions',
  to_regprocedure('mm_fixture_delivery.reconcile_board(jsonb,jsonb,jsonb)') is null
  and to_regprocedure('mm_fixture_delivery.reconcile_or_fail(jsonb,jsonb,jsonb)') is null); end$a$;

do $a$begin perform mm_test.check('down restores the exact prior materialize() definition',
  (select md5(prosrc) from pg_proc where oid='mm_fixture_delivery.materialize()'::regprocedure)
    =(select src_md5 from mm_test.prior)
  and position('reconcile_or_fail' in pg_get_functiondef('mm_fixture_delivery.materialize()'::regprocedure))=0
  and (select proowner::regrole::text from pg_proc
       where oid='mm_fixture_delivery.materialize()'::regprocedure)='mm_display_materializer'); end$a$;

do $a$begin perform mm_test.check('down removes the narrow predictions_retired read',
  not has_column_privilege('mm_display_materializer','public.predictions_retired','fxid','SELECT')
  and not exists(select 1 from pg_policies where schemaname='public'
    and tablename='predictions_retired' and policyname='mm_reconcile_retired_read')); end$a$;

do $a$declare n int; begin
 update public.shared_records set payload=(select next_board from mm_test.saved) where key='board';
 select count(*) into n from mm_fixture_delivery.editions;
 perform mm_fixture_delivery.materialize();
 perform mm_test.check('the restored prior materialize() still parses and publishes the pruned board',
  (select count(*)=n+1 from mm_fixture_delivery.editions)
  and (select (payload->'board'->>'n')::int=721
       and mm_fixture_delivery.payload_valid(payload)
     from mm_fixture_delivery.editions order by as_of desc limit 1));
end$a$;
`;

async function concurrentFixtureChange() {
  const args = psqlArgs();
  const child = spawn('docker', args, { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
  child.stdin.write(String.raw`
begin;
select from public.fixtures where false;
update public.fixtures set home='Concurrent Home' where fxid=2000001;
select pg_sleep(3);
commit;
`);
  child.stdin.end();
  let childErr = '';
  child.stderr.on('data', (b) => { childErr += b.toString('utf8'); });
  const done = new Promise((resolve) => child.on('exit', resolve));

  await sleep(900);
  const during = psql(String.raw`
do $a$declare caught boolean:=false; msg text; n int; begin
 select count(*) into n from mm_fixture_delivery.editions;
 begin perform mm_fixture_delivery.materialize(); exception when others then caught:=true; msg:=sqlerrm; end;
 perform mm_test.check('a publication overlapping an uncommitted fixture change sees one consistent snapshot',
  not caught
  and (select count(*)=n+1 from mm_fixture_delivery.editions)
  and (select mm_fixture_delivery.payload_valid(payload)
        and payload->'board'->'rows' @> '[{"f":2000001,"h":"Home 1","a":"Away 1"}]'::jsonb
       from mm_fixture_delivery.editions order by as_of desc limit 1));
end$a$;
`);
  addTap(`${during.stdout || ''}\n${during.stderr || ''}`);
  if (during.status !== 0) {
    console.error(during.stdout || '');
    console.error(during.stderr || '');
    throw new Error('concurrent pre-commit publication failed');
  }

  const code = await done;
  if (code !== 0) throw new Error(`concurrent fixture change failed: ${childErr.slice(0, 400)}`);

  const after = psql(String.raw`
do $a$declare caught boolean:=false; msg text; n int; begin
 select count(*) into n from mm_fixture_delivery.editions;
 begin perform mm_fixture_delivery.materialize(); exception when others then caught:=true; msg:=sqlerrm; end;
 perform mm_test.check('an issued row is kept and blocked, never silently reassigned',
  caught and msg like 'ISSUED-NEEDS-REVIEW:%' and msg like '%fxid=2000001%'
  and msg like '%HOME-AWAY-CHANGED%'
  and (select count(*)=n from mm_fixture_delivery.editions)
  and (select count(*)=1 from public.predictions where fxid=2000001)
  and (select (payload->>'n')::int=723 from public.shared_records where key='board')
  and (select home from public.fixtures where fxid=2000001)='Concurrent Home');
end$a$;
`);
  addTap(`${after.stdout || ''}\n${after.stderr || ''}`);
  if (after.status !== 0) {
    console.error(after.stdout || '');
    console.error(after.stderr || '');
    throw new Error('concurrent post-commit publication was not fail-closed');
  }

  const restore = psql(String.raw`
update public.fixtures set home='Home 1' where fxid=2000001;
`);
  if (restore.status !== 0) throw new Error(`restoring the synthetic fixture failed: ${restore.stderr || ''}`);
}

// Concurrent ISSUANCE. concurrentFixtureChange() above is a concurrent fixture identity change; this
// one commits a NEW issued row (a prediction plus a slip leg on a fixture the board does not carry)
// while materialise() runs. The check asserts the consistency invariant that holds either way and
// reports the observed membership, so it does not presuppose which snapshot wins.
async function concurrentIssuance() {
const args = psqlArgs();
const child = spawn('docker', args, { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
child.stdin.write(String.raw`
begin;
insert into public.fixtures values
(2000723,42,'Synthetic League','XX',to_char(current_date,'YYYY-MM-DD'),'19:45','NS',null,
'Issued Home','Issued Away',null,null,null,null,null,null,null,'synthetic');
insert into public.predictions
select 2000723,42,'Synthetic League','Issued Home','Issued Away','Concurrent Pick',0.71,'match_result',
0.5,0.3,0.2,1.4,1.1,to_char(current_date,'YYYY-MM-DD'),'19:45',null,null,null,368;
insert into public.daily_slips values
(to_char(current_date,'YYYY-MM-DD'),'Standard',4.3,368,'synthetic',jsonb_build_array(jsonb_build_object('fxid',2000723,'d',
to_char(current_date,'YYYY-MM-DD'),'t','19:45','h','Issued Home','a','Issued Away','lid',42,'code','1',
'p',0.7,'market','match_result','tab','test','rank',1,'sel','synthetic')));
select pg_sleep(3);
commit;
`);
child.stdin.end();
let childErr = '';
child.stderr.on('data', (b) => { childErr += b.toString('utf8'); });
const done = new Promise((resolve) => child.on('exit', resolve));

await sleep(900);
const during = psql(String.raw`
-- Which snapshot the overlapping publication took is not assumed here: it is read out and named in
-- the check itself, so the TAP line records the observed outcome. The assertion is the invariant
-- that holds whichever snapshot won.
do $a$declare caught boolean:=false; msg text; n int; p boolean; c boolean; label text; begin
select count(*) into n from mm_fixture_delivery.editions;
begin perform mm_fixture_delivery.materialize(); exception when others then caught:=true; msg:=sqlerrm; end;
select mm_fixture_delivery.payload_valid(payload)
into p from mm_fixture_delivery.editions order by as_of desc,edition_id desc limit 1;
select exists(select 1 from jsonb_array_elements(
(select payload->'cards' from mm_fixture_delivery.editions order by as_of desc,edition_id desc limit 1))
cv where cv->>'fxid'='2000723') into c;
label := case when c then 'the overlapping edition already carries the new issuance'
 else 'the overlapping edition does not yet carry the new issuance' end;
perform mm_test.check('a publication overlapping a concurrent issuance stays consistent: '||label,
not caught and msg is null
and (select count(*)=n+1 from mm_fixture_delivery.editions)
and p);
end$a$;
`);
addTap(`${during.stdout || ''}\n${during.stderr || ''}`);
if (during.status !== 0) {
console.error(during.stdout || '');
console.error(during.stderr || '');
throw new Error('concurrent issuance publication failed');
}

const code = await done;
if (code !== 0) throw new Error(`concurrent issuance failed: ${childErr.slice(0, 400)}`);

const after = psql(String.raw`
do $a$declare n int; latest jsonb; npred int; nslips int; cards jsonb; sliplegs jsonb; begin
select count(*) into n from mm_fixture_delivery.editions;
perform mm_fixture_delivery.materialize();
select payload into latest from mm_fixture_delivery.editions order by as_of desc,edition_id desc limit 1;
select count(*) into npred from public.predictions where fxid=2000723;
select count(*) into nslips from public.daily_slips where step='synthetic' and odds=4.3;
select jsonb_path_query_array(latest,'$.cards[*].fxid') into cards;
select coalesce((select jsonb_agg(leg->>'fxid') from jsonb_array_elements(latest->'slips') s
cross join lateral jsonb_array_elements(coalesce(s->'legs','[]'::jsonb)) leg),'[]'::jsonb) into sliplegs;
perform mm_test.check('an issuance committed during materialise is carried by the next edition',
npred=1 and nslips=1
and (select count(*)=n+1 from mm_fixture_delivery.editions)
and mm_fixture_delivery.payload_valid(latest)
and (latest->'board'->>'n')::int=jsonb_array_length(latest->'board'->'rows')
and cards @> jsonb_build_array(2000723)
and sliplegs @> '["2000723"]'::jsonb);
end$a$;
`);
addTap(`${after.stdout || ''}\n${after.stderr || ''}`);
if (after.status !== 0) {
console.error(after.stdout || '');
console.error(after.stderr || '');
throw new Error('concurrent issuance outcome was not consistent');
}

const restore = psql(String.raw`
delete from public.daily_slips where step='synthetic' and odds=4.3;
delete from public.predictions where fxid=2000723;
delete from public.fixtures where fxid=2000723;
`);
if (restore.status !== 0) throw new Error(`restoring the synthetic issuance failed: ${restore.stderr || ''}`);
}

let printed = false;

function printSummary(extraFailure) {
  if (printed) return;
  printed = true;
  const rows = [...tap.entries()].sort((a, b) => a[0] - b[0]);
  console.log('');
  console.log('TAP version 13');
  for (const [n, name] of rows) console.log(`ok ${n} - ${name}`);
  let total = rows.length;
  let failures = 0;
  if (extraFailure) {
    total += 1;
    failures += 1;
    console.log(`not ok ${total} - ${extraFailure}`);
  }
  if (total !== EXPECTED_CHECKS && !extraFailure) {
    failures += 1;
    total += 1;
    console.log(`not ok ${total} - expected ${EXPECTED_CHECKS} checks, collected ${rows.length}`);
  }
  console.log(`1..${total}`);
  console.log(`# pass ${rows.length}`);
  console.log(`# fail ${failures}`);
  console.log(`# duration_ms ${Date.now() - STARTED}`);
  if (failures > 0) exitCode = 1;
}

async function main() {
  for (const root of LOCK_ROOTS) {
    for (const lock of ['.mm11-apply.lock', '.mm11-regression.lock']) {
      if (fs.existsSync(path.join(root, lock))) {
        throw new Error(`BLOCKED: ${lock} exists in ${root}; refusing to launch`);
      }
    }
  }
  for (const file of [UP_PATH, DOWN_PATH, PROPOSAL_PATH]) {
    if (!fs.existsSync(file)) throw new Error(`Missing required file: ${file}`);
  }

  const proposal = fs.readFileSync(PROPOSAL_PATH, 'utf8');
  let validator = `${extractFunction(proposal, 'schema_valid')}\n\n${extractFunction(proposal, 'payload_valid')}`;
  validator = validator
    .replace('"nullable":false},"max":1000},"board"', '"nullable":false},"max":3000},"board"')
    .replace('octet_length(v::text)>524288', 'octet_length(v::text)>4194304');
  if (!validator.includes('"max":3000}') || !validator.includes('4194304')) {
    throw new Error('CAPACITY3 bounds (3000 cards / 4 MiB) were not applied to the extracted validator');
  }
  const priorMaterialize = extractFunction(proposal, 'materialize');
  const up = fs.readFileSync(UP_PATH, 'utf8');
  const down = fs.readFileSync(DOWN_PATH, 'utf8');

  const port = await freePort();
  const name = `mm-p0i-${crypto.randomBytes(4).toString('hex')}`;
  const password = crypto.randomBytes(18).toString('hex');
  container = name;

  const started = run(['run', '-d', '--rm', '--name', name,
    '-e', `POSTGRES_PASSWORD=${password}`, '-e', 'POSTGRES_USER=p0i', '-e', 'POSTGRES_DB=p0i',
    '-p', `127.0.0.1:${port}:5432`, 'postgres:16.6'], null);
  if (started.status !== 0) throw new Error(`docker run failed: ${started.stderr || started.stdout}`);

  let ready = false;
  let initComplete = false;
  while (remaining() > 5000) {
    const logs = run(['logs', name], null);
    const logText = `${logs.stdout || ''}${logs.stderr || ''}`;
    if (/PostgreSQL init process complete/.test(logText)) initComplete = true;
    if (initComplete) {
      const probe = run(['exec', name, 'psql', '-U', 'p0i', '-d', 'p0i', '-X', '-t', '-A',
        '-v', 'ON_ERROR_STOP=1', '-c', 'select 1'], null);
      if (probe.status === 0 && probe.stdout.trim() === '1') {
        await sleep(700);
        const again = run(['exec', name, 'psql', '-U', 'p0i', '-d', 'p0i', '-X', '-t', '-A',
          '-v', 'ON_ERROR_STOP=1', '-c', 'select 1'], null);
        if (again.status === 0 && again.stdout.trim() === '1') { ready = true; break; }
      }
    }
    await sleep(400);
  }
  if (!ready) throw new Error('postgres did not become stably ready inside the deadline');

  const phaseBoot = [
    bootstrapSql,
    validator,
    'alter table mm_fixture_delivery.editions add constraint closed_payload check(mm_fixture_delivery.payload_valid(payload));',
    'grant execute on function mm_fixture_delivery.schema_valid(jsonb,jsonb,integer),mm_fixture_delivery.payload_valid(jsonb),mm_fixture_delivery.league_label(text,text,bigint),mm_fixture_delivery.publisher_allowed() to mm_display_materializer;',
    priorMaterialize + '\n;',
    'alter function mm_fixture_delivery.materialize() owner to mm_display_materializer;',
  ].join('\n\n');
  const b = psql(phaseBoot);
  addTap(`${b.stdout || ''}\n${b.stderr || ''}`);
  if (b.status !== 0) {
    console.error(b.stdout || '');
    console.error(b.stderr || '');
    throw new Error('bootstrap phase failed');
  }

  // The EFFECTIVE contract: install the shipped Lean and odds releases over the same body this
  // repository publishes, then the reconciliation on top. This is the body production runs, not the
  // bare candidate body.
  const l = psql(fs.readFileSync(LEAN_UP_PATH, 'utf8'));
  if (l.status !== 0) {
    console.error(l.stdout || '');
    console.error(l.stderr || '');
    throw new Error('LEAN-TIERS-up.sql failed to install over the canonical body');
  }
  const o = psql(fs.readFileSync(ODDS_UP_PATH, 'utf8'));
  if (o.status !== 0) {
    console.error(o.stdout || '');
    console.error(o.stderr || '');
    throw new Error('ODDS-DISPLAY-up.sql failed to install over the canonical body');
  }
  const leanOddsSql = String.raw`
create function mm_test.issued() returns jsonb language sql stable as $issued$
select jsonb_build_object(
  'authority',jsonb_build_object('format','matchmind-issued-inventory/1','role','mm_display_materializer'),
  'predictions',coalesce((select jsonb_agg(jsonb_build_object('fxid',fxid)) from public.predictions),'[]'::jsonb),
  'predictionsRetired',coalesce((select jsonb_agg(jsonb_build_object('fxid',fxid)) from public.predictions_retired),'[]'::jsonb),
  'leans',coalesce((select jsonb_agg(jsonb_build_object('fxid',fxid)) from public.lean_picks),'[]'::jsonb),
  'slips',coalesce((select jsonb_agg(jsonb_build_object('legs',legs)) from public.daily_slips),'[]'::jsonb))
$issued$;
alter table public.lean_picks disable trigger lean_freeze;
insert into public.lean_picks(fxid,lid,code,market,prob,kickoff,ktime,build)
 select 2000050+g,42,'1',null,0.72,current_date+3,'19:45',368 from generate_series(0,4) g;
alter table public.lean_picks enable trigger lean_freeze;
insert into public.odds_snapshots(fxid,mins_to_kick,h,d,a,o15,u15,o25,u25,o35,u35,bttsy,bttsn,
  dc1x,dc12,dcx2,dnbh,dnba)
 select 2000000+i,30+i,2.1,3.4,3.2,1.9,1.9,1.9,1.9,1.9,1.9,1.9,1.9,1.4,1.3,1.5,1.6,1.7
 from generate_series(0,9) i;
do $a$begin perform mm_test.check(
 'the effective contract carries the Lean and odds projections', true); end$a$;
insert into mm_test.prior select md5(prosrc),prosrc from pg_proc
 where oid='mm_fixture_delivery.materialize()'::regprocedure;
`;
  const lo = psql(leanOddsSql);
  addTap(`${lo.stdout || ''}\n${lo.stderr || ''}`);
  if (lo.status !== 0) {
    console.error(lo.stdout || '');
    console.error(lo.stderr || '');
    throw new Error('seeding the Lean and odds fixtures failed');
  }

  const u = psql(up);
  addTap(`${u.stdout || ''}\n${u.stderr || ''}`);
  if (u.status !== 0) {
    console.error(u.stdout || '');
    console.error(u.stderr || '');
    throw new Error('RECONCILE-up.sql failed to install');
  }

  const a = psql(assertionsSql);
  addTap(`${a.stdout || ''}\n${a.stderr || ''}`);
  if (a.status !== 0) {
    console.error(a.stdout || '');
    console.error(a.stderr || '');
    throw new Error('integrated assertions failed');
  }

  // Concurrency: a fixture identity change committed by another connection while publication runs.
  // Before commit the publisher must see one consistent snapshot; after commit the issued row must be
  // kept and blocked, never silently reassigned to the new identity.
  await concurrentFixtureChange();

// Issuance committed by another connection while materialise() runs. Observed outcome asserted.
await concurrentIssuance();

  const d = psql(down);
  addTap(`${d.stdout || ''}\n${d.stderr || ''}`);

  if (d.status !== 0) {
    console.error(d.stdout || '');
    console.error(d.stderr || '');
    throw new Error('RECONCILE-down.sql failed to restore');
  }

  const da = psql(downAssertionsSql);
  addTap(`${da.stdout || ''}\n${da.stderr || ''}`);
  if (da.status !== 0) {
    console.error(da.stdout || '');
    console.error(da.stderr || '');
    throw new Error('down assertions failed');
  }
}

const watchdog = setTimeout(() => {
  console.error(`DEADLINE: ${DEADLINE_MS} ms wall clock exceeded`);
  cleanup();
  exitCode = 1;
  printSummary('wall-clock deadline exceeded');
  process.exit(1);
}, DEADLINE_MS + 2000);

main()
  .catch((error) => {
    exitCode = 1;
    console.error(`FAIL: ${error.message}`);
    printSummary(error.message);
  })
  .finally(() => {
    clearTimeout(watchdog);
    cleanup();
    printSummary(null);
    process.exit(exitCode);
  });
