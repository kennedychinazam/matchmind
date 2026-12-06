
import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { createHmac, randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { test } from 'node:test';

const repo = fileURLToPath(new URL('../../', import.meta.url));
const fixture = 'backend/fixture-delivery/';
const recovery = 'backend/publication-recovery/';
const image = 'public.ecr.aws/supabase/postgrest:v14.5';
const name = 'mm-publication-' + randomBytes(8).toString('hex');
const password = randomBytes(24).toString('hex');
const secret = randomBytes(48).toString('hex');
const publisher = '33333333-3333-4333-8333-333333333333';
const research = '44444444-4444-4444-8444-444444444444';
const expired = '55555555-5555-4555-8555-555555555555';
const ordinary = '11111111-1111-4111-8111-111111111111';
const marker = 'SYNTHETIC_PRIVATE_PUBLICATION_DETAIL';
const psql = ['psql', '-XqAt', '-U', 'postgres', '-v', 'ON_ERROR_STOP=1'];
const owned = [];
const read = file => readFileSync(join(repo, file), 'utf8');
const budget = Date.now() + 120_000;
let db;

function docker(args, input) {
  return new Promise((resolve, reject) => {
    const child = execFile('docker', args, {
      timeout: Math.max(1, Math.min(20_000, budget - Date.now())),
      maxBuffer: 4 * 1024 * 1024
    }, (error, stdout, stderr) => {
      if (error) reject(Error(args.slice(0, 2).join(' ') + ': ' + (stderr || error.code)));
      else resolve(stdout.trim());
    });
    child.stdin.on('error', () => {});
    child.stdin.end(input);
  });
}
const sql = text => docker(['exec', '-i', db, ...psql], text);
async function until(description, probe) {
  const end = Math.min(budget, Date.now() + 12_000);
  for (;;) {
    if (await probe()) return;
    if (Date.now() >= end) throw Error('Timed out: ' + description);
    await delay(150);
  }
}
async function start(args, env = {}) {
  // Avoid printing synthetic secrets in command arguments or diagnostics.
  const flags = Object.keys(env).flatMap(key => ['-e', key]);
  for (const [key, value] of Object.entries(env)) process.env[key] = value;
  try {
    const id = await docker(['run', '-d', '--rm', '--pull=never', ...flags, ...args]);
    assert.match(id, /^[0-9a-f]{64}$/);
    owned.push(id);
    return id;
  } finally {
    for (const key of Object.keys(env)) delete process.env[key];
  }
}
function token(role, sub, more) {
  const encode = value => Buffer.from(JSON.stringify(value)).toString('base64url');
  const claims = { role, sub, exp: Math.floor(Date.now() / 1000) + 600, ...more };
  const signed = encode({ alg: 'HS256', typ: 'JWT' }) + '.' + encode(claims);
  return signed + '.' + createHmac('sha256', secret).update(signed).digest('base64url');
}
async function request(path, bearer, body, schema) {
  const payload = body === undefined ? '' : JSON.stringify(body);
  const raw = [
    (body === undefined ? 'GET ' : 'POST ') + path + ' HTTP/1.0',
    'Host: localhost', 'Connection: close', 'Authorization: Bearer ' + bearer,
    ...(schema ? ['Accept-Profile: ' + schema, 'Content-Profile: ' + schema] : []),
    ...(body === undefined ? [] : ['Content-Type: application/json', 'Content-Length: ' + Buffer.byteLength(payload)]),
    '', payload
  ].join('\r\n');
  const response = await docker(['exec', '-i', db, 'bash', '-c',
    'exec 3<>/dev/tcp/127.0.0.1/3000 && cat >&3 && cat <&3'], raw);
  const status = Number(response.match(/^HTTP\/\d\.\d (\d+)/)?.[1]);
  const split = response.indexOf('\r\n\r\n');
  assert.ok(status && split >= 0, 'Expected a complete HTTP response');
  const data = JSON.parse(response.slice(split + 4));
  return { status, data };
}
const statuses = 'matchmind_publication_status_v1';
const begin = 'matchmind_publication_begin_attempt';
const finish = 'matchmind_publication_finish_attempt';
const publish = 'matchmind_publish_display_v1';
const rpc = (fn, bearer, body = {}, schema) => request('/rpc/' + fn, bearer, body, schema);
const sourceDigest = () => sql("select md5(jsonb_agg(to_jsonb(p) order by fxid)::text) from public.predictions p;");
const editionDigest = () => sql("select md5(jsonb_agg(to_jsonb(e) order by edition_id)::text) from mm_fixture_delivery.editions e;");
const countAttempts = () => sql('select count(*) from mm_publication_ops.attempts;');
const checkDenied = (response, status) => {
  assert.equal(response.status, status, JSON.stringify(response.data));
  assert.equal(response.data.code, '42501');
};

test('Publication recovery over actual local PostgREST', { timeout: 125_000 }, async t => {
  try {
    db = await start(['--name', name + '-db', '--network', 'none', 'postgres:16.6'], { POSTGRES_PASSWORD: password });
    await until('PostgreSQL final TCP startup', async () => {
      try {
        return await docker(['exec', db, 'pg_isready', '-h', '127.0.0.1', '-U', 'postgres']) !== '';
      } catch { return false; }
    });
    await sql(read(fixture + 'synthetic-bootstrap.sql'));
    await sql(read(fixture + 'PROPOSAL-up.sql'));
    const originalRpc = await sql("select md5(pg_get_functiondef('public.matchmind_publish_display_v1()'::regprocedure));");
    await sql(read(recovery + 'RECOVERY-up.sql'));
    await sql("insert into mm_fixture_delivery.principals values ('" + publisher + "', 'publisher', true, now()+interval '1 hour', 'synthetic'), ('" + research + "', 'research', true, now()+interval '1 hour', 'synthetic'), ('" + expired + "', 'publisher', true, now()-interval '1 hour', 'synthetic');");
    await start(['--name', name + '-rest', '--network', 'container:' + db, image], {
      PGRST_DB_URI: 'postgres://authenticator:' + password + '@127.0.0.1:5432/postgres',
      PGRST_JWT_SECRET: secret, PGRST_DB_SCHEMAS: 'public', PGRST_DB_ANON_ROLE: 'anon'
    });
    const anonymous = token('anon');
    const service = token('service_role');
    const enrolled = token('authenticated', publisher);
    await until('PostgREST schema ready', async () => {
      try { return (await rpc(statuses, anonymous)).status === 200; } catch { return false; }
    });
    const predictions = await sourceDigest();
    assert.match(predictions, /^[a-f0-9]{32}$/);

    await t.test('Anon and unauthorised principals cannot execute writes', async () => {
      for (const [bearer, status] of [
        [anonymous, 401], [token('authenticated', ordinary), 403],
        [token('authenticated', research), 403], [token('authenticated', expired), 403],
        [token('authenticated', ordinary, { user_metadata: { role: 'publisher' } }), 403]
      ]) {
        checkDenied(await rpc(begin, bearer), status);
        checkDenied(await rpc(finish, bearer, { p_attempt_id: ordinary, p_outcome: 'succeeded', p_edition_id: ordinary }), status);
        checkDenied(await rpc(publish, bearer), status);
      }
      assert.equal(await countAttempts(), '0');
    });

    await t.test('Enrolled publisher and service use the owning RPC', async () => {
      for (const bearer of [enrolled, service]) {
        const result = await rpc(publish, bearer);
        assert.equal(result.status, 200);
        assert.deepEqual(Object.keys(result.data).sort(), ['as_of','cards','edition_id','predictions','version']);
        assert.equal(result.data.version, 'matchmind-display/1');
        assert.match(result.data.edition_id, /^[a-f0-9-]{36}$/);
        assert.equal(await sql("select count(*) from mm_publication_ops.attempts a join mm_fixture_delivery.editions e using(edition_id) where a.outcome='succeeded' and e.edition_id='" + result.data.edition_id + "';"), '1');
      }
      assert.equal(await sourceDigest(), predictions);
    });

    await t.test('Scoped split RPC rejects a fabricated edition and preserves the reservation', async () => {
      const opened = await rpc(begin, enrolled, { p_kind: 'boot' });
      assert.equal(opened.status, 200);
      assert.equal(opened.data.allowed, true);
      const result = await rpc(finish, enrolled, { p_attempt_id: opened.data.attempt_id, p_outcome: 'succeeded', p_edition_id: ordinary });
      assert.equal(result.status, 400);
      assert.equal(result.data.code, '22023');
      assert.equal(await sql("select outcome from mm_publication_ops.attempts where kind='boot';"), 'started');
      const finished = await rpc(finish, service, { p_attempt_id: opened.data.attempt_id, p_outcome: 'failed', p_sqlstate: 'P0001' });
      assert.equal(finished.status, 200);
      assert.equal(finished.data.outcome, 'failed');
    });

    await sql("create schema mm_specialist_test; create table mm_specialist_test.mode(value text); insert into mm_specialist_test.mode values ('fail');");
    await sql("create function mm_specialist_test.on_insert() returns trigger language plpgsql security definer set search_path=pg_catalog as $$ begin if (select value from mm_specialist_test.mode)='fail' then raise exception '" + marker + "' using errcode='P0001'; else update mm_publication_ops.attempts set started_at=clock_timestamp()-interval '31 minutes' where kind='display' and outcome='started'; perform pg_advisory_xact_lock(23712, 9001); end if; return new; end $$; create trigger mm_specialist_after_edition after insert on mm_fixture_delivery.editions for each row execute function mm_specialist_test.on_insert();");

    await t.test('Failure rolls back edition, records private diagnostics and enforces backoff', async () => {
      const before = await editionDigest();
      assert.deepEqual(await rpc(publish, enrolled), { status: 200, data: { status: 'failed', reason: 'LAST_ATTEMPT_FAILED' } });
      assert.equal(await editionDigest(), before);
      assert.equal(await sourceDigest(), predictions);
      assert.equal(await sql("set role service_role; select s->'last_attempt'->>'sqlstate' || ':' || (s->'last_attempt'->>'message') from (select mm_publication_ops.status() s) x;"), 'P0001:' + marker);
      const attempts = await countAttempts();
      assert.deepEqual(await rpc(publish, service), { status: 200, data: { status: 'deferred', reason: 'BACKOFF' } });
      assert.equal(await countAttempts(), attempts);
      for (const bearer of [anonymous, enrolled, service]) {
        const result = await rpc(statuses, bearer);
        assert.equal(result.status, 200);
        assert.deepEqual(Object.keys(result.data).sort(), ['current_as_of','current_edition_id','current_expires_at','reason','state','version']);
        assert.equal(result.data.reason, 'LAST_ATTEMPT_FAILED');
        assert.doesNotMatch(JSON.stringify(result), new RegExp(marker + '|P0001'));
        for (const privateRoute of ['/rpc/status', '/attempts?select=*']) {
          assert.ok((await request(privateRoute, bearer)).status >= 400);
          const privateProfile = await request(privateRoute, bearer, undefined, 'mm_publication_ops');
          assert.equal(privateProfile.status, 406);
          assert.equal(privateProfile.data.code, 'PGRST106');
        }
      }
      assert.equal(await sql("select has_function_privilege('authenticated','mm_publication_ops.status()','execute') or has_table_privilege('authenticated','mm_publication_ops.attempts','select') or has_table_privilege('anon','mm_publication_ops.attempts','select');"), 'f');
    });

    await t.test('A live, aged run excludes replacement until commit', async () => {
      await sql("update mm_specialist_test.mode set value='lock'; update mm_publication_ops.attempts set next_retry_at=now()-interval '1 second' where kind='display' and outcome='failed';");
      const blocker = spawn('docker', ['exec', '-i', db, ...psql], { stdio: ['pipe', 'ignore', 'pipe'] });
      const terminated = new Promise((resolve, reject) => {
        blocker.once('error', reject);
        blocker.once('close', resolve);
      });
      blocker.stdin.on('error', () => {});
      blocker.stderr.on('data', data => process.stderr.write(data));
      blocker.stdin.write("begin; select pg_advisory_xact_lock(23712, 9001);\n");
      let active;
      let contender;
      try {
        const blocked = () => sql("select count(*) from pg_locks where locktype='advisory' and not granted;");
        await until('trigger blocker acquired', async () => await sql("select count(*) from pg_locks where locktype='advisory' and classid=23712 and objid=9001 and granted;") === '1');
        active = rpc(publish, enrolled);
        active.catch(() => {});
        await until('materializer blocked inside edition insertion', async () => await blocked() === '1');
        contender = rpc(begin, service);
        contender.catch(() => {});
        await until('replacement blocked behind active materializer', async () => await blocked() === '2');
      } finally {
        blocker.stdin.end('commit;\n');
        assert.equal(await terminated, 0);
      }
      const result = await active;
      const next = await contender;
      assert.equal(result.status, 200);
      assert.equal(result.data.version, 'matchmind-display/1');
      assert.equal(next.status, 200);
      assert.equal(next.data.allowed, true);
      assert.equal(await sql("select count(*) from mm_publication_ops.attempts where outcome='succeeded' and edition_id='" + result.data.edition_id + "' and finished_at-started_at>interval '30 minutes';"), '1');
      assert.equal(await sql("select count(*) from mm_publication_ops.attempts where outcome='abandoned';"), '0');
      assert.equal(await sourceDigest(), predictions);
    });

    await t.test('Expired idle reservation recovers and rollback restores the original RPC', async () => {
      await sql("drop trigger mm_specialist_after_edition on mm_fixture_delivery.editions; update mm_publication_ops.attempts set started_at=clock_timestamp()-interval '31 minutes' where kind='display' and outcome='started';");
      const result = await rpc(publish, service);
      assert.equal(result.status, 200);
      assert.equal(result.data.version, 'matchmind-display/1');
      assert.equal(await sql("select count(*) from mm_publication_ops.attempts where outcome='abandoned';"), '1');
      const before = await editionDigest();
      await sql('create table mm_publication_ops.specialist_sentinel(i int); insert into mm_publication_ops.specialist_sentinel values(17);');
      await assert.rejects(sql(read(recovery + 'RECOVERY-down.sql')), /unexpected relation/);
      assert.equal(await sql('select i from mm_publication_ops.specialist_sentinel;'), '17');
      assert.equal(await editionDigest(), before);
      await sql('alter table mm_publication_ops.specialist_sentinel set schema mm_specialist_test;');
      await sql(read(recovery + 'RECOVERY-down.sql'));
      assert.equal(await sql("select md5(pg_get_functiondef('public.matchmind_publish_display_v1()'::regprocedure));"), originalRpc);
      assert.equal(await editionDigest(), before);
      assert.equal(await sourceDigest(), predictions);
      assert.equal(await sql('select i from mm_specialist_test.specialist_sentinel;'), '17');
    });
  } finally {
    for (const id of owned.reverse()) await docker(['stop', '-t', '1', id]);
  }
});

