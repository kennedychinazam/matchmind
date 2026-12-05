/* MM11 Stage 5B — F2 focused tests (FINAL executable revision, isolated directory, unrun).
   Question: does the candidate ever say "Checking…" without a genuine archive read in flight,
   and does a genuine in-flight read stop presenting as unavailable?

   Every state is built from the entry points the renderer actually uses:
     · presentationState / presentationStatusChip / noPickReason   — state, list chip, narrative
     · showPublishedFixture / renderPublishedAnalysis / fxCells      — the REAL hero, market
       (outcomeRows) and list chip renderers, used by A8 and A12
     · loadArchive() itself — the only code that may claim a read is happening.

   The "request" is a stubbed fetchAllRows promise the test holds unresolved on purpose. Initiation
   is proved by an `entered` counter incremented inside that stub when it is CALLED (A1, A7, A8,
   A11, A12) — never by reading the candidate-only `_archiveReadInFlight`. That counter is captured
   synchronously right after the test's own `loadArchive()` call, so a later app-started read cannot
   inflate the proof or take the release. The flag itself is touched only through `mmFlag()`, a
   `typeof`-guarded instrumentation read, so the identical file runs on R2 (no declaration) and on
   the candidate. No flag is ever WRITTEN by a test: the app's own `loadArchive` sets and clears it,
   so a test cannot manufacture the state it asserts on.

   EXPECTED R2 / CANDIDATE MATRIX (assertions never weakened to fit):
     [failing-first on R2]  A1   FAIL   PASS   presentation failure: R2 shows Unavailable for a
                                                genuinely in-flight read
     [preservation]         A2   PASS   PASS   (the withdrawn earlier candidate is out of scope;
                                                its expected failure cannot be re-verified here)
     [preservation]         A3   PASS   PASS
     [preservation]         A4   PASS   PASS
     [preservation]         A5   PASS   PASS
     [preservation]         A6   PASS   PASS
     [preservation]         A7   PASS   PASS
     [preservation]         A8   PASS   PASS   real hero/list/market/narrative, archive held
     [preservation]         A9   PASS   PASS
     [structural]           A10  PASS   PASS
     [preservation]         A11  PASS   PASS   independent Lean failure outranks a held read
     [failing-first on R2]  A12  FAIL   PASS   real hero/market/narrative on the reachable
                                                archive pending path; R2 presents Unavailable
     Candidate: all pass. Total F2 cases: 12.

   Correction 5 (safe release): every test that holds a synthetic request wraps inspection in
   try/finally so release() and `await load` always run before the page is closed.
*/
import test from 'node:test';
import assert from 'node:assert/strict';
import {open,RAW_AUTHORITY,BARE_ROW,sourceUnderTest} from './harness.mjs';

const ENV=RAW_AUTHORITY+BARE_ROW+`
  globalThis.mmPres=(fxid)=>{
    const date=new Date().toISOString().slice(0,10);
    const card={fxid:fxid||616161,lid:39,lname:'Synthetic Premier',lcountry:'Synthetic',
      date,time:'20:00',status:'NS',home:'Northside',away:'Riverside',prediction:null};
    const L={id:39,name:'Synthetic Premier',country:'Synthetic',matches:[],upcoming:[],_presentation:true};
    const f=fixturePresentationRow(card,null);L.upcoming=[f];
    return {L,f,card};
  };
  /* Feature-aware instrumentation only. R2 has no _archiveReadInFlight declaration, so a plain
     read would be a ReferenceError there. null means "this file has no such flag". */
  globalThis.mmFlag=()=>{try{return typeof _archiveReadInFlight==='undefined'?null:!!_archiveReadInFlight}catch(_){return null}};
  /* Hold every archive fetch on ONE shared unresolved promise. entered() is the proof that a
     request began; the test captures it synchronously immediately after its own loadArchive()
     call, so a later app-started read can neither inflate the proof nor steal the release. */
  globalThis.mmHold=()=>{
    let release=null,entered=0,held=null;const real=fetchAllRows;
    fetchAllRows=()=>{entered++;
      if(!held)held=new Promise(res=>{let live=true;
        release=()=>{if(!live)return;live=false;res({data:[],error:null});};});
      return held;};
    return {entered:()=>entered,release:()=>{if(release)release();},restore:()=>{fetchAllRows=real;}};
  };
  globalThis.mmTick=()=>new Promise(r=>setTimeout(r,0));
  /* Let any archive read the app itself started settle before the test takes over the fetch.
     Bounded and no-op unless the flag is currently true; on R2 mmFlag() is null, so this returns
     immediately and protects nothing there. The initiation proof does not depend on it: A1 and the
     other holders capture the entered counter synchronously before any await. */
  globalThis.mmSettle=async()=>{for(let i=0;i<20&&mmFlag()===true;i++)await new Promise(r=>setTimeout(r,0));};
`;

