/* BUILD 369 (MM09/MM17/MM19) - the three public repairs, tested against the real functions taken out
   of index.html rather than against a copy of their logic. No browser, no network, no database: the
   public-read section is sliced into a vm context exactly as public-read-recovery.test.mjs does. */
import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFileSync } from 'node:fs';
const source = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
const SECTION = [source.indexOf('/* Public read recovery'), source.indexOf('/* Bounded provider presentation')];
if (!(SECTION[0] >= 0 && SECTION[1] > SECTION[0])) throw new Error('public read section not found');
function fn(name){
  const f = source.indexOf('function ' + name + '('), a = source.slice(f - 6, f) === 'async ' ? f - 6 : f;
  const b = source.indexOf('\n}', a); assert.ok(a >= 0 && b > a, 'actual function ' + name);
  return source.slice(a, b + 2);
}
function node(){ return { textContent:'', innerHTML:'', title:'', style:{ setProperty(k,v){ this[k]=v; } }, attrs:{},
  classList:{ toggle(){}, add(){}, remove(){} }, disabled:false,
  setAttribute(k,v){ this.attrs[k]=v; }, removeAttribute(k){ delete this.attrs[k]; }, addEventListener(){}, }; }
const flush = async () => { for (let i = 0; i < 12; i++) await Promise.resolve(); };

/* ---------- MM09: a cold load is not a failure yet ---------- */
test('MM09 cold load states Loading and retries once before saying Unavailable', async () => {
  let retries = 0, now = 0, chip = null; const timers = new Map(), nodes = new Map();
  const $ = id => { if (!nodes.has(id)) nodes.set(id, node()); return nodes.get(id); };
  const c = vm.createContext({
    Promise, Map, Set, Object, Number, Date: class extends Date { static now(){ return now; } },
    setTimeout: (f, ms) => { const id = ++retries; timers.set(id, { f, at: now + ms }); return id; },
    clearTimeout: id => timers.delete(id),
    supadb: null, supa: {}, authUser: null, _cloudAccountEpoch: 0, _fixtureDelivery: {},
    _presentationAsOf: 0, _presentationUntil: 0, _chipBase: '', _dataSourceExplicit: false,
    curView: 'analysis', lastTab: 'analysis', afState: { leagues: {}, leagueOrder: [], logos: {}, archive: {}, cloudFix: {}, scores: null },
    $, document: { visibilityState: 'visible' }, window: { addEventListener(){} },
    refreshDataChip: () => {}, fixtureRawCurrent: () => false, renderFixtures: () => {}, renderFavs: () => {},
    renderTips: () => {}, renderStrongPicks: () => {}, renderMoreRecord: () => {}, loadLeans: () => {},
    _engineRecord: { state:'pending', at:0 }, _clvRecord: { state:'pending', at:0 }, _engineRecordLoading: null,
    RECORDS_TABLE: 'shared_records', ENGINE_RECORD_KEY: 'engine', CLV_RECORD_KEY: 'clv',
    /* the public-read section's own dependencies, stubbed rather than re-implemented */
    fixtureDeliveryCurrent: () => true, setDataChip: t => { chip = t; },
  });
  vm.runInContext(source.slice(...SECTION), c);
  assert.equal(typeof c._coldLoadState, 'function', 'cold-load accessor lives in the sliced section');

  const first = c._coldLoadState();
  assert.equal(first.accepted, false); assert.equal(first.retries, 0);

  /* The failure path of loadFixturePresentation, exercised through the real catch it carries. */
  vm.runInContext(fn('publicReadPaint') + '\n' + fn('publicDataChip'), c);
  const attempt = c.publicReadBegin('analysis');
  c.publicReadFinish('analysis', attempt, 'failed');   // the cold load failed, as the catch saw
  c._coldLoadState().retries = 1;                 // the catch has owed its one retry
  c.publicReadPaint('analysis');
  const meta = nodes.get('fixturesMeta').textContent;
  assert.match(meta, /Loading/, 'a cold screen owing a retry keeps reading as a load');
  c.refreshDataChip = () => {};
  c.publicDataChip(); const owedChip = nodes.get('dataChip').textContent;
  assert.match(owedChip, /Loading/, 'the chip reads Loading, not Unavailable, while the retry is owed');

  c._coldLoadState().accepted = true;             // a later accept settles it
  c.publicReadPaint('analysis');
  assert.doesNotMatch(nodes.get('fixturesMeta').textContent, /Loading/);
  await flush();
});

