/* BOOT RECOVERY 2026-12-07 — focused failure and recovery tests for the publisher boot repair.
   Discipline per AGENTS.md: byte-extracted source (the loop and the gate are taken verbatim from
   index.html at run time, not retyped), awaited assertions, real totals. No hosted access. */
import { readFileSync } from 'node:fs';
import test from 'node:test';
import assert from 'node:assert/strict';

const src = readFileSync(new URL('../index.html', import.meta.url), 'utf8');

/* Section 1: extract the bounded recovery loop byte-for-byte from the source. */
const loopComment = src.indexOf('BOUNDED RE-READ OF ERRORED READS ONLY');
assert.ok(loopComment > 0, 'recovery comment anchor missing');
const loopStart = src.indexOf('_bootRecoveryPasses = 0;', loopComment);
assert.ok(loopStart > loopComment, 'reset line missing after comment');

assert.ok(loopStart > 0, 'recovery loop anchor missing');
const loopEndMark = '.slice(0,12);';
const loopEnd = src.indexOf(loopEndMark, loopStart);
assert.ok(loopEnd > loopStart, 'recovery loop end anchor missing');
const loopSrc = 'let _bootRecoveryPasses = 0, _bootReadErrors = [];' + String.fromCharCode(10) + src.slice(loopStart, loopEnd + loopEndMark.length);
assert.ok(loopSrc.includes('_bootRecoveryPasses >= 2'), 'pass cap not present');

/* The seed is what the FIRST pass left behind. Each test shapes it so the loop sees
   exactly the reads it should recover. */
const SEED_OK = () => [
  { data: [{ fxid: 1 }], pages: 1 },
  { data: [{ fxid: 2 }], pages: 1 },
  { data: [{ fxid: 3 }], pages: 1 },
];
const SEED_ERR = (errId) => [0, 1, 2].map((i) => i === errId
  ? { data: null, error: { message: 'HTTP 500' } }
  : { data: [{ fxid: i + 1 }], pages: 1 });
const SEED_EMPTY = () => [
  { data: [{ fxid: 1 }], pages: 1 },
  { data: [{ fxid: 2 }], pages: 1 },
  { data: [], pages: 1 },
];

function makeRunner(fetchStub, seedFn) {
  /* The loop is executed verbatim inside a function with the same parameter names it uses.
     `results` is seeded as the first pass would have left it; the stub controls every read the
     recovery loop makes from here on. The real setTimeout is passed: the loop's 2 s backoff runs
     as written, so the suite costs a few seconds. */
  const body =
    '(async function(results, COMP_IDS, fetchLeagueFixtures, fixtureDeliveryCurrent, fixtureSource,' +
    ' fixtureRawCurrent, fixtureDetachRaw, loadFixturePresentation, _fixtureDelivery, setTimeout){' +
    loopSrc +
    '\nreturn { results, passes: _bootRecoveryPasses, errors: _bootReadErrors };' +
    '})';
  // eslint-disable-next-line no-new-func
  const make = new Function('return ' + body);
  return () => make()(seedFn(), [1, 2, 3], fetchStub, () => true, null, () => true, () => {}, () => {}, null,
    (fn, ms) => setTimeout(fn, ms));
}

test('transient error recovers within the bound and the day stays issuable', async () => {
  /* competition 2 errored in the first pass; inside the loop it errors once more, then recovers */
  const tries = { 2: 0 };
const run = makeRunner(async (id) => { // stub: id 2 errors on loop reads 1-2, succeeds on 3
    if (id === 2) {
      tries[2]++;
      if (tries[2] <= 1) return { data: null, error: { message: 'statement timeout' } }; // errors on the first loop read, recovers on the second
      return { data: [{ fxid: 900 + id }], pages: 1 };
    }
    return { data: [{ fxid: 900 + id }], pages: 1 };
}, () => SEED_ERR(1));
const out = await run(); // seed: competition id 2 errored in the first pass
  assert.equal(out.passes, 2, 'two recovery passes: the first still errored, the second cleared it');
  assert.equal(out.errors.length, 0, 'no read should still be in error');
  assert.equal(out.results.length, 3);
  assert.ok(out.results.every((r) => r && !r.error && r.data.length), 'every result complete');
  assert.equal(tries[2], 2, 'competition 2 re-read exactly twice by the bounded loop');
});