test('F2/A1 [failing-first on R2] a genuinely initiated, unresolved archive read renders Checking, then releases truthfully',async t=>{
  const page=await open(t);
  const r=await page.evaluate(async env=>{
    await (new Function('return (async()=>{'+env+'})()'))();const {L,f}=mmBare();
    await mmSettle();                           // let any app-started read settle first
    _archiveRead='pending';afState.archive=null;afState.leagues={};
    const held=mmHold();let load=null;
    try{
      load=loadArchive();                       // deliberately not awaited
      const initiated=held.entered();           // exact proof: this synchronous call entered the stub
      await mmTick();
      const during={read:_archiveRead,entered:initiated};
      const s=presentationState(L,f);
      const out={during,code:s.code,availability:s.availability,lean:s.lean,
        informational:s.informational,provenanceUnavailable:s.provenanceUnavailable,
        compact:presentationStatusChip(s),detail:presentationStatusChip(s,true),
        why:noPickReason(L,f)};
      held.release();await load;
      const s2=presentationState(L,f);
      out.after={read:_archiveRead,flag:mmFlag(),archive:JSON.stringify(afState.archive)};
      out.afterCode=s2.code;out.afterAvailability=s2.availability;out.afterLean=s2.lean;
      out.afterCompact=presentationStatusChip(s2);out.afterWhy=noPickReason(L,f);
      return out;
    }finally{held.release();if(load)await load;held.restore();}
  },ENV);
  assert.equal(r.during.read,'pending','the read is still pending while the promise is held');
  assert.equal(r.during.entered,1,'proof the request has begun: the held fetch was entered');
  assert.equal(r.code,'unread','still the unread archive state');
  assert.equal(r.availability,'checking','pending in flight is shown as checking');
  assert.match(r.compact,/Checking/);
  assert.match(r.detail,/Checking/);
  assert.match(r.why,/Checking prediction availability/);
  assert.equal(r.lean,null,'no Lean may be synthesized during pending');
  assert.equal(r.informational,false,'no informational probabilities during pending');
  assert.equal(r.provenanceUnavailable,false,'pending is not yet a provenance failure');
  assert.equal(r.after.read,'loaded');
  assert.notEqual(r.after.flag,true,'the in-flight flag is not left set after completion');
  assert.equal(r.after.archive,'{}','the empty result is the loaded state, not a failure');
  assert.equal(r.afterCode,'norecord','a completed read speaks for the archive');
  assert.notEqual(r.afterAvailability,'checking');
  assert.doesNotMatch(r.afterCompact,/Checking/);
  assert.equal(r.afterLean,null,'an empty archive cannot produce a Lean');
});

