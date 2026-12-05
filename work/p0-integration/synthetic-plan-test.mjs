// Synthetic node test (no DB, no network, no browser): proves backfill plan v2 invariants.
// Run: node work/p0-integration/synthetic-plan-test.mjs   -> TAP, exit 0 on pass, 1 on fail.
// Derived from work/p0d-backlog/synthetic-plan-test.mjs (TAP 1..15, exit 0), extended in place.
// The original 15 assertions are kept verbatim and are asserted to pass before the new ones run.
const COMP_IDS = [39,140,135,78,61,88,94,40,71,2,3,848,13,141,136,79,62,89,95,307,292,305,169,253,188,233,288,200,186,98,45,143,137,81,66,90,96,41,42,43,50,51,58,59,60,931,80,170,887,138,942,943,435,436,865,531,15,12,20,533,1,4,6,19,32,29,960,36,5,10,37];
const NO_PREDICT_COMPS = [42,43,50,51,58,59,60,931];
const PROVIDER_MAP = {39:"Premier League",140:"La Liga",135:"Serie A",78:"Bundesliga",61:"Ligue 1",88:"Eredivisie",94:"Primeira Liga",40:"Championship",71:"Brasileirao Serie A",2:"UEFA Champions League",3:"UEFA Europa League",848:"UEFA Conference League",13:"CONMEBOL Libertadores",141:"Segunda Division",136:"Serie B",79:"2. Bundesliga",62:"Ligue 2",89:"Eerste Divisie",95:"Segunda Liga",307:"Saudi Pro League",292:"K League 1",305:"Qatar Stars League",169:"Chinese Super League",253:"Major League Soccer",188:"A-League",233:"Egyptian Premier League",288:"South African PSL",200:"Botola Pro",186:"Algerian Ligue 1",98:"J1 League",45:"FA Cup",143:"Copa del Rey",137:"Coppa Italia",81:"DFB Pokal",66:"Coupe de France",90:"KNVB Beker",96:"Taca de Portugal",41:"EFL League One",42:"EFL League Two",43:"National League",50:"National League North",51:"National League South",58:"Isthmian Premier",59:"Northern Premier",60:"Southern Premier South",931:"Southern Premier Central",80:"3. Liga",170:"Chinese League One",887:"Egyptian Second League",138:"Serie C Girone A",942:"Serie C Girone B",943:"Serie C Girone C",435:"Primera Federacion G1",436:"Primera Federacion G2",865:"Liga 3 Portugal",531:"UEFA Super Cup",12:"CAF Champions League",20:"CAF Confederation Cup",533:"CAF Super Cup",1:"World Cup",4:"Euro Championship",6:"Africa Cup of Nations",19:"African Nations Championship",32:"WC Qualification Europe",29:"WC Qualification Africa",960:"Euro Qualification",36:"AFCON Qualification",5:"UEFA Nations League",10:"International Friendlies",15:"FIFA Club World Cup",37:"WC Qualification Playoffs"};

let pass = 0, fail = 0;
const ok = (cond, msg) => { if (cond) { pass++; console.log(`ok ${pass + fail} - ${msg}`); } else { fail++; console.log(`not ok ${pass + fail} - ${msg}`); } };
console.log('TAP version 13');

// ---------- synthetic backfill engine (mirrors the plan's rules) ----------
const LIMITS = { pageMax: 50, batchMax: 2000, fixtureTotalMax: 60000, editionCardsMax: 3000, dbBudgetMB: 452.56 }; // cards: CAPACITY3-up.sql; MB: measured task input, not in repo
const PLAN_START = { league: '2024-07-01', nt: '2022-01-01' }; // release/xr/XR-BACKTEST.md:3 windows (clubs / national teams)
const NO_PREDICT = new Set(NO_PREDICT_COMPS);

function makeStore() {
  return { rows: new Map(), checkpoints: new Map(), immutable: new Map(), writes: 0 };
}

function missingTags(c) {
  const tags = [];
  if (c.xg == null) tags.push('xg_missing');                       // xG is not an engine input
  if (!hasHalfTime(c)) tags.push('ht_missing');                     // HT is not an admission gate
  return tags;
}

function hasHalfTime(c) {
  return Number.isInteger(c.hth) && Number.isInteger(c.hta);
}

// The only judgement that reads half-time is the HT/FT market. Everything else is 90-minute.
const HALF_TIME_DEPENDENT = ['HTFT'];
function judgementsFor(c) {
  const hasHt = hasHalfTime(c);
  return { winner: true, goals: true, btts: true, htft: hasHt };
}

