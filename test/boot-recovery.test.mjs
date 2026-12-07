import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createContext, runInContext, Script } from 'node:vm';
import test from 'node:test';

const base = resolve(process.env.MM_BOOT_CANDIDATE || resolve(import.meta.dirname, '..'));
const html = readFileSync(resolve(base, 'index.html'), 'utf8');
const robot = readFileSync(resolve(base, 'robot/publish.mjs'), 'utf8');

function extract(source, name) {
  const pattern = new RegExp('^(?:async )?function ' + name + '\\([^\\r\\n]*\\)\\{?[^\\r\\n]*\\r?\\n[\\s\\S]*?^}', 'gm');
  const matches = [...source.matchAll(pattern)];
  assert.equal(matches.length, 1, name);
  return matches[0][0];
}

const source = names => names.map(name => extract(html, name)).join('\n');
const ids = [1, 2, 3, 4, 5, 6, 7];
const empty = () => ({data: [], error: null});
const failed = () => ({data: null, error: Error('synthetic 500')});
const ok = id => ({data:[{lid:id, lname:'League '+id, date:'2026-12-08', time:'12:00', status:'NS',
  fxid:id, home:'Home '+id, away:'Away '+id}], error:null, pages:1});

function boot(read, changes = {}) {
  const calls = [], delays = [];
  const client = {};
  let pending = 0, peak = 0, now = 1, active = true, raw = true;
  const vm = createContext({
    supa:client, authUser:{id:'publisher'}, _cloudAccountEpoch:1, _personalOwner:'publisher',
    COMP_IDS:ids, LEAGUE_FETCH_BATCH:3, _fixtureInventory:null, _fixtureDelivery:{},
    fixtureAccess:async () => raw,
    fixtureDeliveryCurrent:c => !!c && active && c.client===client && c.epoch===vm._cloudAccountEpoch,
    fixtureRawCurrent:() => raw,
    fixtureDetachRaw:() => {},
    publicReadState:() => ({state:'pending'}),
    loadFixturePresentation:async () => {vm.presentationLoads++;},
    presentationLoads:0,
    _leaguesLoadedAt:1, _loadIssues:[], _loadShort:0, _bootRecoveryPasses:0, _bootReadErrors:[],
    _archiveRead:'loaded', _loadKept:0, _truncated:[], _gateThin:new Set(), _histLanded:new Set(),
    afState:{leagues:{},leagueOrder:[],archive:{},logos:{}},
    archiveTimer:null, _leanTimer:null, archiveQueue:new Map(), driftQueue:new Map(),
    _leanQueue:new Map(), _leanSent:new Set(), _histBackfillRunning:false, _histJoinDropped:0,
    clearTimeout:() => {}, setTimeout:(fn,ms) => {
      if(ms===2000){delays.push(ms); now+=ms; queueMicrotask(fn);}
    },
    todayStrLocal:() => '2026-12-07',
    Date: class extends Date { static now(){return now;} },
    loadCompMeta:async () => {}, loadSharedMeasures:async () => {}, loadBoard:async () => {},
    loadLeans:async () => {}, loadSharedRecords:() => {}, loadArchive:async () => {},
    histLoad:async () => ({}), historySettleCutoff:() => '2026-12-01', histReadFrom:() => '2026-12-01',
    cacheCutoff:() => '2026-01-01', COMP_META:{}, HIST_JOINED:new Set(), histNeedsRefill:() => false,
    histSave:() => {}, joinHistory:() => 0, _leanFt:false,
    LEAGUE_BLOBS:false, gateCensusReset:() => {}, registerLeagueDampen:() => {},
    isFin:() => false, canonStatus:s => s, providerExtras:() => ({}), fixtureVenue:() => null,
    applyGatePass:() => {vm.gatePasses++;return true;}, gatePasses:0,
    backfillSettledHistory:async () => {vm.historyStarts++;}, historyStarts:0, TIPS_SEED_WAIT_MS:900000,
    dailySharedLoad:async () => {}, tipsFrozenEnsure:() => {}, refreshDataChip:() => {},
    renderBacktestLeagues:() => {}, refreshSkills:() => {vm.skillStarts++;}, skillStarts:0,
    gradeFromHistory:() => {}, saveState:() => {}, lastTab:'data',
    fetchLeagueFixtures:async id => {
      calls.push(id);
      peak=Math.max(peak,++pending);
      try {
        await Promise.resolve();
        return await read(id,calls.filter(value=>value===id).length,{
          invalidate:()=>{active=false;}, revoke:()=>{raw=false;}, advance:ms=>{now+=ms;}
        });
      } finally { pending--; }
    },
    ...changes
  });
  runInContext(source(['fixtureInventoryCurrent','loadCloudLeagues']), vm);
  return {vm,calls,delays,peak:()=>peak, run:force=>vm.loadCloudLeagues(force)};
}