test('persistent error stops at the cap and is reported, never retried forever', async () => {
  let calls = 0;
const run = makeRunner(async (id) => { // stub: id 2 always errors
    if (id === 2) { calls++; return { data: null, error: { message: 'HTTP 500' } }; }
    return { data: [{ fxid: 1 }], pages: 1 };
 }, () => SEED_ERR(1));
const out = await run(); // seed: id 2 errored; stub keeps erroring
  assert.equal(out.passes, 2, 'the bound is 2 extra passes, not more');
  assert.equal(calls, 2, 'the loop re-reads the failing competition exactly twice');
  assert.deepEqual(out.errors, [2], 'the still-errored competition is named, bounded');
});

test('empty results are never re-read by the recovery loop', async () => {
  let emptyReads = 0;
const run = makeRunner(async (id) => { // stub: id 3 returns empty again if ever read
    if (id === 3) { emptyReads++; return { data: [], pages: 1 }; } // legitimately empty (out of season)
    return { data: [{ fxid: 1 }], pages: 1 };
 }, () => SEED_EMPTY());
const out = await run(); // seed: id 3 legitimately empty, nothing errored
  assert.equal(emptyReads, 0, 'an empty result is never re-read by the recovery loop');
  assert.equal(out.passes, 0, 'no recovery pass runs when nothing ERRORED');
  assert.deepEqual(out.errors, []);
});

/* ── 2. the issuance gate: an incomplete inventory never issues the day ───────────────────── */
const gateStart = src.indexOf('  if(_tipsSeedTried === day) return;');
assert.ok(gateStart > 0, 'tipsFrozenEnsure guard anchor missing');
const gateEnd = src.indexOf('_tipsSeedTried = day;', gateStart);
assert.ok(gateEnd > gateStart);
const gateSrc = src.slice(gateStart, gateEnd + '_tipsSeedTried = day;'.length);
assert.ok(gateSrc.includes('if(_loadIssues.length || _loadShort > 0) return;'),
  'the incomplete-inventory refusal is missing from the gate');
/* Order matters: the refusal must sit BEFORE _tipsSeedTried is set, so a later complete load
   can still issue the day (one attempt per day only applies to a real attempt). */
assert.ok(gateSrc.indexOf('if(_loadIssues.length || _loadShort > 0) return;')
        < gateSrc.indexOf('_tipsSeedTried = day;'),
  'the refusal must precede the once-per-day marker');

test('gate refuses issuance while any competition read is unresolved', () => {
  /* The refusal branch is the only line this repair adds; it is re-executed here verbatim. */
  const refuse = new Function('_loadIssues', '_loadShort', 'return !!(_loadIssues.length || _loadShort > 0)');
  assert.equal(refuse(['Brazil'], 0), true, 'named load issue refuses issuance');
  assert.equal(refuse([], 2), true, 'counted shortfall refuses issuance');
  assert.equal(refuse([], 0), false, 'complete inventory allows issuance');
});

/* ── 3. presentation materialisation is untouched by the gate ─────────────────────────────── */
test('the presentation path clears the counters and is not gated', () => {
  assert.ok(src.includes('_leaguesLoadedAt=Date.now();_loadIssues=[];_bootRecoveryPasses=0;_bootReadErrors=[];_loadShort=0;'),
    'the presentation load resets the recovery counters');
  /* presentation materialisation must not consult the issuance gate */
  const pIdx = src.indexOf('_presentationUntil=Date.parse(p.expires_at)');
  assert.ok(pIdx > 0);
  const around = src.slice(Math.max(0, pIdx - 2000), pIdx + 2000);
  assert.ok(!around.includes('AN INCOMPLETE INVENTORY IS NOT A SLATE'),
    'the gate belongs to issuance only, not to presentation materialisation');
});

/* ── 4. the robot surfaces the bounded diagnostics ────────────────────────────────────────── */
test('robot readState carries the bounded boot diagnostics', () => {
  const robot = readFileSync(new URL('../robot/publish.mjs', import.meta.url), 'utf8');
  assert.ok(robot.includes('bootRecoveryPasses:'), 'readState must surface the pass counter');
  assert.ok(robot.includes('bootReadErrors:'), 'readState must surface the failed-read ids');
  assert.ok(robot.includes('journalBootBegin'), 'the boot attempt journal wiring must be present');
  assert.ok(robot.includes("p_kind: 'boot'"), 'the journal call must use kind boot');
});