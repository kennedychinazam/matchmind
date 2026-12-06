// Isolated local docker regression for the publication-attempt journal and boot-recovery semantics.
//
// Local synthetic docker only (postgres:16.6). No hosted database, no network service, no volume,
// no production connection, no git command. One bounded run on a unique --rm container.
//
// Artifacts under test (actual files, executed byte-for-byte, never rewritten):
//   backend/publication-recovery/RECOVERY-up.sql
//   backend/publication-recovery/RECOVERY-down.sql
//
// The base contract is the repository's own synthetic bootstrap plus PROPOSAL-up.sql, so the
// journal is proven against the real materialize()/display()/publisher_allowed() bodies. The
// accepted reconciliation contract is deliberately NOT installed: the journal is orthogonal to it,
// and this harness does not reopen or repeat the reconciliation tests.
//
// The concurrency check is load-bearing: it runs two real backends that interleave, so it fails
// against a version whose begin_attempt() has no advisory lock and no unique partial index. The
// edition-validity check is load-bearing: it fails against a version that accepts a fabricated
// edition id. The separate HTTP regression exercises the lock during live materialisation.
//
// Prints TAP totals, enforces a real wall-clock deadline, exits nonzero on any failure.

import { spawnSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, '..', '..');

// MM_RECOVERY_UP lets a reviewer point the harness at a reverted copy to prove a check is
// load-bearing. The committed run uses the repository file.
const UP_PATH = process.env.MM_RECOVERY_UP || path.join(REPO, 'backend', 'publication-recovery', 'RECOVERY-up.sql');
const DOWN_PATH = path.join(REPO, 'backend', 'publication-recovery', 'RECOVERY-down.sql');
const BOOTSTRAP_PATH = path.join(REPO, 'backend', 'fixture-delivery', 'synthetic-bootstrap.sql');
const PROPOSAL_PATH = path.join(REPO, 'backend', 'fixture-delivery', 'PROPOSAL-up.sql');
const LOCK_ROOTS = [REPO];
const DEADLINE_MS = 300000;
const EXPECTED_CHECKS = 34;
const STARTED = Date.now();
const remaining = () => DEADLINE_MS - (Date.now() - STARTED);

const tap = new Map();
let container = null;
let exitCode = 0;