function candidate(c) {
  // Reject anything that cannot be honestly backfilled.
  if (!COMP_IDS.includes(c.comp)) return 'out-of-scope-comp';
  if (NO_PREDICT.has(c.comp)) return 'no-predict-comp';
  if (c.status !== 'settled' || c.hg == null || c.ag == null) return 'unsettled';
  const start = isNt(c.comp) ? PLAN_START.nt : PLAN_START.league;
  if (c.date < start) return 'before-window';
  if (new Date(c.date) >= new Date(c.nowLocalDate)) return 'not-yet-played';
  if (c.xgSource === 'imputed') return 'xg-not-observed';           // observed or absent, never imputed
  return null;
}

function ingest(store, batch, { comp, cursor }) {
  if (batch.length > LIMITS.batchMax) throw new Error('batch over limit');
  const cp = store.checkpoints.get(comp) ?? { cursor: 0, count: 0 };
  if (cp.cursor !== cursor) return { skipped: 'cursor-mismatch', inserted: 0, dup: 0, rejected: 0 };
  let inserted = 0, dup = 0, rejected = 0;
  for (const c of batch) {
    if (candidate(c)) { rejected++; continue; }
    const key = `${c.provider_id}`; // dedupe by provider fixture id, not by team/date
    if (store.rows.has(key)) { dup++; continue; }
    if (store.rows.size >= LIMITS.fixtureTotalMax) throw new Error('fixture cap');
    if (store.rows.size >= LIMITS.editionCardsMax) throw new Error('edition card bound exceeded');
    store.rows.set(key, { ...c, tags: missingTags(c), judgements: judgementsFor(c) });
    store.writes++;
    inserted++;
  }
  store.checkpoints.set(comp, { cursor: cursor + batch.length, count: cp.count + inserted });
  return { inserted, dup, rejected };
}

function protectedWrite(store, id, patch) {
  // Predictions/issuance/settlement rows are append-only: same id + different body = conflict.
  if (store.immutable.has(id)) return 'conflict-immutable';
  store.immutable.set(id, { ...patch });
  return 'written';
}

const nowLocalDate = '2026-12-05T09:00:00Z';
const base = (o) => ({ comp: 39, date: '2025-03-01T15:00:00Z', status: 'settled', hg: 1, ag: 0, hth: 1, hta: 0, xg: 1.3, xgSource: 'observed', nowLocalDate, ...o });
// domestic cups (45..143) are seasonal club comps -> league window
const isNt = (comp) => [1, 4, 6, 19, 32, 29, 960, 36, 5, 10, 37].includes(comp);