test('F2/A2 [preservation] pending with NO request in flight never claims Checking',async t=>{
  /* NOTE: A2 was expected to fail on the withdrawn earlier follow-up candidate. That candidate is
     out of scope for this package, so the expectation cannot be re-verified here; it is recorded
     as an expectation only. No run has been performed. On R2 and on this candidate A2 passes. */
  const page=await open(t);
  const r=await page.evaluate(async env=>{
    await (new Function('return (async()=>{'+env+'})()'))();const {L,f}=mmBare();
    _archiveRead='pending';afState.archive=null;afState.leagues={};
    const s=presentationState(L,f);
    return {flag:mmFlag(),code:s.code,lean:s.lean,provenanceUnavailable:s.provenanceUnavailable,
      compact:presentationStatusChip(s),detail:presentationStatusChip(s,true),why:noPickReason(L,f)};
  },ENV);
  assert.notEqual(r.flag,true,'no request was started, so no in-flight flag is set');
  assert.equal(r.code,'unread');
  assert.equal(r.provenanceUnavailable,true,'never attempted is an unknown provenance, not progress');
  assert.doesNotMatch(r.compact,/Checking/,'no false progress claim');
  assert.match(r.compact,/Unavailable/);
  assert.doesNotMatch(r.detail,/Checking/);
  assert.match(r.why,/has not been read on this device yet/);
  assert.equal(r.lean,null);
});

test('F2/A3 [preservation] pending transitions to failed and keeps the failed-read distinction',async t=>{
  const page=await open(t);
  const r=await page.evaluate(async env=>{
    await (new Function('return (async()=>{'+env+'})()'))();const {L,f}=mmBare();
    await mmSettle();
    _archiveRead='pending';afState.archive=null;
    const real=fetchAllRows;fetchAllRows=()=>Promise.resolve({data:null,error:{message:'synthetic denied'}});
    let load=null;
    try{
      load=loadArchive();await load;
      const s=presentationState(L,f);
      return {read:_archiveRead,flag:mmFlag(),code:s.code,
        compact:presentationStatusChip(s),why:noPickReason(L,f),lean:s.lean};
    }finally{if(load)await load;fetchAllRows=real;}
  },ENV);
  assert.equal(r.read,'failed');
  assert.notEqual(r.flag,true,'the in-flight flag is cleared on failure');
  assert.equal(r.code,'failed');
  assert.match(r.compact,/Unavailable/);
  assert.doesNotMatch(r.compact,/Checking/);
  assert.match(r.why,/could not be read/);
  assert.equal(r.lean,null,'a failed archive read cannot produce a Lean');
});

test('F2/A4 [preservation] no backend: loadArchive exits without ever claiming a read is in flight',async t=>{
  const page=await open(t);
  const r=await page.evaluate(async env=>{
    await (new Function('return (async()=>{'+env+'})()'))();const {L,f}=mmBare();
    await mmSettle();
    _archiveRead='pending';afState.archive=null;
    const real=supa;supa=null;
    let load=null;
    try{
      load=loadArchive();await load;
      const s=presentationState(L,f);
      return {read:_archiveRead,flag:mmFlag(),availability:s.availability,
        code:s.code,compact:presentationStatusChip(s),why:noPickReason(L,f)};
    }finally{supa=real;}
  },ENV);
  assert.equal(r.read,'pending');
  assert.notEqual(r.flag,true,'no request was attempted, so nothing is in flight');
  assert.notEqual(r.availability,'checking');
  assert.doesNotMatch(r.compact,/Checking/);
  assert.match(r.compact,/Unavailable/);
});

test('F2/A5 [preservation] missing current raw authority is reported as unavailable, not as checking',async t=>{
  const page=await open(t);
  const r=await page.evaluate(async env=>{
    await (new Function('return (async()=>{'+env+'})()'))();const {L,f}=mmBare();
    _fixtureDelivery.rawAllowed=false;
    _archiveRead='pending';afState.archive=null;      // never attempted: no request is begun
    const s=presentationState(L,f);
    return {code:s.code,compact:presentationStatusChip(s),why:noPickReason(L,f)};
  },ENV);
  assert.equal(r.code,'noauthority','raw authority is decided before archive state');
  assert.doesNotMatch(r.compact,/Checking/);
  assert.match(r.compact,/Unavailable/);
  assert.match(r.why,/no current access/);
});

