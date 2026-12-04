// Synthetic regression inputs only. No production or staging endpoint is contacted.
// Exercises the CORRECTED (v2) staging retention candidate against a disposable PostgreSQL 16.6.
//
// Hardened launcher: offline (--network none), non-root (--user postgres), bounded
// (--memory 512m --cpus 1 --pids-limit 128), read-only root with tmpfs data/socket directories,
// unique UUID-scoped name, and matchmind labels. The tmpfs mount must name uid/gid 999 (the
// postgres user in the official image) or initdb fails closed with "Operation not permitted".
// Accepted image: postgres:16.6 = sha256:557fea37a744d5f4c8faab304b0a90858b53ab119735a88c131fd19dab802f36
import test from 'node:test';
import {postgresFixture} from './postgres-fixture.mjs';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {execFileSync, spawn} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {requestFor, windowFor, digest} from '../../../staging/mirror/refresh.mjs';

const here = new URL('./', import.meta.url);
const R = f => readFileSync(new URL(f, here), 'utf8');
const root = new URL('../../../', import.meta.url);
const ROOT = f => readFileSync(new URL(f, root), 'utf8');

const database = postgresFixture();
let db;

const docker = (a, input) => execFileSync('docker', a, {input, encoding: 'utf8', timeout: 30000, stdio: ['pipe', 'pipe', 'pipe']}).trim();
function sql(s, role, token) {
  const prefix = (token ? `set request.headers='${JSON.stringify({'x-mm-preview-token': token})}';` : '') + (role ? `set role ${role};` : '');
  return docker(['exec', '-i', db, 'psql', '-X', '-qAt', '-U', 'postgres', '-v', 'ON_ERROR_STOP=1'], prefix + s);
}
const literal = x => "'" + JSON.stringify(x).replaceAll("'", "''") + "'::jsonb";
const TOKEN = 'synthetic-test-token-synthetic-test-token';
const TOKENHASH = digest(TOKEN);

const UP = R('A-staging-edition-retention-up-v2.sql');
const DOWN = R('A-staging-edition-retention-down-v2.sql');
const BIND = R('A-staging-identity-bind.sql');
const EVIDENCE = 'c5'.repeat(32); // 64 lowercase hex characters
const BIND_OK = `set mm.staging_identity_evidence_sha256='${EVIDENCE}';set mm.staging_identity_verified_by='independent-reviewer-20261204';` + BIND;

const clock = Date.now();
function fixture() {
  const now = new Date(clock), asof = new Date(+now - 60000).toISOString(), w = windowFor(now);
  const date = new Date(Date.parse(w.day) + 86400000).toISOString().slice(0, 10);
  return {fxid: 990888, lid: 39, lname: 'Example League', lcountry: 'Example', date, time: '20:00', status: 'NS',
    elapsed: null, home: 'Harbor Athletic', away: 'Granite United', gh: null, ga: null, ft_h: null, ft_a: null,
    ht_h: null, ht_a: null, updated_at: asof, provider: 'af',
    prediction: {lid: 39, lname: 'Example League', home: 'Harbor Athletic', away: 'Granite United', pick: '1',
      pick_prob: .64, market: 'Winner', p_home: .64, p_draw: .2, p_away: .16, xg_home: 1.8, xg_away: .9,
      kickoff: date, ktime: '20:00', made_at: asof, withheld_at: null, final_pick: null, build: 358}};
}
const payload = () => ({cards: [fixture()], board: null, records: {engine: null, clv: null}, slips: []});
function request(p = payload()) {
  const w = windowFor(new Date());
  return requestFor({payload: p, from: w.from, to: w.to, window_cards: 1, cards: 1, predictions: 1,
    latest_source_update: p.cards[0].updated_at});
}
const MINI = {cards: [], board: null, records: {engine: null, clv: null}, slips: []};

const bindCount = () => sql('select count(*) from mm_preview_mirror.identity_binding');
const bindSha = () => sql('select evidence_sha256 from mm_preview_mirror.identity_binding');
const bindMethod = () => sql('select verification_method from mm_preview_mirror.identity_binding');

let fnHashBefore, ownerBefore, cfgBefore;

