/* MM11 Stage 5B — F1 focused tests (FINAL executable revision, isolated directory, unrun).
   Question: does a withheld or expired ISSUED pick stop reading as current advice, while keeping
   its exact original probability, selection, DNB identity and grading?

   Every case goes through showPublishedFixture(L,f), the same entry the match page uses, and
   reads the rendered DOM. B7 is directed observation: it pins the pre-existing invalid-probability
   text that the F1 guard deliberately does NOT repair (characterised, not fixed).

   EXPECTED R2 / CANDIDATE MATRIX (assertions never weakened to fit):
     [failing-first on R2]  B1  FAIL  PASS  withheld suffix absent on R2
     [failing-first on R2]  B2  FAIL  PASS  expired suffix absent on R2
     [preservation]         B3  PASS  PASS
     [preservation]         B4  PASS  PASS
     [preservation]         B5  PASS  PASS
     [preservation]         B6  PASS  PASS
     [characterisation]     B7  PASS  PASS  pre-existing text recorded, nothing new asserted
     [failing-first on R2]  B8  FAIL  PASS  DNB historical suffix absent on R2
     [failing-first on R2]  B9  FAIL  PASS  narrow-screen historical hero absent on R2
     Candidate: all pass. Total F1 cases: 9.
*/
import test from 'node:test';
import assert from 'node:assert/strict';
import {open,RAW_AUTHORITY} from './harness.mjs';

const ENV=RAW_AUTHORITY+`
  globalThis.mmCard=(over)=>{
    const date=new Date().toISOString().slice(0,10);
    const base={lid:39,lname:'Synthetic Premier',home:'Northside',away:'Riverside',pick:'1',
      pick_prob:.6,market:'Winner',p_home:.6,p_draw:.25,p_away:.15,xg_home:1.8,xg_away:.9,
      kickoff:date,ktime:'20:00',made_at:date+'T00:00:00Z',withheld_at:null,final_pick:null,build:355};
    const prediction=Object.assign({},base,over||{});
    return {fxid:818181,lid:39,lname:'Synthetic Premier',lcountry:'Synthetic',date,time:'20:00',
      status:(over&&over.status)||'NS',home:'Northside',away:'Riverside',prediction};
  };
  globalThis.mmShow=(over)=>{
    const card=mmCard(over),L={id:39,name:'Synthetic Premier',country:'Synthetic',
      matches:[],upcoming:[],_presentation:true};
    const f=fixturePresentationRow(card,null);L.upcoming=[f];
    _presentationUntil=Date.now()+600000;_presentationLeanSnapshot=null;
    showPublishedFixture(L,f);
    return {f,L,heroPick:$('heroPick').textContent,heroConf:$('heroConf').textContent,
      strong:$('heroStrong').textContent,bars:$('outcomeRows').textContent,
      overflow:document.documentElement.scrollWidth>innerWidth+1,
      heroConfVisible:!!($('heroConf').getClientRects().length)};
  };
`;

test('F1/B1 [failing-first on R2] a withheld issued pick keeps its exact probability and says so',async t=>{
  const page=await open(t);
  const r=await page.evaluate(async env=>{
    await (new Function('return (async()=>{'+env+'})()'))();
    const date=new Date().toISOString().slice(0,10);
    const out=mmShow({withheld_at:date+'T09:00:00Z'});
    return {heroPick:out.heroPick,heroConf:out.heroConf,bars:out.bars,strong:out.strong};
  },ENV);
  assert.equal(r.heroPick,'Northside to win','the original selection is preserved');
  assert.equal(r.heroConf,'60.0% published probability · Withheld','exact original probability, historical status');
  assert.match(r.bars,/60\.0%/,'the original issued vector is still displayed');
  assert.doesNotMatch(r.strong,/Lean|Strong/,'no grade or live recommendation is introduced');
});

test('F1/B2 [failing-first on R2] an expired issued pick reports expiry, not current advice',async t=>{
  const page=await open(t);
  const r=await page.evaluate(async env=>{
    await (new Function('return (async()=>{'+env+'})()'))();
    /* The frozen original kick-off lives in the archive row; the fixture itself has moved on to
       today, so the 48-hour void rule sees the ORIGINAL clock and the pick has expired. */
    afState.archive={818181:archiveRow({kickoff:'2026-11-01',ktime:'20:00',pick:'1',
      pick_prob:.6,market:'Winner',p_home:.6,p_draw:.25,p_away:.15,build:355})};
    const out=mmShow({kickoff:'2026-11-01',ktime:'20:00'});
    return {heroPick:out.heroPick,heroConf:out.heroConf,bars:out.bars};
  },ENV);
  assert.equal(r.heroPick,'Northside to win');
  assert.equal(r.heroConf,'60.0% published probability · Pick expired');
  assert.match(r.bars,/60\.0%/,'the original forecast is retained');
});