test('F2/A6 [preservation] an expired or failed presentation edition is not a pending archive',async t=>{
  const page=await open(t);
  const r=await page.evaluate(async env=>{
    await (new Function('return (async()=>{'+env+'})()'))();
    const date=new Date().toISOString().slice(0,10);
    const card={fxid:515151,lid:39,lname:'Synthetic Premier',lcountry:'Synthetic',date,time:'20:00',
      status:'NS',home:'Northside',away:'Riverside',
      prediction:{lid:39,lname:'Synthetic Premier',home:'Northside',away:'Riverside',pick:null,
        pick_prob:null,market:null,p_home:.6,p_draw:.25,p_away:.15,xg_home:1.8,xg_away:.9,
        kickoff:date,ktime:'20:00',made_at:date+'T00:00:00Z',withheld_at:null,final_pick:null,build:355}};
    const L={id:39,name:'Synthetic Premier',country:'Synthetic',matches:[],upcoming:[],_presentation:true};
    const f=fixturePresentationRow(card,null);L.upcoming=[f];
    _presentationUntil=Date.now()-1000;                  // the edition this row came from is over
    _archiveRead='pending';afState.archive=null;         // never attempted: no request is begun
    const s=presentationState(L,f);
    return {code:s.code,compact:presentationStatusChip(s),provenanceUnavailable:s.provenanceUnavailable};
  },ENV);
  assert.equal(r.code,'failed','an expired edition is unknown, never pending');
  assert.doesNotMatch(r.compact,/Checking/);
  assert.match(r.compact,/Unavailable/);
});

test('F2/A7 [preservation] a cached Lean is excluded during pending and still works when loaded',async t=>{
  const page=await open(t);
  const r=await page.evaluate(async env=>{
    await (new Function('return (async()=>{'+env+'})()'))();const {L,f}=mmBare();
    const lean={c:'1',q:.68};
    _leans={state:'loaded',byFx:new Map([[Number(f.fxid),lean]]),record:null,edition:null};
    await mmSettle();
    _archiveRead='pending';afState.archive=null;afState.leagues={};
    const held=mmHold();let load=null;
    try{
      load=loadArchive();const initiated=held.entered();await mmTick();
      const pending=presentationState(L,f);
      held.release();await load;
      _archiveRead='loaded';afState.archive={};
      const loaded=presentationState(L,f);
      return {entered:initiated,pendingLean:pending.lean,pendingKind:pending.kind,
        pendingCached:pending.cached,pendingChip:presentationStatusChip(pending),
        loadedLean:loaded.lean?loaded.lean.c:null};
    }finally{held.release();if(load)await load;held.restore();}
  },ENV);
  assert.equal(r.entered,1,'the archive read was genuinely entered and held');
  assert.equal(r.pendingLean,null,'no Lean during a genuine pending read');
  assert.equal(r.pendingCached,false);
  assert.notEqual(r.pendingKind,'strong');
  assert.doesNotMatch(r.pendingChip,/Lean|Strong/,'pending must not suggest a recommendation');
  assert.equal(r.loadedLean,'1','the cached Lean table still works once the read is loaded');
});