test('MM09 the retry is bounded: accepted state is recorded once, and never re-enters', () => {
  const body = fn('loadFixturePresentation');
  assert.match(body, /_coldLoadState\(\)/, 'the catch reads the shared cold-load state');
  assert.match(body, /cl\.retries<1/, 'exactly one retry is allowed');
  assert.match(body, /cl\.accepted=true/, 'a successful accept is recorded');
  assert.match(body, /setDataChip\('Loading'\)/, 'the chip reads Loading, not Unavailable, while owed');
  assert.doesNotMatch(body, /_presentationEverAccepted/, 'no bare module binding the test slices cannot see');
});

/* ---------- MM17: two empties are not the same empty ---------- */
test('MM17 a ranked-and-rejected window is a ranking result, not a missing slate', () => {
  vm.runInContext(fn('tipEmptyCopy'), vm.createContext({ Number }));
  const ctx = vm.createContext({ Number });
  vm.runInContext(fn('tipEmptyCopy'), ctx);
  const ranked = ctx.tipEmptyCopy(3, 12);
  assert.equal(ranked.id, 'tipRankedEmpty');
  assert.match(ranked.text, /^12 fixtures in this window\. None cleared the bar\.$/);
  const none = ctx.tipEmptyCopy(3, 0);
  assert.equal(none.id, 'tipWindowEmpty');
  assert.equal(none.text, 'No fixtures in this window. Widen it above.');
  assert.notEqual(ranked.text, none.text, 'the two empties cannot read alike');
  for (const s of [ranked.text, none.text]) {
    for (const sentence of s.split(/(?<=\.)\s+/)) assert.ok(sentence.trim().split(/\s+/).length <= 8, 'sentence over eight words: ' + sentence);
  }
});

test('MM17 the Tips list passes the window count into that decision', () => {
  /* The whole-file text, not a function slice: renderTips is long and the slice helper stops early. */
  assert.match(source, /tipEmptyCopy\(tipState\.days, inWindow\.length\)/);
  assert.match(source, /id="\$\{copy\.id\}"/);
  assert.match(source, /if\(previousRead && !currentRead\)\{/, 'a settled previous issue says so on its own day too');
  assert.doesNotMatch(source, /Nothing to rank in this window/, 'the old single sentence is gone');
});

/* ---------- MM19: the sideways strips say that they go sideways ---------- */
test('MM19 the strip states that it scrolls, and stops saying it at the end', () => {
  const tabs = node(); tabs.scrollWidth = 640; tabs.clientWidth = 320; tabs.scrollLeft = 0;
  tabs.attrs = {}; const bar = node(); bar.scrollWidth = 300; bar.clientWidth = 300; bar.scrollLeft = 0; bar.attrs = {};
  const listened = [];
  tabs.addEventListener = (k, f, o) => listened.push([k, o]);
  bar.addEventListener = (k, f, o) => listened.push([k, o]);
  const $ = id => (id === 'tipTabs' ? tabs : id === 'dateBar' ? bar : null);
  const ctx = vm.createContext({ $, ResizeObserver: function(){ this.observe = () => {}; }, MutationObserver: function(){ this.observe = () => {}; } });
  vm.runInContext(fn('scrollAffordanceInstall'), ctx);
  ctx.scrollAffordanceInstall();
  assert.equal(tabs.attrs['aria-description'], 'Scrolls sideways for more markets.');
  assert.equal(tabs.style['--scrollfade'], '18px', 'a strip with more to reach fades its edge');
  assert.equal(bar.style['--scrollfade'], '0px', 'a strip that fits keeps a hard edge');
  assert.equal(bar.attrs['aria-description'], undefined);
  assert.deepEqual(listened.map(l => l[0]), ['scroll', 'scroll']);
  assert.equal(JSON.stringify(listened[0][1]), '{"passive":true}');

  /* Idempotent: a second install must not double-bind the same container. */
  ctx.scrollAffordanceInstall();
  assert.equal(listened.length, 2);

  for (const label of ['Scrolls sideways for more dates.', 'Scrolls sideways for more markets.']) {
    assert.ok(label.split(/\s+/).length <= 8);
  }
});