test('F1/B3 [preservation] a normal issued pick is byte-identical in the hero',async t=>{
  const page=await open(t);
  const r=await page.evaluate(async env=>{
    await (new Function('return (async()=>{'+env+'})()'))();const out=mmShow({});return {heroPick:out.heroPick,heroConf:out.heroConf};
  },ENV);
  assert.equal(r.heroPick,'Northside to win');
  assert.equal(r.heroConf,'60.0% published probability','no suffix on a live issued pick');
});

test('F1/B4 [preservation] withheld without a valid issued pick claims no probability',async t=>{
  const page=await open(t);
  const r=await page.evaluate(async env=>{
    await (new Function('return (async()=>{'+env+'})()'))();
    const date=new Date().toISOString().slice(0,10);
    const out=mmShow({pick:null,pick_prob:null,market:null,
      p_home:null,p_draw:null,p_away:null,withheld_at:date+'T09:00:00Z'});
    return {heroPick:out.heroPick,heroConf:out.heroConf};
  },ENV);
  assert.equal(r.heroPick,'Withheld');
  assert.equal(r.heroConf,'','nothing may be presented as a probability');
});

test('F1/B5 [preservation] a reconstructed forecast never takes the historical-status override',async t=>{
  const page=await open(t);
  const r=await page.evaluate(async env=>{
    await (new Function('return (async()=>{'+env+'})()'))();
    const date=new Date().toISOString().slice(0,10);
    const out=mmShow({build:RECONSTRUCTED,withheld_at:date+'T09:00:00Z'});
    return {heroConf:out.heroConf};
  },ENV);
  assert.doesNotMatch(r.heroConf,/Withheld|Pick expired/,'a hindsight rebuild is not an issued forecast');
});

test('F1/B6 [preservation] an exceptional fixture does not gain historical-status text',async t=>{
  const page=await open(t);
  const r=await page.evaluate(async env=>{
    await (new Function('return (async()=>{'+env+'})()'))();
    const date=new Date().toISOString().slice(0,10);
    const out=mmShow({status:'ABD',withheld_at:date+'T09:00:00Z'});
    return {heroConf:out.heroConf};
  },ENV);
  assert.doesNotMatch(r.heroConf,/Withheld|Pick expired/,'abandoned is neither withheld nor expired');
});

test('F1/B7 [characterisation] an invalid issued probability is NOT repaired by the F1 guard',async t=>{
  const page=await open(t);
  const r=await page.evaluate(async env=>{
    await (new Function('return (async()=>{'+env+'})()'))();
    const date=new Date().toISOString().slice(0,10);
    const out=mmShow({pick_prob:'x',withheld_at:date+'T09:00:00Z'});
    return {heroConf:out.heroConf};
  },ENV);
  /* Pre-existing text from showPublishedFixture itself: `pct('x')` returns the fallback
     "probability unavailable" (index.html:2621) and the same assignment appends
     " published probability" unconditionally (index.html:3937), so the rendered string keeps
     that suffix. Directed observation, not an endorsement: recorded so a later fix has a
     failing baseline rather than a silent one. */
  assert.equal(r.heroConf,'probability unavailable published probability',
    'no probability is invented for an invalid value; the pre-existing suffix remains');
  assert.doesNotMatch(r.heroConf,/Withheld|Pick expired/,'the guard does not append a status to nonsense');
});

test('F1/B8 [failing-first on R2] DNB identity, payout semantics and original vector are untouched',async t=>{
  const page=await open(t);
  const r=await page.evaluate(async env=>{
    await (new Function('return (async()=>{'+env+'})()'))();
    const date=new Date().toISOString().slice(0,10);
    const out=mmShow({pick:'1D',market:'DNB',pick_prob:.75,withheld_at:date+'T09:00:00Z'});
    return {heroPick:out.heroPick,heroConf:out.heroConf,bars:out.bars};
  },ENV);
  assert.equal(r.heroPick,'Northside (Draw No Bet)','DNB selection identity is preserved');
  assert.equal(r.heroConf,'75.0% published probability · Withheld');
  assert.match(r.bars,/60\.0%/,'the unconditional 1X2 vector is unchanged by the DNB choice');
});

test('F1/B9 [failing-first on R2] the historical hero line fits at 320px and 390px',async t=>{
  for(const width of [320,390]){
    const page=await open(t,{width});
    const r=await page.evaluate(async env=>{
      await (new Function('return (async()=>{'+env+'})()'))();
      const date=new Date().toISOString().slice(0,10);
      const out=mmShow({withheld_at:date+'T09:00:00Z'});
      return {overflow:out.overflow,visible:out.heroConfVisible,heroConf:out.heroConf};
    },ENV);
    assert.equal(r.overflow,false,`no horizontal overflow at ${width}px`);
    assert.equal(r.visible,true,`the historical status is rendered at ${width}px`);
    assert.match(r.heroConf,/Withheld/);
  }
});