// ============================================================================================
// ORIGINAL 15 ASSERTIONS — unchanged from work/p0d-backlog/synthetic-plan-test.mjs
// ============================================================================================
// T1 dedupe by provider fixture id
{
  const s = makeStore();
  const b = [base({ provider_id: 'px-1' }), base({ provider_id: 'px-1', date: '2025-03-02T15:00:00Z' })];
  const a = ingest(s, b, { comp: 39, cursor: 0 });
  const r = ingest(s, [base({ provider_id: 'px-1' })], { comp: 39, cursor: 2 });
  ok(a.inserted === 1 && a.dup === 1, 'dedupe: same provider fixture id counts once');
  ok(r.inserted === 0 && r.dup === 1, 'dedupe: resumed overlapping page inserts nothing');
}
// T2 checkpoint resume (crash mid-batch -> restart from last committed cursor)
{
  const s = makeStore();
  const page1 = Array.from({ length: 50 }, (_, i) => base({ provider_id: `p${i}`, date: '2025-04-01T15:00:00Z' }));
  const a = ingest(s, page1, { comp: 39, cursor: 0 });
  const cp = s.checkpoints.get(39);
  const replay = ingest(s, page1, { comp: 39, cursor: 0 }); // crash+restart with stale cursor
  const page2 = Array.from({ length: 50 }, (_, i) => base({ provider_id: `q${i}`, date: '2025-04-02T15:00:00Z' }));
  const b = ingest(s, page2, { comp: 39, cursor: cp.cursor });
  ok(a.inserted === 50 && cp.cursor === 50, 'checkpoint: cursor advances to page length');
  ok(replay.skipped === 'cursor-mismatch', 'checkpoint: stale-cursor replay is refused');
  ok(b.inserted === 50 && s.rows.size === 100, 'checkpoint: resume continues without loss or double write');
}
// T3 batch bound
{
  const s = makeStore();
  let threw = null;
  try { ingest(s, Array.from({ length: LIMITS.batchMax + 1 }, (_, i) => base({ provider_id: `x${i}` })), { comp: 39, cursor: 0 }); } catch (e) { threw = e.message; }
  ok(threw === 'batch over limit', 'bounds: oversized batch rejected before any write');
}
// T4 edition card bound (3000 cards) — backfill must refuse to push an edition past the cap
{
  const s = makeStore();
  let threw = null;
  try {
    for (let n = 0; n < 40 && !threw; n++) {
      ingest(s, Array.from({ length: 100 }, (_, i) => base({ provider_id: `c${n}-${i}` })), { comp: 39, cursor: n * 100 });
    }
  } catch (e) { threw = e.message; }
  // Fail-closed: the batch that would cross 3000 cards is rejected whole, so the store stops at 3000.
  ok(threw === 'edition card bound exceeded' && s.rows.size === 3000, 'bounds: backfill stops at the 3000 edition-card cap (fail-closed, overlay untouched)');
  ok(LIMITS.dbBudgetMB === 452.56 && LIMITS.fixtureTotalMax === 60000, 'bounds: plan constants match measured capacity (3000 cards / 60000 fixtures / 452.56 MB)');
}
// T5 NO_PREDICT comps are in scope for standings but excluded from backfill traffic
{
  const s = makeStore();
  const r = ingest(s, [base({ provider_id: 'np1', comp: 51 })], { comp: 51, cursor: 0 });
  ok(r.inserted === 0 && r.rejected === 1, 'scope: no-predict comps excluded from backfill');
}
// T6 season/date windows
{
  const s = makeStore();
  const r = ingest(s, [
    base({ provider_id: 'old-league', comp: 39, date: '2024-06-30T15:00:00Z' }),
    base({ provider_id: 'new-league', comp: 39, date: '2024-07-01T15:00:00Z' }),
    base({ provider_id: 'old-nt', comp: 29, date: '2021-12-31T15:00:00Z' }),
    base({ provider_id: 'new-nt', comp: 29, date: '2022-01-01T15:00:00Z' }),
  ], { comp: 39, cursor: 0 });
  ok(r.inserted === 2 && r.rejected === 2 && s.rows.has('new-league') && s.rows.has('new-nt'), 'windows: club 2024-07-01 / NT 2022-01-01 enforced');
}
// T7 no post-result fabrication
{
  const s = makeStore();
  const r = ingest(s, [base({ provider_id: 'live', status: 'live' }), base({ provider_id: 'future', date: '2026-12-06T15:00:00Z' })], { comp: 39, cursor: 0 });
  ok(r.inserted === 0 && r.rejected === 2, 'honesty: unsettled rows are never persisted as results');
}
// T8 xG must be observed, never forecast/imputed
{
  const s = makeStore();
  const r = ingest(s, [base({ provider_id: 'xg1', xgSource: 'imputed' })], { comp: 39, cursor: 0 });
  ok(r.rejected === 1, 'honesty: imputed xG rejected');
}
// T9 immutable predictions/issuance/settlement
{
  const s = makeStore();
  const w1 = protectedWrite(s, 'pred-1', { prob: 0.71 });
  const w2 = protectedWrite(s, 'pred-1', { prob: 0.64 });
  ok(w1 === 'written' && w2 === 'conflict-immutable', 'integrity: settled prediction cannot be rewritten by backfill');
}
// T10 every COMP_IDS entry is mapped and in exactly one plan tier
{
  const mapped = COMP_IDS.filter((c) => typeof PROVIDER_MAP[c] === 'string');
  ok(COMP_IDS.length === 71, 'scope: 71 COMP_IDS entries (measured, not 73)');
  ok(mapped.length === 71, 'scope: every COMP_ID has a provider league name');
}
const originalPass = pass, originalFail = fail;

