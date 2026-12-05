/* MM11 Stage 5B — F4 focused tests (FINAL executable revision, isolated directory, unrun).
   Question: is the vector on screen attributed from its own lineage, never from the mere
   existence of a prediction object?

   The outcome note has exactly four mutually exclusive shapes (index.html:3846):
     'Fixture analysis · separate from this pick.'   kind mismatch
     'Original published 1X2 probabilities.'         the pick's own vector
     'Informational 1X2 · published separately.'     a valid published analysis result
     'Model probabilities.'                          a locally calculated vector
   Only the third and fourth are in scope: the director's F4 ruling replaces
   `(p||informationalPublished)?` with `informationalPublished?`.

   EXPECTED R2 / CANDIDATE MATRIX (assertions never weakened to fit):
     [failing-first on R2]  C1  FAIL  PASS  R2 attributes a local vector to the publisher
     [preservation]         C2  PASS  PASS  valid published vector still informational
     [preservation]         C3  PASS  PASS  the pick's own vector still original
     [preservation, F3 anchor] C4 PASS PASS informational without a pick: hero and list chip
                                            pass on BOTH; F3 requires no source change
     [characterisation]     C5  PASS  PASS  invalid result yields a null vector, no note
     [preservation]         C6  PASS  PASS  pure local vector says Model probabilities
     [preservation]         C7  PASS  PASS  a separate slip keeps the separate-analysis note
     [failing-first on R2]  C8  FAIL  PASS  the F4 note correction: R2 says Model probabilities
                                            for a valid published vector with no pick
     Candidate: all pass. Total F4 cases: 8.

   Reconciliation: sealed F4 had 7 cases; C8 is the split-out note assertion (C4 keeps the
   hero/list evidence). Package total is now 29 = 26 sealed + F2/A11 + F2/A12 + F4/C8.
*/
import test from 'node:test';
import assert from 'node:assert/strict';
import {open,RAW_AUTHORITY} from './harness.mjs';

const ENV=RAW_AUTHORITY+`
  globalThis.mmDetail=(opts)=>{
    opts=opts||{};
    const date=new Date().toISOString().slice(0,10);
    const base={lid:39,lname:'Synthetic Premier',home:'Northside',away:'Riverside',pick:'1',
      pick_prob:.6,market:'Winner',p_home:.6,p_draw:.25,p_away:.15,xg_home:1.8,xg_away:.9,
      kickoff:date,ktime:'20:00',made_at:date+'T00:00:00Z',withheld_at:null,final_pick:null,build:355};
    const prediction=opts.noPick?null:Object.assign({},base,opts.prediction||{});
    const analysis=opts.analysis===undefined
      ?{source:'published-football-analysis',source_at:date+'T06:00:00Z',xg_home:1.8,xg_away:.9,
        result:{p_home:.51,p_draw:.29,p_away:.2}}
      :opts.analysis;
    const card={fxid:929292,lid:39,lname:'Synthetic Premier',lcountry:'Synthetic',date,time:'20:00',
      status:'NS',home:'Northside',away:'Riverside',gh:null,ga:null,prediction,analysis};
    const L={id:39,name:'Synthetic Premier',country:'Synthetic',matches:[],upcoming:[],_presentation:true};
    const f=fixturePresentationRow(card,null);L.upcoming=[f];
    if(opts.localVector){f.pW=.55;f.pD=.27;f.pL=.18;}
    _presentationUntil=Date.now()+600000;_presentationLeanSnapshot=null;
    showPublishedFixture(L,f);
    const pArg=opts.noPick?null:(opts.pArg===undefined?prediction:opts.pArg);
    const kind=opts.kind||'prediction';
    renderPublishedAnalysis(L,f,pArg,kind);
    /* Same vector choice the renderer made, so the state assertions describe the same screen. */
    const fp=kind==='prediction'?pArg:(f._displayCard&&f._displayCard.prediction);
    const original=fp?probabilityVector(fp.p_home,fp.p_draw,fp.p_away):null;
    const ar=f._displayCard&&f._displayCard.analysis;
    const informational=!original?(ar&&ar.result
      ?probabilityVector(ar.result.p_home,ar.result.p_draw,ar.result.p_away)
      :probabilityVector(f.pW,f.pD,f.pL)):null;
    const state=presentationState(L,f,pArg,original||informational);
    return {note:$('outcomeRows').textContent,heroPick:$('heroPick').textContent,
      chip:presentationStatusChip(state),why:noPickReason(L,f),bar:$('outcomeRows').textContent};
  };
`;

test('F4/C1 [failing-first on R2] a local vector is never attributed to the publisher',async t=>{
  const page=await open(t);
  const r=await page.evaluate(async env=>{
    await (new Function('return (async()=>{'+env+'})()'))();
    /* The pick exists (so `p` is truthy) but its own 1X2 inputs are missing, and the published
       analysis result is absent: the only vector on screen is the device's local fallback. */
    const out=mmDetail({prediction:{p_home:null,p_draw:null,p_away:null},
      analysis:{source:'published-football-analysis',source_at:'2026-11-13T06:00:00Z',result:null},
      localVector:true,
      pArg:{pick:'1',pick_prob:.6,p_home:null,p_draw:null,p_away:null}});
    return {note:out.note};
  },ENV);
  assert.doesNotMatch(r.note,/Informational 1X2/,'a prediction object cannot prove vector provenance');
  assert.match(r.note,/Model probabilities\./);
});