test('F2/A8 [preservation] a presentation row renders its own status on the real hero, market, list and narrative while an archive read is genuinely in flight',async t=>{
  const page=await open(t);
  const r=await page.evaluate(async env=>{
    await (new Function('return (async()=>{'+env+'})()'))();
    const {L,f}=mmPres();
    _presentationUntil=Date.now()+600000;_presentationLeanSnapshot=null;
    await mmSettle();
    _archiveRead='pending';afState.archive=null;afState.leagues={};
    const surfaces=()=>({
      heroPick:$('heroPick').textContent,
      heroConf:$('heroConf').textContent,
      heroStrong:$('heroStrong').textContent,
      market:$('outcomeRows').textContent,
      list:fxCells(L,f).chip});
    const held=mmHold();let load=null;
    try{
      load=loadArchive();const initiated=held.entered();await mmTick();
      showPublishedFixture(L,f);                       // the real match-page renderer
      const during=surfaces();
      const s=presentationState(L,f);
      const state={code:s.code,compact:presentationStatusChip(s),why:noPickReason(L,f)};
      held.release();await load;
      _archiveRead='loaded';afState.archive={};
      showPublishedFixture(L,f);                       // same real renderer, archive now loaded
      const after=surfaces();
      return {entered:initiated,during,after,state};
    }finally{held.release();if(load)await load;held.restore();}
  },ENV);
  assert.equal(r.entered,1,'the archive read was genuinely entered and held');
  assert.equal(r.state.code,'norow','a card with no prediction establishes no pick');
  assert.match(r.state.compact,/No pick/);
  assert.doesNotMatch(r.state.compact,/Checking/);
  assert.match(r.state.why,/No published forecast record exists for this match/);
  assert.equal(r.during.heroPick,'No pick','the rendered hero agrees with the list chip');
  assert.equal(r.during.heroConf,'','no probability is rendered for a no-pick card');
  assert.match(r.during.heroStrong,/No published forecast record exists for this match/,'the narrative names the same status');
  assert.match(r.during.market,/No pick/,'the market/detail status agrees');
  assert.doesNotMatch(r.during.market,/Checking/);
  assert.match(r.during.list,/No pick/,'the list chip agrees');
  assert.doesNotMatch(r.during.list,/Checking/);
  for(const key of ['heroPick','heroConf','heroStrong','list'])
    assert.equal(r.after[key],r.during[key],'archive completion changes no rendered '+key);
  /* The market/detail status is compared on its status text, not byte-for-byte: the renderer may
     append bookmaker odds asynchronously, which is not a status change. */
  assert.match(r.after.market,/No pick/,'archive completion keeps the same market status');
  assert.doesNotMatch(r.after.market,/Checking|Unavailable/);
  assert.doesNotMatch(JSON.stringify(r.during),/Checking/,'no rendered surface claims a read is in progress');
});

test('F2/A9 [preservation] no-vector and out-of-scope boundaries are unchanged',async t=>{
  const page=await open(t);
  const r=await page.evaluate(async env=>{
    await (new Function('return (async()=>{'+env+'})()'))();
    _archiveRead='loaded';afState.archive={};
    const bare=mmBare();
    const noVector=presentationState(bare.L,bare.f);
    const oos=mmBare(727272,42);
    const outOfScope=presentationState(oos.L,oos.f);
    return {hasVector:noVector.hasVector,informational:noVector.informational,
      noVectorDetail:presentationStatusChip(noVector,true),noVectorWhy:noPickReason(bare.L,bare.f),
      oosCode:outOfScope.code,oosSpecific:outOfScope.specific,
      oosDetail:presentationStatusChip(outOfScope,true),oosWhy:noPickReason(oos.L,oos.f)};
  },ENV);
  assert.equal(r.hasVector,false,'a fixture with no vector has no probabilities to attribute');
  assert.equal(r.informational,false);
  assert.doesNotMatch(r.noVectorDetail,/Checking|Informational/);
  assert.equal(r.oosCode,'outofscope');
  assert.equal(r.oosSpecific,true);
  assert.match(r.oosDetail,/Not predicted here/);
  assert.match(r.oosWhy,/does not predict this competition/);
});

test('F2/A10 [structural] source under test is reported, so R2 and candidate runs are labelled',async t=>{
  const {file}=sourceUnderTest();
  assert.ok(/index\.html|DirectorRevision/.test(file),'MM_SOURCE must name the file actually served');
});