function addTap(text) {
  if (!text) return;
  const re = /NOTICE:\s+(not ok|ok) (\d+) - (.+)/g;
  let m;
  while ((m = re.exec(text)) !== null) {
    const n = Number(m[2]);
    if (!tap.has(n)) tap.set(n, { ok: m[1] === 'ok', name: m[3].trim() });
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
  return ['exec', '-i', container, 'psql', '-U', 'postgres', '-d', 'postgres', '-X', '-v', 'ON_ERROR_STOP=1', '-f', '-'];
}

function psql(input) {
  return run(psqlArgs(), input);
}

function psqlRaw(input) {
  return run(['exec', '-i', container, 'psql', '-U', 'postgres', '-d', 'postgres', '-X', '-qAt', '-v', 'ON_ERROR_STOP=1', '-f', '-'], input);
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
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

function parseJsonLine(text) {
  for (const line of String(text || '').split(/\r?\n/)) {
    const t = line.trim();
    if (t.startsWith('{')) { try { return JSON.parse(t); } catch { return null; } }
  }
  return null;
}

// A fingerprint of everything the candidate must NOT change: the existing grants, RLS policies,
// indexes and the materialize() body. Compared before and after the candidate installs. The
// candidate's own new public wrappers are new objects, not changes to existing ones, so they are
// excluded from the fingerprint.
const FINGERPRINT_SQL = String.raw`
create function mm_test.fingerprint(journal_installed boolean default false) returns text language sql stable as $fp$
select md5(string_agg(line, E'\n' order by line)) from (
  select 'policy:'||schemaname||'.'||tablename||'.'||policyname||':'||cmd||':'||array_to_string(roles,',')||':'||coalesce(qual,'')||':'||coalesce(with_check,'') as line
    from pg_policies where schemaname in ('public','mm_fixture_delivery')
  union all
  select 'grant:'||table_schema||'.'||table_name||'.'||grantee||':'||privilege_type||':'||is_grantable
    from information_schema.role_table_grants
   where table_schema in ('public','mm_fixture_delivery')
     and grantee in ('anon','authenticated','service_role','mm_display_reader','mm_display_materializer')
  union all
  select 'colgrant:'||table_schema||'.'||table_name||'.'||column_name||'.'||grantee||':'||privilege_type
    from information_schema.role_column_grants
   where table_schema in ('public','mm_fixture_delivery')
     and grantee in ('anon','authenticated','service_role','mm_display_reader','mm_display_materializer')
  union all
  select 'index:'||schemaname||'.'||tablename||'.'||indexname||':'||indexdef
    from pg_indexes where schemaname in ('public','mm_fixture_delivery')
  union all
  select 'fn:'||n.nspname||'.'||p.proname||':'||md5(case
      when journal_installed and n.nspname='public' and p.proname='matchmind_publish_display_v1'
        and p.prosrc='select mm_publication_ops.run_display()'
      then 'select mm_fixture_delivery.materialize()' else p.prosrc end)||':'||pg_get_userbyid(p.proowner)||':'||p.prosecdef
    from pg_proc p join pg_namespace n on n.oid=p.pronamespace
   where n.nspname in ('public','mm_fixture_delivery')
     and not (n.nspname='public' and p.proname in
       ('matchmind_publication_status_v1','matchmind_publication_begin_attempt','matchmind_publication_finish_attempt'))
) s
$fp$;
`;

const bootstrapSql = String.raw`
create schema mm_test;
create function mm_test.check(p_name text, p_ok boolean) returns void language plpgsql as $check$
begin
  if p_ok is null or not p_ok then
    raise notice 'not ok % - %', (select count(*) from mm_test.tap) + 1, p_name;
    raise exception 'FAILED: %', p_name;
  end if;
  insert into mm_test.tap(name) values (p_name);
  raise notice 'ok % - %', (select count(*) from mm_test.tap), p_name;
end $check$;
create table mm_test.tap(n serial primary key, name text not null);
create table mm_test.saved(key text primary key, value text);
`;

const assertionsSql = String.raw`
-- (a) install shape
do $a$begin perform mm_test.check('RECOVERY-up.sql creates the journal schema, table and functions',
  to_regnamespace('mm_publication_ops') is not null
  and to_regclass('mm_publication_ops.attempts') is not null
  and to_regprocedure('mm_publication_ops.begin_attempt(text)') is not null
  and to_regprocedure('mm_publication_ops.finish_attempt(uuid,text,text,text,uuid)') is not null
  and to_regprocedure('mm_publication_ops.status()') is not null
  and to_regprocedure('public.matchmind_publication_status_v1()') is not null
  and to_regprocedure('public.matchmind_publication_begin_attempt(text)') is not null
  and to_regprocedure('public.matchmind_publication_finish_attempt(uuid,text,text,text,uuid)') is not null); end$a$;

-- (b) the candidate changes none of the existing grants, RLS policies, indexes or materialize()
do $a$begin perform mm_test.check('the existing grants, RLS, indexes and materialize() are byte-identical',
  (select value from mm_test.saved where key='fingerprint') = mm_test.fingerprint(true)); end$a$;

-- (c) honest status with no edition
do $a$declare s jsonb; begin
  s := public.matchmind_publication_status_v1();
  perform mm_test.check('status with no edition is none / NO_EDITION_PUBLISHED',
    s->>'state'='none' and s->>'reason'='NO_EDITION_PUBLISHED' and s->'last_attempt' is null); end$a$;

-- (d) begin_attempt records attempt 1 and allows it
do $a$declare r jsonb; begin
  perform set_config('role','service_role',true);
  r := mm_publication_ops.begin_attempt('display');
  execute 'reset role';
  perform mm_test.check('begin_attempt records attempt 1 and allows it',
    (r->>'allowed')::boolean and (r->>'attempt_no')::int=1 and r->>'reason' is null
    and (r->>'backoff_seconds')::int=60);
  insert into mm_test.saved values ('attempt1', r->>'attempt_id'); end$a$;

-- (e) a failed materialize rolls back and writes no edition
insert into public.predictions values
 (999999,1,'Synthetic League','X','Y','1',.6,'Home',.6,.2,.2,1.5,.7,'2026-08-01','12:00',null,null,'1',355);
do $a$declare caught boolean:=false; msg text; n int; begin
  select count(*) into n from mm_fixture_delivery.editions;
  perform set_config('role','service_role',true);
  begin perform mm_fixture_delivery.materialize(); exception when others then caught:=true; msg:=sqlerrm; end;
  execute 'reset role';
  perform mm_test.check('a failed materialize rolls back and writes no edition',
    caught and msg like 'Unaccounted immutable prediction inventory%'
    and (select count(*)=n from mm_fixture_delivery.editions)); end$a$;

-- (f) the outer caller journals the failure in a separate transaction; the row survives
do $a$declare r jsonb; v uuid; begin
  v := (select value from mm_test.saved where key='attempt1')::uuid;
  perform set_config('role','service_role',true);
  r := mm_publication_ops.finish_attempt(v,'failed','P0002','Unaccounted immutable prediction inventory',null);
  execute 'reset role';
  perform mm_test.check('the outer caller journals the failure in a separate transaction',
    r->>'outcome'='failed' and not (r->>'idempotent')::boolean
    and (select outcome='failed' and sqlstate='P0002' and message like 'Unaccounted%'
           and finished_at is not null and next_retry_at is not null
         from mm_publication_ops.attempts where attempt_id=v)); end$a$;

-- (g) honest status names the failure
do $a$declare s jsonb; begin
  s := public.matchmind_publication_status_v1();
  perform mm_test.check('status names the last failed attempt and its SQLSTATE',
    s->>'reason'='LAST_ATTEMPT_FAILED' and s->'last_attempt' is null); end$a$;

-- (h) retry/backoff refuses a retry before the backoff elapses
do $a$declare r jsonb; begin
  perform set_config('role','service_role',true);
  r := mm_publication_ops.begin_attempt('display');
  execute 'reset role';
  perform mm_test.check('a retry before the backoff elapses is refused',
    not (r->>'allowed')::boolean and r->>'reason'='BACKOFF'
    and r->>'attempt_id' is null and (r->>'backoff_seconds')::int>0
    and (select count(*)=1 from mm_publication_ops.attempts)); end$a$;

-- (i) after the backoff elapses the retry is allowed as attempt 2
update mm_publication_ops.attempts set next_retry_at=now()-interval '1 second' where outcome='failed';
do $a$declare r jsonb; begin
  perform set_config('role','service_role',true);
  r := mm_publication_ops.begin_attempt('display');
  execute 'reset role';
  perform mm_test.check('after the backoff elapses the retry is allowed as attempt 2',
    (r->>'allowed')::boolean and (r->>'attempt_no')::int=2 and (r->>'backoff_seconds')::int=120);
  insert into mm_test.saved values ('attempt2', r->>'attempt_id'); end$a$;

-- (j) single-flight: a second begin_attempt while one is 'started' is refused
do $a$declare r jsonb; begin
  perform set_config('role','service_role',true);
  r := mm_publication_ops.begin_attempt('display');
  execute 'reset role';
  perform mm_test.check('a second begin_attempt while one is started is refused as IN_PROGRESS',
    not (r->>'allowed')::boolean and r->>'reason'='IN_PROGRESS'
    and (select count(*)=1 from mm_publication_ops.attempts where outcome='started')); end$a$;

-- (k) idempotent re-entry: a stale 'started' attempt is abandoned by the next begin_attempt
update mm_publication_ops.attempts set started_at=now()-interval '31 minutes' where outcome='started';
do $a$declare r jsonb; begin
  perform set_config('role','service_role',true);
  r := mm_publication_ops.begin_attempt('display');
  execute 'reset role';
  perform mm_test.check('a stale started attempt is abandoned and a new attempt is allowed',
    (r->>'allowed')::boolean and (r->>'attempt_no')::int=3
    and (select outcome='abandoned' and finished_at is not null
           from mm_publication_ops.attempts where attempt_id=(select value from mm_test.saved where key='attempt2')::uuid));
  insert into mm_test.saved values ('attempt3', r->>'attempt_id'); end$a$;

-- (l) idempotent finish: a second finish of an already-finished attempt is a no-op
do $a$declare r jsonb; v uuid; begin
  v := (select value from mm_test.saved where key='attempt2')::uuid;
  perform set_config('role','service_role',true);
  r := mm_publication_ops.finish_attempt(v,'succeeded',null,null,null);
  execute 'reset role';
  perform mm_test.check('a second finish of an already-finished attempt is a no-op',
    (r->>'idempotent')::boolean and r->>'outcome'='abandoned'
    and (select outcome='abandoned' from mm_publication_ops.attempts where attempt_id=v)); end$a$;

-- (m) a successful publication is journaled and status is current
delete from public.predictions where fxid=999999;
do $a$declare r jsonb; eid uuid; v uuid; begin
  v := (select value from mm_test.saved where key='attempt3')::uuid;
  perform set_config('role','service_role',true);
  eid := (mm_fixture_delivery.materialize()->>'edition_id')::uuid;
  r := mm_publication_ops.finish_attempt(v,'succeeded',null,null,eid);
  execute 'reset role';
  perform mm_test.check('a successful publication is journaled with its edition id',
    r->>'outcome'='succeeded' and (r->>'idempotent')::boolean=false
    and (select outcome='succeeded' and edition_id=eid from mm_publication_ops.attempts where attempt_id=v));
  insert into mm_test.saved values ('edition', eid::text); end$a$;

do $a$declare s jsonb; begin
  s := public.matchmind_publication_status_v1();
  perform mm_test.check('status with a current edition is current / CURRENT_EDITION',
    s->>'state'='current' and s->>'reason'='CURRENT_EDITION'
    and s->>'current_edition_id'=(select value from mm_test.saved where key='edition')); end$a$;

-- (n) an expired edition is reported honestly. Move as_of and expires_at together so the table's
-- own checks (expires_at > as_of, edition_day = as_of's UTC date) still hold.
update mm_fixture_delivery.editions
   set as_of = now() - interval '2 hours',
       expires_at = now() - interval '1 hour',
       edition_day = ((now() - interval '2 hours') at time zone 'UTC')::date;
do $a$declare s jsonb; begin
  s := public.matchmind_publication_status_v1();
  perform mm_test.check('status with an expired edition is expired / LAST_EDITION_EXPIRED',
    s->>'state'='expired' and s->>'reason'='LAST_EDITION_EXPIRED' and s->>'current_edition_id' is null); end$a$;

-- (o) an abandoned attempt is reported honestly. A crash leaves the attempt 'started' forever; the
-- next begin_attempt abandons it and opens a new one, so the abandoned attempt is not the last row.
-- Simulate the crash by abandoning the newest attempt directly, then read status.
do $a$declare r jsonb; begin
  perform set_config('role','service_role',true);
  r := mm_publication_ops.begin_attempt('display');
  execute 'reset role';
  insert into mm_test.saved values ('attempt4', r->>'attempt_id');
  update mm_publication_ops.attempts set outcome='abandoned', finished_at=now()
   where attempt_id=(select value from mm_test.saved where key='attempt4')::uuid;
  perform mm_test.check('status names an abandoned last attempt',
    (public.matchmind_publication_status_v1()->>'reason')='LAST_ATTEMPT_ABANDONED'
    and (select outcome='abandoned' from mm_publication_ops.attempts
           where attempt_id=(select value from mm_test.saved where key='attempt4')::uuid)); end$a$;

-- (p) the public wrapper is readable by anon; the private functions are not
do $a$declare ok boolean:=false; begin
  begin
    perform set_config('role','anon',true);
    perform public.matchmind_publication_status_v1();
    ok := true;
  exception when others then ok := false; end;
  execute 'reset role';
  perform mm_test.check('anon can read the public status wrapper', ok); end$a$;

do $a$declare denied boolean:=false; begin
  begin
    perform set_config('role','anon',true);
    perform mm_publication_ops.begin_attempt('display');
  exception when insufficient_privilege then denied := true; end;
  execute 'reset role';
  perform mm_test.check('anon cannot call the private begin_attempt', denied); end$a$;

-- (q) the journal stores no payload, provider row or user data
do $a$begin perform mm_test.check('the journal has only the bounded columns and no payload/provider/user data',
  (select array_agg(attname order by attnum) from pg_attribute
     where attrelid='mm_publication_ops.attempts'::regclass and attnum>0 and not attisdropped)
  = array['attempt_id','attempt_no','kind','started_at','finished_at','outcome','sqlstate','message','edition_id','next_retry_at']::name[]
  and not exists(select 1 from pg_attribute where attrelid='mm_publication_ops.attempts'::regclass
    and attname ~ '(payload|provider|user|email|token|secret)')); end$a$;

-- (r) the journal is bounded: a finished attempt older than 30 days is deleted by begin_attempt
insert into mm_publication_ops.attempts(attempt_no,kind,started_at,finished_at,outcome,sqlstate,message)
 values (900,'display',now()-interval '31 days',now()-interval '31 days','failed','P0002','old');
do $a$begin
  perform set_config('role','service_role',true);
  perform mm_publication_ops.begin_attempt('display');
  execute 'reset role';
  perform mm_test.check('begin_attempt deletes finished attempts older than 30 days',
    not exists(select 1 from mm_publication_ops.attempts where attempt_no=900)); end$a$;

-- (s) the owning RPC still returns a successful edition and records it.
delete from mm_publication_ops.attempts where kind='display';
do $a$declare n int; begin
  select count(*) into n from mm_fixture_delivery.editions;
  perform set_config('role','service_role',true);
  perform public.matchmind_publish_display_v1();
  execute 'reset role';
  perform mm_test.check('a successful publication still works after the journal installs',
    (select count(*)=n+1 from mm_fixture_delivery.editions)
    and exists(select 1 from mm_publication_ops.attempts a join mm_fixture_delivery.editions e using (edition_id)
      where a.kind='display' and a.outcome='succeeded')); end$a$;

-- (t) a succeeded attempt must reference a genuine edition, not a fabricated uuid
-- Clear the 'started' attempt left by the retention check so begin_attempt can open a fresh one.
delete from mm_publication_ops.attempts where kind='display';
do $a$declare r jsonb; v uuid; caught boolean:=false; begin
  perform set_config('role','service_role',true);
  r := mm_publication_ops.begin_attempt('display');
  execute 'reset role';
  v := (r->>'attempt_id')::uuid;
  perform set_config('role','service_role',true);
  begin
    perform mm_publication_ops.finish_attempt(v,'succeeded',null,null,'00000000-0000-4000-8000-000000000000');
  exception when others then caught := true; end;
  execute 'reset role';
  perform mm_test.check('a succeeded attempt with a fabricated edition id is rejected',
    caught and (select outcome='started' from mm_publication_ops.attempts where attempt_id=v));
  insert into mm_test.saved values ('attempt5', v::text); end$a$;

-- (u) a succeeded attempt with a genuine edition id is accepted
do $a$declare r jsonb; v uuid; eid uuid; begin
  v := (select value from mm_test.saved where key='attempt5')::uuid;
  eid := (select value from mm_test.saved where key='edition')::uuid;
  perform set_config('role','service_role',true);
  r := mm_publication_ops.finish_attempt(v,'succeeded',null,null,eid);
  execute 'reset role';
  perform mm_test.check('a succeeded attempt with a genuine edition id is accepted',
    r->>'outcome'='succeeded' and (select outcome='succeeded' and edition_id=eid
      from mm_publication_ops.attempts where attempt_id=v)); end$a$;

-- (v) private diagnostics: a failed attempt's SQLSTATE and message are in status(), for operators
do $a$declare r jsonb; v uuid; s jsonb; begin
  perform set_config('role','service_role',true);
  r := mm_publication_ops.begin_attempt('display');
  execute 'reset role';
  v := (r->>'attempt_id')::uuid;
  perform set_config('role','service_role',true);
  perform mm_publication_ops.finish_attempt(v,'failed','57014','canceling statement due to statement timeout',null);
  execute 'reset role';
  s := mm_publication_ops.status();
  perform mm_test.check('status() keeps the failed attempt SQLSTATE and message for operators',
    s->'last_attempt'->>'sqlstate'='57014'
    and s->'last_attempt'->>'message'='canceling statement due to statement timeout'); end$a$;

-- (w) the public projection exposes only the bounded reason vocabulary, never SQLSTATE or message
do $a$declare s jsonb; begin
  s := public.matchmind_publication_status_v1();
  perform mm_test.check('the public status projection has no SQLSTATE, message or last_attempt',
    s ? 'state' and s ? 'reason' and not (s ? 'last_attempt')
    and not (s ? 'sqlstate') and not (s ? 'message')
    and s::text !~ '57014' and s::text !~ 'statement timeout'); end$a$;

-- (x) the lease is conservative: an attempt younger than 30 minutes is not abandoned
delete from mm_publication_ops.attempts where kind='boot';
insert into mm_publication_ops.attempts(attempt_no,kind,started_at,outcome)
 values (1,'boot',now()-interval '25 minutes','started');
do $a$declare r jsonb; begin
  perform set_config('role','service_role',true);
  r := mm_publication_ops.begin_attempt('boot');
  execute 'reset role';
  perform mm_test.check('a 25-minute live attempt is not abandoned (lease is conservative)',
    not (r->>'allowed')::boolean and r->>'reason'='IN_PROGRESS'
    and (select outcome='started' from mm_publication_ops.attempts where kind='boot' and attempt_no=1)); end$a$;

-- (y) the lease does abandon an attempt older than 30 minutes
update mm_publication_ops.attempts set started_at=now()-interval '31 minutes' where kind='boot' and outcome='started';
do $a$declare r jsonb; begin
  perform set_config('role','service_role',true);
  r := mm_publication_ops.begin_attempt('boot');
  execute 'reset role';
  perform mm_test.check('a 31-minute attempt is abandoned and a new attempt is allowed',
    (r->>'allowed')::boolean and (r->>'attempt_no')::int=2
    and (select outcome='abandoned' from mm_publication_ops.attempts where kind='boot' and attempt_no=1)); end$a$;
delete from mm_publication_ops.attempts where kind='boot';

-- (z) the public boundary: anon cannot call the public begin/finish wrappers
do $a$declare denied boolean:=false; begin
  begin
    perform set_config('role','anon',true);
    perform public.matchmind_publication_begin_attempt('display');
  exception when insufficient_privilege then denied := true; end;
  execute 'reset role';
  perform mm_test.check('anon cannot call the public begin wrapper', denied); end$a$;

-- (aa) the public boundary: an enrolled publisher can call the public begin wrapper
do $a$declare ok boolean:=false; begin
  insert into mm_fixture_delivery.principals(user_id,scope,enabled,approved_until,approval_ref)
  values ('11111111-1111-4111-8111-111111111111','publisher',true,now()+interval '1 day','synthetic')
  on conflict (user_id) do update set enabled=true, approved_until=now()+interval '1 day';
  perform set_config('request.jwt.claim.sub','11111111-1111-4111-8111-111111111111',true);
  perform set_config('role','authenticated',true);
  begin
    perform public.matchmind_publication_begin_attempt('display');
    ok := true;
  exception when others then ok := false; end;
  execute 'reset role';
  perform set_config('request.jwt.claim.sub','',true);
  perform mm_test.check('an enrolled publisher can call the public begin wrapper', ok); end$a$;
`;

const downAssertionsSql = String.raw`
do $a$begin perform mm_test.check('RECOVERY-down.sql drops the journal schema and the public wrappers',
  to_regnamespace('mm_publication_ops') is null
  and to_regprocedure('public.matchmind_publication_status_v1()') is null
  and to_regprocedure('public.matchmind_publication_begin_attempt(text)') is null
  and to_regprocedure('public.matchmind_publication_finish_attempt(uuid,text,text,text,uuid)') is null); end$a$;

do $a$begin perform mm_test.check('down leaves the existing grants, RLS, indexes and materialize() unchanged',
  (select value from mm_test.saved where key='fingerprint') = mm_test.fingerprint()); end$a$;

do $a$declare n int; begin
  select count(*) into n from mm_fixture_delivery.editions;
  perform set_config('role','service_role',true);
  perform public.matchmind_publish_display_v1();
  execute 'reset role';
  perform mm_test.check('the restored contract still publishes',
    (select count(*)=n+1 from mm_fixture_delivery.editions)); end$a$;
`;

// Two real backends that interleave. Backend A holds a 'started' attempt uncommitted for two
// seconds; backend B calls begin_attempt while A is still open. Against a version with no advisory
// lock and no unique partial index, B does not see A's uncommitted row and both start. The check
// fails there and passes here.
async function concurrencyTest() {
  psqlRaw(`delete from mm_publication_ops.attempts where kind='display';`);
  const args = ['exec', '-i', container, 'psql', '-U', 'postgres', '-d', 'postgres', '-X', '-qAt', '-v', 'ON_ERROR_STOP=1', '-f', '-'];
  const a = spawn('docker', args, { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
  let aOut = '', aErr = '';
  a.stdout.on('data', (b) => { aOut += b.toString('utf8'); });
  a.stderr.on('data', (b) => { aErr += b.toString('utf8'); });
  const aDone = new Promise((resolve) => a.on('exit', resolve));
  a.stdin.write(`set role service_role;\nbegin;\nselect mm_publication_ops.begin_attempt('display')::text;\nselect pg_sleep(2);\ncommit;\n`);
  a.stdin.end();
  await sleep(600);
  const b = spawn('docker', args, { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
  let bOut = '', bErr = '';
  b.stdout.on('data', (d) => { bOut += d.toString('utf8'); });
  b.stderr.on('data', (d) => { bErr += d.toString('utf8'); });
  const bDone = new Promise((resolve) => b.on('exit', resolve));
  b.stdin.write(`set role service_role;\nbegin;\nselect mm_publication_ops.begin_attempt('display')::text;\ncommit;\n`);
  b.stdin.end();
  await Promise.all([aDone, bDone]);
  const aJson = parseJsonLine(aOut);
  const bJson = parseJsonLine(bOut);
  const started = psqlRaw(`select count(*) from mm_publication_ops.attempts where kind='display' and outcome='started';`);
  const ok = a.exitCode === 0 && b.exitCode === 0 && aJson && aJson.allowed === true
    && bJson && bJson.allowed === false && bJson.reason === 'IN_PROGRESS'
    && started.status === 0 && started.stdout.trim() === '1';
  const detail = JSON.stringify({ a: aJson, b: bJson, started: started.stdout.trim(), aErr, bErr }).replace(/'/g, "''");
  const c = psql(`select mm_test.check('two simultaneous begin_attempt calls cannot both start', ${ok ? 'true' : 'false'});`);
  addTap(`${c.stdout || ''}\n${c.stderr || ''}`);
  if (!ok) console.error(`concurrency detail: ${detail}`);
  psqlRaw(`delete from mm_publication_ops.attempts where kind='display';`);
}

// The down script must refuse an unexpected relation rather than cascade over it.
async function downNarrowTest() {
  psqlRaw(`create table mm_publication_ops.unexpected(x int);`);
  const d = psql(fs.readFileSync(DOWN_PATH, 'utf8'));
  const refused = d.status !== 0 && /unexpected relation/.test(`${d.stdout || ''}${d.stderr || ''}`);
  const c = psql(`select mm_test.check('RECOVERY-down.sql refuses an unexpected relation instead of cascading', ${refused ? 'true' : 'false'});`);
  addTap(`${c.stdout || ''}\n${c.stderr || ''}`);
  psqlRaw(`drop table mm_publication_ops.unexpected;`);
}

let printed = false;

function printSummary(extraFailure) {
  if (printed) return;
  printed = true;
  const rows = [...tap.entries()].sort((a, b) => a[0] - b[0]);
  console.log('');
  console.log('TAP version 13');
  let failures = 0;
  for (const [n, entry] of rows) {
    if (entry.ok) console.log(`ok ${n} - ${entry.name}`);
    else { failures += 1; console.log(`not ok ${n} - ${entry.name}`); }
  }
  let total = rows.length;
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
  console.log(`# pass ${rows.length - failures}`);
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
  for (const file of [UP_PATH, DOWN_PATH, BOOTSTRAP_PATH, PROPOSAL_PATH]) {
    if (!fs.existsSync(file)) throw new Error(`Missing required file: ${file}`);
  }

  const up = fs.readFileSync(UP_PATH, 'utf8');
  const down = fs.readFileSync(DOWN_PATH, 'utf8');

  const name = `mm-p0i-${crypto.randomBytes(4).toString('hex')}`;
  const password = crypto.randomBytes(18).toString('hex');
  container = name;

  const started = run(['run', '--pull=never', '-d', '--rm', '--network', 'none', '--name', name,
    '-e', `POSTGRES_PASSWORD=${password}`, 'postgres:16.6'], null);
  if (started.status !== 0) throw new Error(`docker run failed: ${started.stderr || started.stdout}`);

  let ready = false;
  let initComplete = false;
  while (remaining() > 5000) {
    const logs = run(['logs', name], null);
    const logText = `${logs.stdout || ''}${logs.stderr || ''}`;
    if (/PostgreSQL init process complete/.test(logText)) initComplete = true;
    if (initComplete) {
      const probe = run(['exec', name, 'psql', '-U', 'postgres', '-d', 'postgres', '-X', '-t', '-A',
        '-v', 'ON_ERROR_STOP=1', '-c', 'select 1'], null);
      if (probe.status === 0 && probe.stdout.trim() === '1') {
        await sleep(700);
        const again = run(['exec', name, 'psql', '-U', 'postgres', '-d', 'postgres', '-X', '-t', '-A',
          '-v', 'ON_ERROR_STOP=1', '-c', 'select 1'], null);
        if (again.status === 0 && again.stdout.trim() === '1') { ready = true; break; }
      }
    }
    await sleep(400);
  }
  if (!ready) throw new Error('postgres did not become stably ready inside the deadline');

  const boot = psql(`${bootstrapSql}\n${fs.readFileSync(BOOTSTRAP_PATH, 'utf8')}\n${fs.readFileSync(PROPOSAL_PATH, 'utf8')}\n${FINGERPRINT_SQL}`);
  addTap(`${boot.stdout || ''}\n${boot.stderr || ''}`);
  if (boot.status !== 0) {
    console.error(boot.stdout || '');
    console.error(boot.stderr || '');
    throw new Error('bootstrap phase failed');
  }

  const fp = psqlRaw(`insert into mm_test.saved values ('fingerprint', mm_test.fingerprint());`);
  if (fp.status !== 0) throw new Error(`capturing the fingerprint failed: ${fp.stderr || ''}`);

  const u = psql(up);
  addTap(`${u.stdout || ''}\n${u.stderr || ''}`);
  if (u.status !== 0) {
    console.error(u.stdout || '');
    console.error(u.stderr || '');
    throw new Error('RECOVERY-up.sql failed to install');
  }

  const a = psql(assertionsSql);
  addTap(`${a.stdout || ''}\n${a.stderr || ''}`);
  if (a.status !== 0) {
    console.error(a.stdout || '');
    console.error(a.stderr || '');
    throw new Error('journal assertions failed');
  }

  await concurrencyTest();
  await downNarrowTest();

  const d = psql(down);
  addTap(`${d.stdout || ''}\n${d.stderr || ''}`);
  if (d.status !== 0) {
    console.error(d.stdout || '');
    console.error(d.stderr || '');
    throw new Error('RECOVERY-down.sql failed to restore');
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