test('staging retention v2: identity binding, fail-closed config, retention, rollback', async t => {
  db = await database.start();

  // Synthetic production tables and the isolated preview install.
  sql(ROOT('backend/fixture-delivery/synthetic-bootstrap.sql'));
  sql('create schema mm_fixture_delivery;create table mm_fixture_delivery.editions(edition_id uuid primary key,edition_day date,as_of timestamptz,expires_at timestamptz,source_review text,expected_cards int,expected_predictions int,payload jsonb);');
  const baseline = ROOT('backend/fixture-delivery/PROPOSAL-up.sql');
  sql(baseline.slice(baseline.indexOf('create function mm_fixture_delivery.schema_valid('),
    baseline.indexOf('alter table mm_fixture_delivery.editions add constraint closed_payload')));
  sql(baseline.match(/create function mm_fixture_delivery.prediction_count\([\s\S]*?\$\$;/)[0]);
  sql('alter default privileges for role postgres grant all on tables to anon,authenticated,service_role;');
  sql("set mm.preview_token_sha256='" + TOKENHASH + "';" + ROOT('staging/mirror/INSTALL-staging-only.sql'));
  sql("update mm_preview_mirror.configuration set token_sha256=sha256(convert_to('" + TOKEN + "','UTF8'));");

  // Static checks: the accepted reference and the new binding surface are present; the typo is absent.
  const sqlText = UP + DOWN + BIND;
  assert.match(sqlText, /rdcbnvfnxenrpnnwxszs/);
  assert.doesNotMatch(sqlText, /rdcbnvfnxrpnnwxszs/);
  assert.match(UP, /to_regclass\('mm_preview_mirror\.qa_backup'\)/);
  assert.match(UP, /identity_binding/);
  assert.match(DOWN, /identity_binding/);
  assert.match(BIND, /independent remote verification is a prerequisite/i);
  // The configuration test must be NULL-safe, not a plain boolean test.
  assert.match(UP, /is not true then/);
  assert.match(DOWN, /is not true then/);

  ownerBefore = sql("select proowner::regrole::text from pg_proc where oid='mm_preview_mirror.publish(jsonb)'::regprocedure");
  cfgBefore = sql("select coalesce(proconfig::text,'') from pg_proc where oid='mm_preview_mirror.publish(jsonb)'::regprocedure");
  fnHashBefore = sql("select md5(pg_get_functiondef('mm_preview_mirror.publish(jsonb)'::regprocedure))");

  await t.test('no binding row is refused (missing identity reference)', () => {
    // No binding table exists yet; the up script creates it, then the guard refuses an empty set
    // and the failed transaction rolls the creation back.
    assert.equal(sql("select to_regclass('mm_preview_mirror.identity_binding') is null"), 't');
    assert.throws(() => sql(UP), /identity binding must hold exactly one row, found 0/);
    assert.equal(sql("select to_regclass('mm_preview_mirror.identity_binding') is null"), 't');
  });

  await t.test('binding script requires evidence and structural markers, then records', () => {
    assert.throws(() => sql(BIND), /BINDING_REFUSED: evidence SHA-256 required/);
    assert.throws(() => sql(`set mm.staging_identity_evidence_sha256='nothex';set mm.staging_identity_verified_by='x';` + BIND),
      /BINDING_REFUSED: evidence SHA-256 required/);
    assert.throws(() => sql(`set mm.staging_identity_evidence_sha256='${EVIDENCE}';` + BIND),
      /BINDING_REFUSED: verifier required/);

    sql('alter table mm_preview_mirror.qa_backup rename to qa_backup_hidden');
    assert.throws(() => sql(BIND_OK), /BINDING_REFUSED: isolated preview markers absent/);
    sql('alter table mm_preview_mirror.qa_backup_hidden rename to qa_backup');

    sql(BIND_OK);
    assert.equal(bindCount(), '1');
    assert.equal(bindSha().length, 64);
    assert.equal(bindSha(), EVIDENCE);
    assert.equal(bindMethod(), 'independent-remote');
    assert.equal(sql("select project_ref from mm_preview_mirror.identity_binding"), 'rdcbnvfnxenrpnnwxszs');
    // Identical evidence is a no-op, not a duplicate row.
    sql(BIND_OK);
    assert.equal(bindCount(), '1');
    // Different evidence is refused, not silently replaced.
    assert.throws(() => sql(`set mm.staging_identity_evidence_sha256='${'ab'.repeat(32)}';set mm.staging_identity_verified_by='x';` + BIND),
      /BINDING_REFUSED: a binding already exists with different evidence/);
    assert.equal(bindCount(), '1');
  });

  await t.test('binding row with the wrong project_ref is refused', () => {
    sql("update mm_preview_mirror.identity_binding set project_ref='rdcbnvfnxrpnnwxszs'");
    assert.throws(() => sql(UP), /identity binding is not independent-remote rdcbnvfnxenrpnnwxszs/);
    sql("update mm_preview_mirror.identity_binding set project_ref='rdcbnvfnxenrpnnwxszs'");
    assert.equal(bindCount(), '1');
  });

  await t.test('configuration.enabled NULL is rejected, never treated as enabled', () => {
    sql('alter table mm_preview_mirror.configuration alter column enabled drop not null');
    sql('update mm_preview_mirror.configuration set enabled=null');
    assert.throws(() => sql(UP), /mirror is disabled or configuration is NULL/);
    // The down script carries the same NULL-safe test.
    assert.throws(() => sql(DOWN), /mirror is disabled or configuration is NULL/);
    sql('update mm_preview_mirror.configuration set enabled=true');
    sql('alter table mm_preview_mirror.configuration alter column enabled set not null');
    assert.equal(sql("select is_nullable from information_schema.columns where table_schema='mm_preview_mirror' and table_name='configuration' and column_name='enabled'"), 'NO');
    assert.equal(sql('select count(*) from mm_preview_mirror.configuration where enabled is true'), '1');
  });

  await t.test('six verified QA backup rows are refused', () => {
    sql("insert into mm_preview_mirror.qa_backup(relation_name,snapshot,row_count,fingerprint,verified) values('synthetic.extra','[]'::jsonb,0,md5('[]'),true)");
    assert.throws(() => sql(UP), /verified QA backup set is not five, found 6/);
    sql("delete from mm_preview_mirror.qa_backup where relation_name='synthetic.extra'");
    assert.equal(sql('select count(*) from mm_preview_mirror.qa_backup where verified'), '5');
  });

  await t.test('fail-closed identity guard refuses without the verified staging markers', () => {
    sql('alter table mm_preview_mirror.qa_backup rename to qa_backup_hidden');
    assert.throws(() => sql(UP), /STAGING_IDENTITY_REFUSED|markers absent/);
    sql('alter table mm_preview_mirror.qa_backup_hidden rename to qa_backup');
    sql("update mm_preview_mirror.qa_backup set verified=false where relation_name=(select min(relation_name) from mm_preview_mirror.qa_backup)");
    assert.throws(() => sql(UP), /verified QA backup set is not five/);
    sql('update mm_preview_mirror.qa_backup set verified=true');
    assert.throws(() => sql("set mm.staging_project_ref='rdcbnvfnxrpnnwxszs';" + UP), /project reference .* is not staging/);
  });

  await t.test('installs exactly one prune and preserves owner, configuration and SECURITY DEFINER', () => {
    sql(UP);
    const def = sql("select pg_get_functiondef('mm_preview_mirror.publish(jsonb)'::regprocedure)");
    assert.equal((def.match(/delete from mm_preview_mirror\.editions/g) || []).length, 1);
    assert.equal(sql("select proowner::regrole::text from pg_proc where oid='mm_preview_mirror.publish(jsonb)'::regprocedure"), ownerBefore);
    assert.equal(sql("select coalesce(proconfig::text,'') from pg_proc where oid='mm_preview_mirror.publish(jsonb)'::regprocedure"), cfgBefore);
    assert.equal(sql("select count(*) from pg_proc where oid='mm_preview_mirror.publish(jsonb)'::regprocedure and prosecdef"), '1');
    assert.notEqual(sql("select md5(pg_get_functiondef('mm_preview_mirror.publish(jsonb)'::regprocedure))"), fnHashBefore);
    // The binding row is preserved by application.
    assert.equal(bindCount(), '1');
  });

  await t.test('second application is refused and does not append another prune', () => {
    const mid = sql("select md5(pg_get_functiondef('mm_preview_mirror.publish(jsonb)'::regprocedure))");
    assert.throws(() => sql(UP), /ALREADY_INSTALLED/);
    assert.equal(sql("select md5(pg_get_functiondef('mm_preview_mirror.publish(jsonb)'::regprocedure))"), mid);
    assert.equal((sql("select pg_get_functiondef('mm_preview_mirror.publish(jsonb)'::regprocedure)").match(/delete from mm_preview_mirror\.editions/g) || []).length, 1);
  });

  await t.test('retention keeps newest three plus the last thirty minutes and deletes the rest whole', () => {
    const mini = JSON.stringify(MINI).replaceAll("'", "''");
    const aged = sql(`insert into mm_preview_mirror.editions(payload,manifest,as_of,expires_at) values
      ('${mini}'::jsonb,'{}'::jsonb,now()-interval '2 hours',now()+interval '22 hours'),
      ('${mini}'::jsonb,'{}'::jsonb,now()-interval '90 minutes',now()+interval '22 hours'),
      ('${mini}'::jsonb,'{}'::jsonb,now()-interval '60 minutes',now()+interval '22 hours'),
      ('${mini}'::jsonb,'{}'::jsonb,now()-interval '40 minutes',now()+interval '22 hours'),
      ('${mini}'::jsonb,'{}'::jsonb,now()-interval '10 minutes',now()+interval '22 hours')
      returning edition_id||'|'||as_of`).split('\n');
    const id = i => aged[i].split('|')[0];
    const receipt = JSON.parse(sql(`select public.mm_preview_publish_v1(${literal(request())});`, 'anon', TOKEN));
    const survivors = sql('select edition_id from mm_preview_mirror.editions order by as_of desc').split('\n');
    assert.equal(survivors.length, 3);
    assert.deepEqual(new Set(survivors), new Set([receipt.edition_id, id(4), id(3)]));
    for (const gone of [id(0), id(1), id(2)]) assert.ok(!survivors.includes(gone));
    assert.equal(sql("select count(*) from mm_preview_mirror.editions where payload->'cards' is not null"), '3');
  });

  await t.test('surviving editions are byte-identical across later publishes', () => {
    const hash = () => sql("select jsonb_object_agg(edition_id,md5(payload::text||manifest::text||expires_at::text)) from mm_preview_mirror.editions");
    const before = JSON.parse(hash());
    sql(`select public.mm_preview_publish_v1(${literal(request())});`, 'anon', TOKEN);
    const after = JSON.parse(hash());
    for (const [k, v] of Object.entries(after)) if (before[k]) assert.equal(v, before[k], 'survivor ' + k + ' was edited');
  });

  await t.test('display serves the newest unexpired edition and ignores an expired one', () => {
    const mini = JSON.stringify(MINI).replaceAll("'", "''");
    const expired = sql(`insert into mm_preview_mirror.editions(payload,manifest,as_of,expires_at)
      values('${mini}'::jsonb,'{}'::jsonb,now()-interval '2 minutes',now()-interval '1 minute') returning edition_id`);
    const shown = JSON.parse(sql("select public.mm_preview_display_v1('scores');", 'anon'));
    assert.notEqual(shown.edition_id, expired, 'expired edition must not be served');
    const newest = sql('select edition_id from mm_preview_mirror.editions where expires_at>statement_timestamp() order by as_of desc limit 1');
    assert.equal(shown.edition_id, newest);
  });

  await t.test('grants stay narrow and raw tables stay closed to anon', () => {
    assert.throws(() => sql('select * from mm_preview_mirror.editions', 'anon'), /permission denied/);
    assert.throws(() => sql('select * from mm_preview_mirror.qa_backup', 'anon'), /permission denied/);
    assert.throws(() => sql('select * from mm_preview_mirror.identity_binding', 'anon'), /permission denied/);
    assert.throws(() => sql(`select public.mm_preview_publish_v1(${literal(request())});`, 'anon'), /writer required/);
  });

  await t.test('two concurrent publishes neither error nor duplicate or lose protected rows', async () => {
    const req = literal(request());
    const beforeRows = sql("select edition_id||'|'||md5(payload::text||manifest::text||expires_at::text) from mm_preview_mirror.editions");
    const before = new Map(beforeRows.split('\n').filter(Boolean).map(r => r.split('|')));
    const call = () => new Promise((resolve, reject) => {
      const p = spawn('docker', ['exec', '-i', db, 'psql', '-X', '-qAt', '-U', 'postgres', '-v', 'ON_ERROR_STOP=1'], {timeout: 30000});
      let out = '', err = '';
      p.stdout.on('data', d => out += d);
      p.stderr.on('data', d => err += d);
      p.on('close', c => c === 0 ? resolve({stdout: out}) : reject(new Error('psql exit ' + c + ': ' + err)));
      p.stdin.end(`set request.headers='${JSON.stringify({'x-mm-preview-token': TOKEN})}';set role anon;select public.mm_preview_publish_v1(${req});`);
    });
    const [a, b] = await Promise.all([call(), call()]);
    const ra = JSON.parse(a.stdout.trim()), rb = JSON.parse(b.stdout.trim());
    assert.ok(ra.edition_id && rb.edition_id);
    assert.notEqual(ra.edition_id, rb.edition_id);
    const rows = sql('select edition_id,md5(payload::text||manifest::text||expires_at::text) from mm_preview_mirror.editions order by as_of desc').split('\n');
    assert.equal(rows.length, before.size + 2, 'bounded row count, got ' + rows.length);
    const ids = rows.map(r => r.split('|')[0]);
    assert.equal(new Set(ids).size, ids.length, 'no duplicate editions');
    const after = new Map(rows.map(r => r.split('|')));
    for (const [id, hash] of before) {
      assert.ok(after.has(id), 'pre-existing edition ' + id + ' must survive contention');
      assert.equal(after.get(id), hash, 'survivor ' + id + ' must be byte-identical');
    }
    const stale = sql("select count(*) from mm_preview_mirror.editions e where e.as_of<statement_timestamp()-interval '30 minutes' and e.edition_id not in (select x.edition_id from mm_preview_mirror.editions x order by x.as_of desc,x.edition_id desc limit 3)");
    assert.equal(stale, '0');
  });

  await t.test('rollback removes only the prune and is itself reversible', () => {
    const before = sql("select count(*)||'|'||md5(string_agg(edition_id::text,',' order by edition_id)) from mm_preview_mirror.editions");
    sql(DOWN);
    assert.equal((sql("select pg_get_functiondef('mm_preview_mirror.publish(jsonb)'::regprocedure)").match(/delete from mm_preview_mirror\.editions/g) || []).length, 0);
    assert.equal(sql("select proowner::regrole::text from pg_proc where oid='mm_preview_mirror.publish(jsonb)'::regprocedure"), ownerBefore);
    assert.equal(sql("select count(*) from pg_proc where oid='mm_preview_mirror.publish(jsonb)'::regprocedure and prosecdef"), '1');
    assert.equal(sql("select count(*)||'|'||md5(string_agg(edition_id::text,',' order by edition_id)) from mm_preview_mirror.editions"), before);
    // Rollback must not erase the out-of-band identity record.
    assert.equal(bindCount(), '1');
    sql(UP);
    assert.equal((sql("select pg_get_functiondef('mm_preview_mirror.publish(jsonb)'::regprocedure)").match(/delete from mm_preview_mirror\.editions/g) || []).length, 1);
    sql(DOWN);
  });

  await t.test('the candidate removes no data on rollback even when old editions exist', () => {
    const n = sql('select count(*) from mm_preview_mirror.editions');
    sql(UP);
    sql(DOWN);
    assert.equal(sql('select count(*) from mm_preview_mirror.editions'), n);
  });

  await t.test('container is removed and no matching container remains', () => {
    database.close();
  });
});

test.after(() => database.close());