test('F4/C2 [preservation] an issued pick with missing original inputs and a valid published vector says published',async t=>{
  const page=await open(t);
  const r=await page.evaluate(async env=>{
    await (new Function('return (async()=>{'+env+'})()'))();
    const out=mmDetail({prediction:{p_home:null,p_draw:null,p_away:null},
      pArg:{pick:'1',pick_prob:.6,p_home:null,p_draw:null,p_away:null}});
    return {note:out.note};
  },ENV);
  assert.match(r.note,/Informational 1X2 · published separately\./);
  assert.doesNotMatch(r.note,/Model probabilities\./);
});

test('F4/C3 [preservation] the issued pick’s own vector is still labelled original',async t=>{
  const page=await open(t);
  const r=await page.evaluate(async env=>{
    await (new Function('return (async()=>{'+env+'})()'))();const out=mmDetail({});return {note:out.note};
  },ENV);
  assert.match(r.note,/Original published 1X2 probabilities\./);
  assert.doesNotMatch(r.note,/Model probabilities\.|Informational 1X2/);
});

test('F4/C4 [preservation, F3 anchor] a separately published vector without a pick stays Informational in the hero and No pick in the list',async t=>{
  const page=await open(t);
  const r=await page.evaluate(async env=>{
    await (new Function('return (async()=>{'+env+'})()'))();const out=mmDetail({noPick:true});return {chip:out.chip,hero:out.heroPick};
  },ENV);
  /* F3 traceability anchor: F3 requires NO source change. Both the detailed hero and the compact
     list label are already correct on R2 and on the candidate; only the note moved to C8. */
  assert.equal(r.hero,'Informational','the detailed surface may say Informational');
  assert.match(r.chip,/No pick/,'the compact list label is preserved as ruled');
});

test('F4/C5 [characterisation] an invalid published result is a null vector, not a local fallback',async t=>{
  const page=await open(t);
  const r=await page.evaluate(async env=>{
    await (new Function('return (async()=>{'+env+'})()'))();
    const out=mmDetail({noPick:true,
      analysis:{source:'published-football-analysis',source_at:'2026-11-13T06:00:00Z',
        result:{p_home:null,p_draw:null,p_away:null}}});
    return {note:out.note};
  },ENV);
  /* `a.result ? probabilityVector(...) : local` — an INVALID result yields null, so no note is
     emitted at all. Nothing is attributed and nothing is invented. */
  assert.doesNotMatch(r.note,/Informational 1X2/);
  assert.doesNotMatch(r.note,/Model probabilities\./);
});

test('F4/C6 [preservation] a pure local vector with no prediction object says Model probabilities',async t=>{
  const page=await open(t);
  const r=await page.evaluate(async env=>{
    await (new Function('return (async()=>{'+env+'})()'))();
    const out=mmDetail({noPick:true,localVector:true,
      analysis:{source:'published-football-analysis',source_at:'2026-11-13T06:00:00Z',result:null}});
    return {note:out.note};
  },ENV);
  assert.match(r.note,/Model probabilities\./);
  assert.doesNotMatch(r.note,/Informational 1X2/);
});

test('F4/C7 [preservation] a separate issued slip is still labelled as separate from this pick',async t=>{
  const page=await open(t);
  const r=await page.evaluate(async env=>{
    await (new Function('return (async()=>{'+env+'})()'))();const out=mmDetail({kind:'slip'});return {note:out.note};
  },ENV);
  /* kind 'slip' takes the `!same` branch, which precedes both vector labels; it can never
     show an original-vector attribution, and the F4 substitution does not touch it. */
  assert.match(r.note,/Fixture analysis · separate from this pick\./);
  assert.doesNotMatch(r.note,/Informational 1X2|Original published 1X2/);
});

test('F4/C8 [failing-first on R2] a separately published vector without a pick is attributed as published, not as a local model',async t=>{
  const page=await open(t);
  const r=await page.evaluate(async env=>{
    await (new Function('return (async()=>{'+env+'})()'))();const out=mmDetail({noPick:true});return {note:out.note};
  },ENV);
  /* F4 note correction. With no pick (`p` null) and a valid published vector, R2's note selector
     `original?…:p?'Informational 1X2…':'Model probabilities.'` (index.html:3846) renders
     "Model probabilities."; the candidate keys on `informationalPublished` (:3848) and renders
     the published attribution. Same fixture as C4; only the note is asserted here. */
  assert.match(r.note,/Informational 1X2 · published separately\./);
  assert.doesNotMatch(r.note,/Model probabilities\./);
});