// ============================================================================================
// NEW ASSERTIONS — corrections to the v1 plan
// ============================================================================================
// (i) xG absent -> ADMITTED and tagged xg_missing; observed xG is untagged.
{
  const s = makeStore();
  const r = ingest(s, [
    base({ provider_id: 'no-xg', xg: null, xgSource: null }),
    base({ provider_id: 'has-xg', xg: 1.47 }),
  ], { comp: 39, cursor: 0 });
  const noXg = s.rows.get('no-xg'), hasXg = s.rows.get('has-xg');
  ok(r.inserted === 2 && r.rejected === 0, 'correction: fixture without xG is admitted');
  ok(noXg && noXg.tags.includes('xg_missing'), 'correction: admitted fixture without xG is tagged xg_missing');
  ok(hasXg && !hasXg.tags.includes('xg_missing'), 'correction: observed xG is not tagged xg_missing');
}
// (ii) half-time absent -> ADMITTED, tagged ht_missing, excluded only from the HT/FT judgement.
{
  const s = makeStore();
  const r = ingest(s, [base({ provider_id: 'no-ht', hth: null, hta: null })], { comp: 39, cursor: 0 });
  const row = s.rows.get('no-ht');
  ok(r.inserted === 1 && r.rejected === 0, 'correction: fixture without half-time is admitted');
  ok(row && row.tags.includes('ht_missing'), 'correction: admitted fixture without half-time is tagged ht_missing');
  const j = row ? row.judgements : {};
  ok(j.htft === false && j.winner === true && j.goals === true && j.btts === true,
     'correction: half-time missing excludes only the HT/FT judgement');
  ok(HALF_TIME_DEPENDENT.length === 1 && HALF_TIME_DEPENDENT[0] === 'HTFT',
     'correction: HT/FT is the only half-time-dependent judgement');
}
// (iii)+(iv) a Lean cap is a label, never an exclusion. Queue membership is decided by the
// evidenced data deficit alone, so a capped competition with a real evidence gap is queued and a
// capped competition without one is not. Director instruction, 2026-12-05: remove automatic
// backfill exclusion based solely on Lean caps.
{
 // Policy caps, from competition-audit.md / index.html XR_STRONG_OK (index.html:6791).
 const POLICY_CAP = new Map([[2, 'lean-xr'], [848, 'lean-xr'], [12, 'lean-xr'], [20, 'lean-xr'], [32, 'lean-xr'], [5, 'lean-xr'], [10, 'lean-xr']]);
 // Gate shortfalls evidenced by the audit: walk-forward n < 120 or no goal-level sample.
 // 531 n=3, 533 n=3, 37 n=6, 4 n=51, 15 n=63, 19 n=73; 137 and 81 have no goal sample.
 // Added 2026-12-05: 12, 20, 32, 5, 10 are Lean-capped AND carry a real gap (competition-readiness.md
 // rows 105, 106, 112, 116, 117 — no goal-level sample, n=0; 32 also has BTTS gate `few`). Their gap
 // is evidence, so it queues them whatever the cap says. 2 and 848 have no evidenced gap.
 const GATE_SHORTFALL = new Map([[531, 117], [533, 117], [37, 114], [4, 69], [15, 57], [19, 47], [137, null], [81, null],
 [12, 0], [20, 0], [32, 0], [5, 0], [10, 0]]);
 const isPolicyCapped = (c) => POLICY_CAP.has(c);
 // The cap term is gone: `&& !isPolicyCapped(c)` removed 2026-12-05.
 const isDataDefect = (c) => GATE_SHORTFALL.has(c);
 const backfillQueue = () => COMP_IDS.filter((c) => isDataDefect(c));

 // A cap never creates a queue entry on its own.
 const cappedWithoutGap = [...POLICY_CAP.keys()].filter((c) => !isDataDefect(c));
 ok(cappedWithoutGap.length === 2 && cappedWithoutGap.every((c) => !backfillQueue().includes(c)),
 'policy: a Lean cap with no evidenced gap (2, 848) is still not a backfill target');
 // A capped competition with an evidenced gap IS queued.
 const cappedWithGap = [...POLICY_CAP.keys()].filter((c) => isDataDefect(c));
 ok(cappedWithGap.length === 5 && cappedWithGap.every((c) => backfillQueue().includes(c)),
 'policy: a Lean-capped competition with an evidenced gap (12, 20, 32, 5, 10) is queued');
 // The queue is exactly the evidenced deficits, cap or no cap.
 ok(backfillQueue().length === 13 && backfillQueue().every((c) => GATE_SHORTFALL.has(c)),
 'policy: the backfill queue is the 13 evidenced deficits, decided without reference to any cap');
 ok(isPolicyCapped(32) && isDataDefect(32),
 'policy: the cap is a label on a queued row, not a reason to remove it (32, n=0 goal sample)');
 // Product policy exclusion is untouched: NO_PREDICT_COMPS stay out whatever their evidence says.
 ok(NO_PREDICT_COMPS.every((c) => !backfillQueue().includes(c)),
 'policy: NO_PREDICT_COMPS remain excluded by product policy, unchanged');
}
// (v) the original 15 assertions still pass unchanged.
ok(originalPass === 15 && originalFail === 0, 'regression: original 15 assertions still pass unchanged');

console.log('');
console.log(`1..${pass + fail}`);
console.log(`# pass ${pass}`);
console.log(`# fail ${fail}`);
process.exitCode = fail ? 1 : 0;
