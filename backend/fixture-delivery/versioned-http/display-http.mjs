// Exercises the reviewed client against live, isolated PostgREST replies.
// The caller owns the disposable database, HTTP transport, and phase transitions.
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {createInterface} from 'node:readline';
import {pathToFileURL} from 'node:url';

const candidateHash = '8f2cbad1dcd8fa4abc24c059c25a629984705c692d447172adec3d4d6672b861';
const info = {o25: 0.702, bts: 0.7};
const fixtureId = 910999;

function sourceBlock(html, start, end) {
  const a = html.indexOf(start);
  const b = html.indexOf(end, a + start.length);
  assert.ok(a >= 0 && b > a && html.lastIndexOf(start) === a, 'client source boundary');
  return html.slice(a, b);
}

function createReader(bytes, context) {
  assert.equal(createHash('sha256').update(bytes).digest('hex'), candidateHash);
  const html = bytes.toString('utf8');
  const parts = [
    sourceBlock(html, 'const PUBLIC_READ_TIMEOUT_MS=', '\n'),
    sourceBlock(html, 'async function publicReadRequest(', 'function publicReadButton('),
    sourceBlock(html, 'function fixtureDeliveryCurrent(', '\n'),
    sourceBlock(html, 'function fixtureText(', '/* Per-competition published facts'),
    sourceBlock(html, 'const _publishedCompetitions=', 'function publishedCompetition('),
    sourceBlock(html, 'async function fixtureDisplayAttempt(', '/* Two screens that must come'),
  ];
  return Function('_fixtureDelivery','supa','authUser','_cloudAccountEpoch',
    parts.join('\n') + '\nreturn {fixtureDisplayAttempt,fixtureEnvelope};'
  )(context, context.client, null, context.epoch);
}

function checkEnvelope(doc, version) {
  assert.equal(doc.version, 'matchmind-display/' + version);
  assert.equal(doc.screen, 'predictions');
  assert.equal(doc.board.rows.length, 1);
  const row = doc.board.rows[0];
  assert.equal(row.f, fixtureId);
  if (version === 2) assert.deepEqual(row.info, info);
  else assert.equal(Object.hasOwn(row,'info'), false);
  for (const field of ['leans','lean_record','odds']) assert.equal(Object.hasOwn(doc,field), false);
  assert.doesNotMatch(JSON.stringify(doc), /raw_private_odds_marker|private_raw_marker|provider_blob|RAW-UPCOMING/);
}

export async function verifyDisplayTransport({phase, html, roundTrip}) {
  assert.ok(['present','denied','missing'].includes(phase));
  const calls = [];
  const rpc = async (name,args) => {
    const {status,body} = await roundTrip('/rpc/' + name,'POST',args);
    const ok = status === 200;
    calls.push({name,status,code:ok ? null : body?.code});
    return ok ? {data:body,error:null} : {data:null,error:body};
  };
  const context = {client:{rpc},owner:null,epoch:1,screens:new Map()};
  const reader = html ? createReader(html,context) : null;
  const loadClient = () => reader.fixtureDisplayAttempt(context,'predictions',Date.now()+45000);
  const v1 = 'matchmind_display_v1', v2 = 'matchmind_display_v2';
  if (phase === 'denied') {
    if (reader) await assert.rejects(loadClient(), /^Error: Bounded display unavailable$/);
    else await rpc(v2,{screen:'predictions'});
    assert.deepEqual(calls.map(c=>c.name),[v2]);
    assert.ok([401,403].includes(calls[0].status));
    assert.equal(calls[0].code,'42501');
    assert.equal(context.screens.size,0);
  } else {
    let doc;
    if (reader) {
      doc = await loadClient();
      assert.equal(context.screens.get('predictions'),doc);
    } else {
      const current = await rpc(v2,{screen:'predictions'});
      doc = phase === 'missing' ? (await rpc(v1,{screen:'predictions'})).data : current.data;
    }
    checkEnvelope(doc, phase === 'present' ? 2 : 1);
    if (phase === 'missing') {
      assert.deepEqual(calls,[{name:v2,status:404,code:'PGRST202'},{name:v1,status:200,code:null}]);
    } else {
      assert.deepEqual(calls,[{name:v2,status:200,code:null}]);
      const legacy = await rpc(v1,{screen:'predictions'});
      assert.equal(legacy.error,null);
      checkEnvelope(reader ? reader.fixtureEnvelope(legacy.data,'predictions',1) : legacy.data,1);
      assert.equal(legacy.data.edition_id,doc.edition_id);
      const lean = await rpc('matchmind_leans_v1',{});
      const odds = await rpc('matchmind_odds_v1',{});
      for (const r of [lean,odds]) {
        assert.equal(r.error,null);
        assert.equal(r.data.edition_id,doc.edition_id);
      }
      assert.deepEqual(lean.data.leans,[{f:fixtureId,c:'BTS',q:0.7,m:'BTTS Yes'}]);
      assert.equal(lean.data.record.pending,1);
      assert.equal(odds.data.odds.length,1);
      const quote = odds.data.odds[0];
      assert.deepEqual(Object.keys(quote).sort(),['f','k','h','d','a','o15','u15','o25','u25','o35','u35','bttsy','bttsn','dc1x','dc12','dcx2','dnbh','dnba'].sort());
      assert.equal(quote.f,fixtureId);
      assert.equal(quote.o25,1.9);
      const raw = await roundTrip('/odds_snapshots?select=prices','GET',null);
      assert.ok(([401,403].includes(raw.status) && raw.body?.code==='42501') ||
        (raw.status===404 && raw.body?.code==='PGRST205'), 'private table must be unavailable');
      assert.doesNotMatch(JSON.stringify(raw.body), /raw_private_odds_marker/);
      calls.push({name:'odds_snapshots',status:raw.status,code:raw.body.code});
    }
  }
  return {result:'PASS',phase,calls};
}

// Fixed loopback destination; redirects never leave the disposable namespace.
async function loopback(path,method,body) {
  const response = await fetch('http://127.0.0.1:3000' + path,{
    method,redirect:'error',signal:AbortSignal.timeout(6000),
    headers:{'Content-Type':'application/json'},
    ...(method === 'POST' ? {body:JSON.stringify(body)} : {}),
  });
  return {status:response.status,body:await response.json()};
}

async function main() {
  const [, , phase, transport, candidate] = process.argv;
  assert.ok(['--loopback','--stdio'].includes(transport),'select --loopback or --stdio');
  const html = candidate ? await readFile(candidate) : null;
  if (transport === '--loopback') {
    console.log(JSON.stringify(await verifyDisplayTransport({phase,html,roundTrip:loopback})));
    return;
  }
  const input = createInterface({input:process.stdin,crlfDelay:Infinity});
  const replies = input[Symbol.asyncIterator]();
  try {
    const roundTrip = async(path,method,body)=>{
      process.stdout.write(JSON.stringify({request:{path,method,body}})+'\n');
      const reply = await replies.next();
      if (reply.done) throw Error('Missing HTTP transport reply');
      return JSON.parse(reply.value);
    };
    console.log(JSON.stringify(await verifyDisplayTransport({phase,html,roundTrip})));
  } finally {
    input.close();
  }
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href===import.meta.url) await main();