test('all three read phases reuse the established concurrency cap', async () => {
  const h=boot((_id,n)=>n<4?failed():empty());
  await h.run(true);
  assert.equal(h.peak(),3);
  assert.equal(h.calls.length,28);
  assert.deepEqual(h.delays,[2000,2000]);
  assert.equal(h.vm._bootRecoveryPasses,2);
  assert.deepEqual(Array.from(h.vm._bootReadErrors),[]);
  assert.equal(h.vm.fixtureInventoryCurrent(),true);
});

test('successful empties receive only the original retry; failed reads recover selectively', async () => {
  const h=boot((id,n)=>id===2 && n<4?failed():empty());
  await h.run(true);
  assert.equal(h.calls.filter(id=>id===2).length,4);
  assert.ok(ids.filter(id=>id!==2).every(id=>h.calls.filter(call=>call===id).length===2));
  assert.equal(h.vm.fixtureInventoryCurrent(),true);
});

test('persistent error names the missing competition, keeps old display and starts no downstream work', async () => {
  const h=boot(id=>id===2?failed():empty());
  const cached={id:2,name:'Prior league',upcoming:[{fxid:20}]};
  h.vm.afState.leagues[2]=cached;
  await h.run(true);
  await h.run(false);
  assert.equal(h.calls.filter(id=>id===2).length,4);
  assert.deepEqual(Array.from(h.vm._bootReadErrors),[2]);
  assert.deepEqual(Array.from(h.vm._loadIssues),['Prior league']);
  assert.equal(h.vm.afState.leagues[2],cached);
  assert.equal(h.vm._fixtureInventory.state,'failed');
  assert.equal(h.vm.fixtureInventoryCurrent(),false);
  assert.deepEqual([h.vm.gatePasses,h.vm.historyStarts,h.vm.skillStarts],[0,0,0]);
});

test('missing responses fail closed and elapsed budget launches no further requests', async () => {
  const malformed=boot(id=>id===1?{data:null,error:null}:empty());
  await malformed.run(true);
  assert.equal(malformed.vm._fixtureInventory.state,'failed');
  assert.deepEqual(Array.from(malformed.vm._bootReadErrors),[1]);
  const deadline=boot((_id,_n,c)=>{c.advance(90000);return failed();});
  await deadline.run(true);
  assert.deepEqual(deadline.calls,[1,2,3]);
  assert.deepEqual(deadline.delays,[]);
  assert.equal(deadline.vm._fixtureInventory.state,'failed');
});

test('source change stops new batches and does not commit old diagnostics', async () => {
  const h=boot((id,_n,c)=>{if(id===1)c.invalidate();return failed();});
  await h.run(true);
  assert.deepEqual(h.calls,[1,2,3]);
  assert.deepEqual(Array.from(h.vm._bootReadErrors),[]);
  assert.equal(h.vm.fixtureInventoryCurrent(),false);
});

test('raw grant expiry stops new batches and falls back to presentation', async () => {
  const h=boot((id,_n,c)=>{if(id===1)c.revoke();return failed();});
  await h.run(true);
  assert.deepEqual(h.calls,[1,2,3]);
  assert.equal(h.vm.presentationLoads,1);
  assert.equal(h.vm.fixtureInventoryCurrent(),false);
});

test('a successful empty result replaces stale upcoming rows without failing readiness', async () => {
  const h=boot(()=>empty());
  h.vm.afState.leagues[6]={id:6,name:'Resting',upcoming:[{fxid:600}]};
  await h.run(true);
  assert.equal(h.vm.afState.leagues[6],undefined);
  assert.equal(h.vm._loadShort,0);
  assert.equal(h.vm.fixtureInventoryCurrent(),true);
});

test('mixed inventory retains a current active fixture beside legitimately empty competitions', async () => {
  const h=boot(id=>id===1?ok(id):empty());
  await h.run(true);
  assert.equal(h.vm._fixtureInventory.state,'ready',h.vm._fixtureInventory.error);
  assert.equal(h.vm.afState.leagues[1].upcoming[0].fxid,1);
  assert.equal(h.vm.afState.leagues[2],undefined);
  assert.equal(h.vm._loadShort,0);
});

test('a failed archive read cannot authorize fresh issuance', async () => {
  const h=boot(()=>empty(),{_archiveRead:'pending',loadArchive:async()=>{h.vm._archiveRead='failed';}});
  await h.run(true);
  assert.equal(h.vm._fixtureInventory.state,'failed');
  assert.equal(h.vm.fixtureInventoryCurrent(),false);
});