test('F2/A11 [preservation] an independent Lean failure outranks a genuinely held archive request',async t=>{
  const page=await open(t);
  const r=await page.evaluate(async env=>{
    await (new Function('return (async()=>{'+env+'})()'))();const {L,f}=mmBare();
    /* Lean failure is independent of the archive: `unavailable` includes status==='failed'
       in the archivePending region (R2 index.html:6149-6151; candidate :6150-6152) and the chip
       tests availability before any archive claim (R2 index.html:6192; candidate :6195). A held
       read must not override it with Checking. */
    _leans={state:'failed',byFx:new Map(),record:null,edition:null};
    await mmSettle();
    _archiveRead='pending';afState.archive=null;afState.leagues={};
    const held=mmHold();let load=null;
    try{
      load=loadArchive();const initiated=held.entered();await mmTick();
      const s=presentationState(L,f);
      return {entered:initiated,code:s.code,availability:s.availability,lean:s.lean,
        kind:s.kind,provenanceUnavailable:s.provenanceUnavailable,
        compact:presentationStatusChip(s),detail:presentationStatusChip(s,true),why:noPickReason(L,f)};
    }finally{held.release();if(load)await load;held.restore();}
  },ENV);
  assert.equal(r.entered,1,'the archive read was entered and held');
  assert.equal(r.code,'unread','the archive branch is the only place a held read is relevant');
  assert.equal(r.availability,'unavailable','a failed Lean read forces unavailable');
  assert.equal(r.lean,null,'no Lean is synthesized');
  assert.equal(r.kind,'none');
  assert.match(r.compact,/Unavailable/);
  assert.doesNotMatch(r.compact,/Checking|Lean|Strong/);
  assert.match(r.detail,/Unavailable/);
  assert.doesNotMatch(r.detail,/Checking|Lean|Strong/);
  assert.match(r.why,/Prediction availability could not be verified|has not been read on this device yet/);
  assert.doesNotMatch(r.why,/Checking|Lean|Strong/);
});

test('F2/A12 [failing-first on R2] the reachable pending path renders Checking in the real hero, market and narrative',async t=>{
  const page=await open(t);
  const r=await page.evaluate(async env=>{
    await (new Function('return (async()=>{'+env+'})()'))();const {L,f}=mmBare();
    /* Real renderers only: showPublishedFixture writes the hero and calls renderPublishedAnalysis;
       its hero branch picks Checking from availability (R2 index.html:3879; candidate :3881) and
       fxCells builds the list chip. No synthetic renderer is used. */
    await mmSettle();
    _archiveRead='pending';afState.archive=null;afState.leagues={};
    const held=mmHold();let load=null;
    const surfaces=()=>({heroPick:$('heroPick').textContent,heroConf:$('heroConf').textContent,
      heroStrong:$('heroStrong').textContent,market:$('outcomeRows').textContent,
      marketHtml:$('outcomeRows').innerHTML,list:fxCells(L,f).chip});
    try{
      load=loadArchive();const initiated=held.entered();await mmTick();
      showPublishedFixture(L,f);                      // the real renderer for the reachable pending path
      const during=surfaces();
      const s=presentationState(L,f);
      const state={code:s.code,availability:s.availability,compact:presentationStatusChip(s),
        afterCompact:'',why:noPickReason(L,f)};
      held.release();await load;
      _archiveRead='loaded';afState.archive={};
      showPublishedFixture(L,f);                      // same renderer, archive now loaded
      const after=surfaces();
      state.afterCompact=presentationStatusChip(presentationState(L,f));
      return {entered:initiated,during,after,state};
    }finally{held.release();if(load)await load;held.restore();}
  },ENV);
  assert.equal(r.entered,1,'the archive read was genuinely entered and held');
  assert.equal(r.state.code,'unread');
  assert.equal(r.state.availability,'checking','the candidate calls a genuine in-flight read checking');
  assert.match(r.state.compact,/Checking/);
  assert.match(r.state.why,/Checking prediction availability/);
  assert.equal(r.during.heroPick,'Checking…','the real hero states the pending status');
  assert.equal(r.during.heroConf,'');
  assert.match(r.during.heroStrong,/Checking prediction availability/,'the narrative agrees with the hero');
  assert.match(r.during.market,/Checking/,'the market/detail status agrees');
  assert.match(r.during.marketHtml,/Checking prediction availability/,'its title names the same pending status');
  assert.equal(r.during.list,'','a bare pending row has no list chip; detail surfaces carry the status');
  assert.doesNotMatch(r.during.list,/Checking/);
  assert.equal(r.after.heroPick,'No pick','a completed read releases the hero');
  assert.match(r.after.market,/No pick/);
  assert.doesNotMatch(r.after.market,/Checking/);
  assert.doesNotMatch(r.after.heroStrong,/Checking/);
  assert.doesNotMatch(r.state.afterCompact,/Checking/);
});