test('concurrent triggers coalesce and a subsequent load invalidates the old generation', async () => {
  let release;
  const waiting=new Promise(r=>{release=r;});
  const h=boot(async()=>{await waiting;return empty();});
  const first=h.run(true);
  const original=h.vm._fixtureInventory;
  await h.run(true);
  assert.equal(h.vm._fixtureInventory,original);
  release();
  await first;
  assert.equal(h.vm.fixtureInventoryCurrent(original),true);
  await h.run(true);
  assert.equal(h.vm.fixtureInventoryCurrent(original),false);
  assert.equal(h.vm.fixtureInventoryCurrent(),true);
  h.vm._cloudAccountEpoch++;
  assert.equal(h.vm.fixtureInventoryCurrent(),false);
});

function writes(state='ready') {
  const effects=[];
  const live={state,day:'2026-12-07'};
  const supa={rpc:async name=>{effects.push(name);return {data:{version:'matchmind-display/1',edition_id:'a',as_of:'2026-12-07'}};},
    from:table=>({upsert:()=>{effects.push(table);return {error:null};},insert:()=>{effects.push(table);return {error:null};}})};
  const vm=createContext({
    _fixtureInventory:live, fixtureDeliveryCurrent:()=>true, fixtureRawCurrent:()=>true,
    todayStrLocal:()=> '2026-12-07', FIXTURE_PRIVATE_TABLES:new Set(['predictions','daily_slips','shared_records']),
    fixtureAccess:async()=>true, isPublisher:()=>true, cloudEnabled:()=>true, supa, authUser:{id:'p'}, _cloudAccountEpoch:1,
    _leaguesLoadedAt:1, _tipsSeedTried:null, _sharedSlips:{loaded:true,day:'2026-12-07'},
    _loadIssues:[], _loadShort:0, tipsSharedRow:()=>null, dailySharedLoad:async()=>{}, renderTips:()=>{},
    TIPS_FREEZE_TABS:[], TIPS_FREEZE_TOP:1, RECORDS_TABLE:'shared_records', BOARD_RECORD_KEY:'board', APP_BUILD:369,
    BOARD_AHEAD:7, clearTimeout:()=>{}, _leanTimer:null, flushLeans:async()=>{}, boardBuild:()=>({n:1}),
    loadBoard:async()=>{}, _boardKept:0, _boardRecord:{state:'loaded'}, fixtureText:()=>true, loadLeans:async()=>{},
    dailyOddsEnsure:async()=>{}, bankerOf:()=>({prob:.8,pick:'1X',f:{fxid:1,date:'2026-12-07'}}),
    dailyRealPrice:()=>1.5, DAILY_SHARED_MIN_BUILD:297, archiveWritable:()=>true, LEAN_TABLE:'lean_picks',
    _leanQueue:new Map(), _leanSent:new Set(), archiveQueue:new Map(), driftQueue:new Map(),
    _publisherAuthority:{}, credentialContext:()=>({})
  });
  runInContext(source(['fixtureInventoryCurrent','fixtureTable','tipsFrozenEnsure','tipsFrozenSeed','bankerFrozenSeed',
    'dailySharedSeed','dailySharedSeedRow','boardPublish','sharedRecordsPublish','sharedClvPublish',
    'predictionWriteContext','predictionWriteCurrent','flushPredictionArchive','flushLeans','aiShadowRun']),vm);
  return {vm,effects,live};
}

test('loading and failed inventory refuse authoritative writes and preserve the Tips retry marker', async () => {
  for(const state of ['loading','failed']){
    const {vm,effects}=writes(state);
    vm.tipsFrozenEnsure();
    assert.equal(vm._tipsSeedTried,null);
    assert.equal(await vm.bankerFrozenSeed('2026-12-07'),false);
    assert.equal(await vm.dailySharedSeed('2026-12-07'),false);
    assert.equal(await vm.dailySharedSeedRow('2026-12-07'),false);
    for(const f of ['boardPublish','sharedRecordsPublish','sharedClvPublish','aiShadowRun'])assert.equal((await vm[f]()).ok,false);
    await vm.flushPredictionArchive();
    await vm.flushLeans();
    assert.ok((await vm.fixtureTable('predictions').upsert([])).error);
    assert.deepEqual(effects,[]);
  }
});

test('source mutation across awaits stops Banker, board RPC and private write dispatch', async () => {
  const {vm,effects,live}=writes();
  vm.dailyOddsEnsure=async()=>{vm._fixtureInventory={...live};};
  assert.equal(await vm.bankerFrozenSeed('2026-12-07'),false);
  vm.fixtureAccess=async()=>{vm._fixtureInventory={...live};return true;};
  assert.ok((await vm.fixtureTable('predictions').upsert([])).error);
  assert.deepEqual(effects,[]);
  vm.fixtureAccess=async()=>true;
  vm.loadBoard=async()=>{vm._fixtureInventory={...live};};
  assert.equal((await vm.boardPublish()).ok,false);
  assert.deepEqual(effects,['shared_records']);
});

test('current inventory preserves banker, board and display publication; stale local legs are refused', async () => {
  const {vm,effects}=writes();
  assert.equal(await vm.bankerFrozenSeed('2026-12-07'),true);
  const row={build:369,odds:1.5,legs:[{fxid:2,d:'2026-12-07',h:'H',a:'A',code:'1X'}]};
  assert.equal(await vm.dailySharedSeedRow('2026-12-07',{key:'safe'},row,[]),false);
  assert.equal(await vm.dailySharedSeedRow('2026-12-07',{key:'safe'},row,
    [{f:{fxid:2,date:'2026-12-07',home:'H',away:'A'},code:'1X'}]),true);
  assert.equal((await vm.boardPublish()).ok,true);
  assert.deepEqual(effects,['daily_slips','daily_slips','shared_records','matchmind_publish_display_v1']);
});

test('robot rejects terminal partial or stale boot on first poll and bounds pending readiness', async () => {
  for(const inventory of ['failed','stale','unsupported','loading','ready']) {
    let elapsed=0, polls=0;
    const vm=createContext({DRY_RUN:false,LOAD_TIMEOUT_MS:1200000,POLL_MS:5000,QUIET_MS:60000,
      Date:{now:()=>elapsed},readState:()=>{},log:()=>{},sleep:async ms=>{elapsed+=ms;}});
    runInContext(['checkInventory','waitSettled'].map(name=>extract(robot,name)).join('\n'),vm);
    const page={evaluate:async()=>{polls++;return {inventory,loadedAt:1,backfillRunning:false,queued:0,drift:0,
      competitions:0,expected:53,bootReadErrors:[7]};}};
    if(inventory==='ready')assert.equal((await vm.waitSettled(page,'boot')).inventory,'ready');
    else await assert.rejects(vm.waitSettled(page,'boot'),/fixture inventory unavailable/);
    assert.equal(polls,inventory==='ready'?13:inventory==='loading'?25:1);
  }
});

test('fixture pages attach the boot abort signal and report timed-out reads', async () => {
  let used, aborted=false;
  const q={};
  for(const key of ['select','eq','gte','lte','lt','order','range'])q[key]=()=>q;
  q.abortSignal=signal=>{used=signal;signal.addEventListener('abort',()=>{aborted=true;});return new Promise(()=>{});};
  const vm=createContext({supa:{},authUser:{id:'p'},_cloudAccountEpoch:1, fixtureAccess:async()=>true,
    fixtureDeliveryCurrent:()=>true, fixtureRawCurrent:()=>true, LEAGUE_BLOBS:false, LEAN_VIEW:'fixtures_lean',
    leanHasFt:async()=>true, LEAGUE_COLS_SLIM:'fxid', fixtureTable:()=>q, _histSince:{},
    cacheCutoff:()=> '2026-01-01', leagueAheadCutoff:()=> '2026-12-31', PAGE:1000,
    PUBLIC_READ_TIMEOUT_MS:20, AbortController,setTimeout,clearTimeout});
  runInContext(source(['publicReadRequest','fetchLeagueFixtures']),vm);
  const result=await vm.fetchLeagueFixtures(1,undefined,undefined,undefined,Date.now()+1000);
  assert.match(result.error.message,/deadline exceeded/);
  assert.equal(used.aborted,true);
  assert.equal(aborted,true);
});

test('app syntax, boot diagnostics and display journal boundary', () => {
  const inline=[...html.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/gi)].map(m=>m[1]).filter(s=>s.trim());
  assert.ok(inline.length);
  inline.forEach((body,i)=>new Script(body,{filename:'index-inline-'+i+'.js'}));
  assert.match(robot,/bootRecoveryPasses:/);
  assert.match(robot,/bootReadErrors:/);
  assert.doesNotMatch(robot,/journalBoot|publicationEditionId|matchmind_publication_(?:begin_attempt|finish_attempt|status_v1)/);
  assert.match(html,/supa\.rpc\('matchmind_publish_display_v1'/);
  assert.match(html,/_leaguesLoadedAt=Date\.now\(\);_loadIssues=\[\];_bootRecoveryPasses=0;_bootReadErrors=\[\];_loadShort=0;/);
});
