/* MatchMind — THE PUBLISHER ROBOT (2026-09-14, Ken's ruling "go with A").

   WHY IT EXISTS. A pick reaches the public record (`predictions`) only when a SIGNED-IN device opens
   the app: INSERT is `authenticated` only, on purpose (SQL ledger row 25), because anonymous inserts
   would let anyone forge the audit record M15 rests on. So the CLV sample grew with Ken's app opens,
   not with time: 129 picks archived on 2026-09-08, three on 2026-09-14.

   WHAT IT DOES, AND WHAT IT NEVER DOES. It opens the LIVE app in a headless browser, signed in as the
   publisher account. From build 324 that account is the ONLY writer of the shared bars
   (`competition_measures`): the app measures every competition and writes the result, and the robot waits
   for that pass, then reopens the app so a fresh boot publishes from the bars just written — the same bars
   every device reads. It then opens the Smart Bet tab so the app issues the day's shared slips (from build
   325 only the publisher may), and asks the app to write the one engine record every device shows. It NEVER
   computes, writes or edits a pick, a bar or a figure itself: the engine that publishes is the engine
   users run, so there is no second copy to drift (the signature defect: one correction, two surfaces).

   BUILD 330 adds one step: it also asks the app to write the CLOSING-LINE record (`shared_records` key
   `clv`), computed by the app's own `m15Fetch`/`m15Build` - the implementation M15's seven reads were
   validated against (893 of 893 rows at read 7).

   THE CLOSING-LINE STEP IS NON-FATAL, ON PURPOSE. It runs after the picks, the bars and the engine
   record are already published. A display figure that failed to compute must not mark a run that
   published correctly as failed - and the app draws NOTHING rather than something stale, so the
   failure is visible in the product too, not only in this log.

   CREDENTIALS come only from the environment (GitHub Actions secrets) and are never printed.

   EXIT CODE: 0 when the app loaded, the shared bars were written and read back, and it published without
   an archive error (zero new picks can be a correct answer). Non-zero when it could not sign in, was not
   the publisher, a shared write failed, the bars did not load, it could not load, found duplicates, or the
   app reported an archive failure. MM_DRY_RUN=1 runs signed out for local testing and fails only if the
   app does not load. */
import { chromium } from 'playwright-core';
import { appendFileSync } from 'node:fs';
import { openPublisherBrowser } from './session.mjs';

const APP_URL  = process.env.MM_APP_URL || 'https://kennedychinazam.github.io/matchmind/';
const SUPA_URL = 'https://toqfdrcjzwnlydqekude.supabase.co';
const SUPA_KEY = 'sb_publishable_wrXk5NFfWkrCdLgiQsaMHg_7lRPeO4-';   // the public key the app itself ships
const EMAIL    = process.env.MM_PUBLISHER_EMAIL || '';
const PASSWORD = process.env.MM_PUBLISHER_PASSWORD || '';
const CHANNEL  = process.env.MM_CHANNEL || 'chrome';
const DRY_RUN  = process.env.MM_DRY_RUN === '1';
const TIMEZONE = 'Africa/Lagos';               // the day the app computes is the day its readers live in
const LOAD_TIMEOUT_MS = 20 * 60 * 1000;        // a cold profile reads five seasons of history
const MEASURE_TIMEOUT_MS = 70 * 60 * 1000;     // build 324: a full measurement pass over every competition
const SLIPS_TIMEOUT_MS = 5 * 60 * 1000;        // build 325: shared history + today's rows + prices
const QUIET_MS = 60 * 1000;                   // settled = loaded, backfill idle, queues empty, for a full minute
const POLL_MS = 5 * 1000;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/* ROBOT617 FIX (2026-12-18). Ken: "Write fix order".
   WHY. On 13, 14 and 16 Dec the run stopped with "the board was not written: Bounded public display
   publication failed". The board itself WAS saved and read back. What failed was the app's call to
   matchmind_publish_display_v1, which builds the public edition. The robot runs as the signed-in
   publisher, and the database stops a signed-in call after 8 seconds. About 1 in 4 editions takes
   longer than that (up to 17 s), so the call was cut off and rolled back. The database timer
   matchmind-display-refresh builds the same edition every 5 minutes with no such limit, and it never failed.
   WHAT THIS DOES. Only for that exact error: wait up to 7 minutes for an edition the refresh built AFTER
   the board was saved, then carry on to Smart Bet. If none appears, the run still fails, as before.
   Any other board error still stops the run at once. */
const DISPLAY_FAILED = 'Bounded public display publication failed';
const DISPLAY_WAIT_MS = Number(process.env.MM_DISPLAY_WAIT_MS) || 7 * 60 * 1000;
const DISPLAY_POLL_MS = Number(process.env.MM_DISPLAY_POLL_MS) || 20 * 1000;

async function waitForRefreshEdition(page, failed) {
  const since = Date.now();
  log('WARN: the board was saved but the display call did not finish; waiting for the 5-minute refresh to publish it', { error: failed.error });
  const deadline = since + DISPLAY_WAIT_MS;
  let last = null;
  while (Date.now() < deadline) {
    await sleep(DISPLAY_POLL_MS);
    last = await page.evaluate(async () => {
      try {
        if (typeof supa === 'undefined' || !supa) return { err: 'no client' };
        const r = await supa.rpc('matchmind_publication_status_v1', {});
        if (r.error) return { err: String(r.error.code || r.error.message || 'rpc error').slice(0, 80) };
        const d = r.data || {};
        return { state: d.state || null, asOf: d.current_as_of || null };
      } catch (e) { return { err: String((e && e.message) || e).slice(0, 80) }; }
    });
    const t = last && last.asOf ? Date.parse(last.asOf) : NaN;
    if (last && last.state === 'current' && Number.isFinite(t) && t > since + 2000) {
      const now = await page.evaluate(async () => {
        try { if (typeof loadLeans === 'function') await loadLeans(); } catch (e) { /* same as boardPublish: leans reload is best effort */ }
        const b = (typeof _boardRecord !== 'undefined' && _boardRecord) ? _boardRecord : null;
        const p = b && b.payload;
        return { state: b ? b.state : null, rows: p && Number.isFinite(p.n) ? p.n : null, ahead: p ? p.ahead : null,
                 notPassed: p ? p.notPassed : null, noBars: p ? p.noBars : null };
      });
      if (now.state !== 'loaded') return { ok: false, error: 'the refresh published an edition but the board is not loaded: ' + now.state };
      return { ok: true, rows: now.rows, ahead: now.ahead, notPassed: now.notPassed, noBars: now.noBars,
               display: 'refresh', waitedSec: Math.round((Date.now() - since) / 1000), editionAsOf: last.asOf };
    }
  }
  return { ok: false, error: failed.error + '; no newer edition from the 5-minute refresh within '
    + Math.round(DISPLAY_WAIT_MS / 60000) + ' min (last status ' + JSON.stringify(last) + ')' };
}
const log = (msg, extra) => console.log(new Date().toISOString() + '  ' + msg + (extra ? '  ' + JSON.stringify(extra) : ''));

async function publisherCounts(page, day) {
  // Counts are privileged diagnostics, not a reason to retain public base-table grants.
  // Keep the session/token in the browser; return three scalars, never source rows.
  return page.evaluate(async (day) => {
    const empty = () => ({ predictions:null, slipsToday:null, sharedBars:null });
    try {
      if (!supa || !authUser || !isPublisher()) return empty();
      const client=supa, user=authUser, owner=user.id, epoch=_cloudAccountEpoch;
      const current=()=>supa===client && authUser===user && authUser.id===owner && _cloudAccountEpoch===epoch;
      const session=await client.auth.getSession();
      const s=session.data && session.data.session;
      if (session.error || !current() || !s || !s.user || s.user.id!==owner || typeof s.access_token!=='string' || !s.access_token) return empty();
      const access=await client.rpc('matchmind_fixture_access_v1', {});
      if (!current() || access.error || !access.data || access.data.version!=='matchmind-fixture-access/1' || access.data.raw_allowed!==true) return empty();
      const specs=[['predictions','fxid',null],['daily_slips','day',day],['competition_measures','lid',null]];
      const values=[];
      for (const [table,col,date] of specs) {
        if (!current()) return empty();
        let q=client.from(table).select(col,{count:'exact',head:true});
        q=date ? q.eq('day',date) : q.not(col,'is',null);
        const result=await q;
        if (!current()) return empty();
        values.push(!result.error && Number.isSafeInteger(result.count) && result.count>=0 ? result.count : null);
      }
      return {predictions:values[0],slipsToday:values[1],sharedBars:values[2]};
    } catch { return empty(); }
  }, day);
}

async function openApp(page) {
  await page.goto(APP_URL, { waitUntil: 'domcontentloaded', timeout: 120000 });
  await page.waitForFunction(() => typeof APP_BUILD !== 'undefined' && typeof supa !== 'undefined' && !!supa,
    null, { timeout: 120000, polling: 1000 });
}

/* The app's own globals, read, never written. */
function readState() {
  let matches = 0, duplicates = 0;
  for (const L of Object.values(afState.leagues || {})) {
    const seen = new Set();
    for (const m of (L.matches || [])) {
      matches++;
      const k = m.date + '|' + m.home + '|' + m.away;
      if (seen.has(k)) duplicates++; else seen.add(k);
    }
  }
  const shared = typeof _measuresState !== 'undefined';
  return {
    build: APP_BUILD,
    competitions: Object.keys(afState.leagues || {}).length,
    expected: COMP_IDS.length,
    matches, duplicates,
    backfillRunning: !!_histBackfillRunning,
    loadedAt: typeof _leaguesLoadedAt !== 'undefined' ? _leaguesLoadedAt : 0,
    queued: archiveQueue.size, drift: driftQueue.size,
    signedIn: !!authUser,
    archiveFailed: archiveFailed || null,
    archiveDenied: !!archiveDenied,
    loadIssues: (typeof _loadIssues !== 'undefined' && Array.isArray(_loadIssues)) ? _loadIssues.slice(0, 12) : null, // PROPOSAL 2026-12-07: name the failed boot reads in the timeout report
    bootRecoveryPasses: (typeof _bootRecoveryPasses !== 'undefined') ? _bootRecoveryPasses : null, // BOOT RECOVERY 2026-12-07: bounded pass counter
    bootReadErrors: (typeof _bootReadErrors !== 'undefined' && Array.isArray(_bootReadErrors)) ? _bootReadErrors.slice(0, 12) : null, // BOOT RECOVERY 2026-12-07: bounded failed-read ids
    inventory: typeof _fixtureInventory === 'undefined' ? 'unsupported'
      : typeof fixtureInventoryCurrent === 'function' && fixtureInventoryCurrent() ? 'ready'
      : typeof fixtureDeliveryCurrent === 'function' && _fixtureInventory && fixtureDeliveryCurrent(_fixtureInventory)
        ? (_fixtureInventory.state === 'ready' ? 'stale' : _fixtureInventory.state) : 'pending',
    inventoryError: typeof _fixtureInventory !== 'undefined' && _fixtureInventory ? _fixtureInventory.error || null : null,
    loadShort: typeof _loadShort === 'undefined' ? null : _loadShort,
    archiveRows: afState.archive ? Object.keys(afState.archive).length : null,
    // build 324 — the shared bars
    sharedBars: shared,
    publisher: shared ? isPublisher() : false,
    measuresState: shared ? _measuresState : null,
    sharedRows: shared ? Object.keys(SHARED_MEASURES).length : null,
    engineComps: Object.values(afState.leagues || {})
      .filter(L => L && (L.sport || 'football') === 'football' && (L.matches || []).length >= 15).length,
    skillRunning: !!_skillTimer,
    measuresPassDone: shared ? _measuresPassDone : 0,
    measuresWritten: shared ? _measuresWritten : 0,
    measuresWriteFailed: shared ? _measuresWriteFailed : 0,
    // build 325 — the shared records
    sharedRecords: typeof sharedRecordsPublish === 'function',
    sharedClv: typeof sharedClvPublish === 'function',          // build 330
    sharedBoard: typeof boardPublish === 'function',            // build 336
    aiShadow: typeof aiShadowRun === 'function',                // build 339
    slipDay: typeof slipDaySet === 'function',                  // build 384
    slipsReady: typeof _slipHist !== 'undefined'
      ? (!!_slipHist.loaded && !!_sharedSlips.loaded && !!_dailyOdds.loaded) : false,
    issuedRowsToday: (typeof _sharedSlips !== 'undefined' && _sharedSlips.loaded) ? (_sharedSlips.rows || []).length : null,
  };
}

/* BUILD 325 — the Smart Bet tab issues a card only once the shared history, today's rows and today's prices
   are in hand; until then it paints a waiting state and seeds nothing. */
async function waitSlips(page) {
  const t0 = Date.now();
  while (Date.now() - t0 < SLIPS_TIMEOUT_MS) {
    const s = await page.evaluate(readState);
    checkInventory(s, 'slips', t0);
    if (s.slipsReady && (DRY_RUN || s.inventory === 'ready')) { log('slips: ready', { secs: Math.round((Date.now() - t0) / 1000), issuedRowsToday: s.issuedRowsToday }); return s; }
    await sleep(POLL_MS);
  }
  throw new Error(`the Smart Bet tab did not finish loading within ${SLIPS_TIMEOUT_MS / 60000} minutes`);
}

function checkInventory(state, label, started) {
  if (DRY_RUN) return;
  if (['failed', 'stale', 'unsupported'].includes(state.inventory)
      || (state.inventory !== 'ready' && Date.now() - started >= 120000)) {
    throw new Error(`${label}: fixture inventory unavailable: ` + JSON.stringify(state));
  }
}

async function waitSettled(page, label) {
  const t0 = Date.now();
  let quietSince = null, s = null, lastLog = 0;
  while (Date.now() - t0 < LOAD_TIMEOUT_MS) {
    s = await page.evaluate(readState);
    if (Date.now() - lastLog >= 60000) {
      lastLog = Date.now();
      log(`${label}: waiting`, { inventory: s.inventory, competitions: s.competitions,
        matches: s.matches, queued: s.queued, drift: s.drift, loadIssues: s.loadIssues,
        recoveryPasses: s.bootRecoveryPasses, readErrors: s.bootReadErrors });
    }
    checkInventory(s, label, t0);
    /* A REFUSED ARCHIVE ENDS THE WAIT. Once the database refuses a write, the app stops flushing for the
       session (`archiveWritable()` is false) and its queue never drains, so waiting for an empty queue
       would sit out the whole timeout and then fail with the wrong reason. Found by the signed-out dry
       run, 2026-09-14. The caller reports `archiveDenied` as the failure. */
    if (s.archiveDenied) {
      if (!DRY_RUN) throw new Error(`${label}: archive write refused`);
      log(`${label}: the database refused the archive write; not waiting for the queue`, { queued: s.queued });
      return s;
    }
    const settled = s.loadedAt > 0 && !s.backfillRunning && s.queued === 0 && s.drift === 0
      && (DRY_RUN ? s.competitions >= Math.floor(s.expected * 0.9) : s.inventory === 'ready');
    if (settled) {
      if (quietSince == null) quietSince = Date.now();
      if (Date.now() - quietSince >= QUIET_MS) {
        log(`${label}: settled`, { secs: Math.round((Date.now() - t0) / 1000), competitions: s.competitions, matches: s.matches,
                                   measuresState: s.measuresState, sharedRows: s.sharedRows });
        return s;
      }
    } else {
      quietSince = null;
    }
    await sleep(POLL_MS);
  }
  throw new Error(`${label}: the app did not settle within ${LOAD_TIMEOUT_MS / 60000} minutes: ` + JSON.stringify(s));
}

/* BUILD 324 — the publisher's measurement pass writes every competition's bar to the shared record.
   Done = the app stamped the pass complete AND nothing has been measured for a full minute. */
async function waitMeasured(page) {
  const t0 = Date.now();
  let quietSince = null, s = null, lastLog = 0;
  while (Date.now() - t0 < MEASURE_TIMEOUT_MS) {
    s = await page.evaluate(readState);
    if (Date.now() - lastLog > 60000) {
      log('measures: in progress', { written: s.measuresWritten, failed: s.measuresWriteFailed, running: s.skillRunning });
      lastLog = Date.now();
    }
    checkInventory(s, 'measures', t0);
    const done = (DRY_RUN || s.inventory === 'ready') && s.measuresPassDone > 0 && !s.skillRunning;
    if (done) {
      if (quietSince == null) quietSince = Date.now();
      if (Date.now() - quietSince >= QUIET_MS) {
        log('measures: pass complete', { secs: Math.round((Date.now() - t0) / 1000), written: s.measuresWritten,
                                         failed: s.measuresWriteFailed, sharedRows: s.sharedRows, engineComps: s.engineComps });
        return s;
      }
    } else {
      quietSince = null;
    }
    await sleep(POLL_MS);
  }
  throw new Error(`the shared measurement pass did not finish within ${MEASURE_TIMEOUT_MS / 60000} minutes: ` + JSON.stringify(s));
}

/* BUILD 326 FIX (Ken, 2026-09-16: "both fixes"). The scheduled run of 2026-09-15 20:17 UTC died here: after the
   measurement pass it reopened the app, allowed the session 60 s to come back, and threw when it had not — having
   already signed in, published a pick and written all 53 bars. A reopen is exactly when a cookie jar can come back
   empty, so this waits longer and, if the session is still missing, signs in again through the app's own client
   before giving up. It never prints the credentials. */
const AUTH_WAIT_MS = 3 * 60 * 1000;
async function ensureSignedIn(page, label) {
  try {
    await page.waitForFunction(() => !!authUser, null, { timeout: AUTH_WAIT_MS, polling: 1000 });
    return 'session restored';
  } catch (e) {
    if (!EMAIL || !PASSWORD) throw new Error(`${label}: no session, and no credentials to sign in with`);
    log(`${label}: no session after ${AUTH_WAIT_MS / 60000} min; signing in again`);
    const err = await page.evaluate(async ([e2, p]) => {
      const { error } = await supa.auth.signInWithPassword({ email: e2, password: p });
      return error ? String(error.message) : null;
    }, [EMAIL, PASSWORD]);
    if (err) throw new Error(`${label}: sign-in refused: ` + err);
    await openApp(page);
    await page.waitForFunction(() => !!authUser, null, { timeout: 60000, polling: 1000 });
    return 'signed in again';
  }
}

/* BUILD 326 FIX, CORRECTED BY THE RUN LOG (Ken pasted it 2026-09-16). The 2026-09-15 20:17 UTC run did NOT fail waiting
   for the session: its reopen's `page.goto` never reached `domcontentloaded` in 120 s. The app has no `beforeunload`
   handler, so the cause is not a blocked unload; the same reopen worked in the next two runs, so it is intermittent (a
   slow response, or an old page that would not let go). Whatever the cause, one stalled navigation must not throw away a
   run that has already written every bar: the reopen retries, and from the second attempt on it uses a brand-new page
   and closes the old one. */
const REOPEN_ATTEMPTS = 3;
function watchPage(p) {
  p.on('pageerror', (e) => log('page error: ' + String((e && e.message) || e).slice(0, 300)));
  return p;
}
async function reopenApp(ctx, page, label) {
  let last = null;
  for (let attempt = 1; attempt <= REOPEN_ATTEMPTS; attempt++) {
    try {
      if (attempt === 1) { await openApp(page); return page; }
      log(`${label}: reopen attempt ${attempt} of ${REOPEN_ATTEMPTS} on a fresh page`, { error: String((last && last.message) || last).slice(0, 200) });
      const fresh = watchPage(await ctx.newPage());
      await openApp(fresh);
      try { await page.close(); } catch (e) { /* the stalled page may already be gone */ }
      return fresh;
    } catch (e) {
      last = e;
    }
  }
  throw new Error(`${label}: the app did not reopen after ${REOPEN_ATTEMPTS} attempts: ` + String((last && last.message) || last).slice(0, 300));
}

/* BUILD 384 (NEXTDAY-20261222-01). Ken, 2026-12-21: "it needs to come in before the earliest time zone in the world."
   A Lagos day starts in UTC+14 at 10:00 UTC the day before. The run that STARTS between 08:00 and 12:00 UTC (the
   database timer's 09:17 UTC slot, 10:17 Lagos; up to 12:00 so a late GitHub start still issues it) issues the
   NEXT Lagos day's cards after everything else it does. The hour is read when the run starts, not when it gets here.
   MM_SLIP_NEXT_DAY=1 forces it (a manual rehearsal), MM_SLIP_NEXT_DAY=0 stops it. The app does the issuing with its
   own code: the robot only sets the day (slipDaySet, publisher-only, next day only), opens Smart Bet, waits, and
   sets the day back. A failure here fails the run, so the failure issue is opened while there is still time. */
function nextDayWanted() {
  if (process.env.MM_SLIP_NEXT_DAY === '1') return true;
  if (process.env.MM_SLIP_NEXT_DAY === '0') return false;
  const h = ND_RUN_START.getUTCHours();
  return h >= 8 && h < 12;
}
const ND_RUN_START = new Date();
function lagosNextDay(today) {
  const d = new Date(today + 'T12:00:00Z'); d.setUTCDate(d.getUTCDate() + 1);
  return d.toISOString().slice(0, 10);
}
async function issueNextDay(page, today) {
  const day = lagosNextDay(today);
  const set = await page.evaluate((d) => slipDaySet(d), day);
  if (!set || !set.ok) throw new Error('the app refused the next slip day ' + day + ': ' + JSON.stringify(set));
  log('next-day slips: day set', { day });
  try {
    await page.evaluate(() => { tipState.days = 0; tipState.tab = 'smart'; renderTips(); });
    const t0 = Date.now();
    let s = null;
    while (Date.now() - t0 < SLIPS_TIMEOUT_MS) {
      s = await page.evaluate((d) => ({
        day: slipToday(),
        shared: !!_sharedSlips.loaded && _sharedSlips.day === d,
        odds: !!_dailyOdds.loaded && _dailyOdds.day === d,
        agree: typeof _aiAgree === 'undefined' ? true : (!!_aiAgree.loaded && _aiAgree.day === d),
        agreeUsable: typeof aiAgreeUsable === 'function' ? aiAgreeUsable(d) : false,
        inventory: typeof fixtureInventoryCurrent === 'function' && fixtureInventoryCurrent(),
      }), day);
      if (s.day !== day) throw new Error('the slip day moved during the next-day pass: ' + s.day);
      if (s.shared && s.odds && s.agree && s.inventory) break;
      await sleep(POLL_MS);
    }
    if (!(s && s.shared && s.odds && s.agree)) throw new Error('the next-day Smart Bet tab did not finish loading within '
      + (SLIPS_TIMEOUT_MS / 60000) + ' minutes: ' + JSON.stringify(s));
    await sleep(20000);
    await page.evaluate(() => { renderTips(); });
    await sleep(15000);
    const issued = await page.evaluate(async (d) => {
      const r = await dailySharedFetch(d), rows = r.rows || [], why = {};
      /* BUILD 395 - why a Safe or Value card is missing, asked while the app is still on that day (see cardAudit) */
      for (const t of ['safe', 'value']) if (!r.error && !rows.some(x => x.tier === t && (x.legs || []).length)) {
        try { why[t] = typeof cardMissingWhy === 'function' ? cardMissingWhy(t, rows) : null; } catch (e) { why[t] = null; }
      }
      return { error: r.error || null, tiers: rows.map(x => x.tier + ':' + (x.legs || []).length + ':' + x.build).sort(), why };
    }, day);
    nextDayWhy = issued.why;
    log('next-day slips', { day, agreementUsable: s.agreeUsable, issued });
    if (issued.error) throw new Error('could not read back the next-day slips: ' + issued.error);
    if (!issued.tiers.length) log('WARN: no card was issued for ' + day + ' (no fixtures, or none passed the rules)');
    return { day, agreementUsable: s.agreeUsable, tiers: issued.tiers };
  } finally {
    await page.evaluate(() => { try { slipDaySet(null); renderTips(); } catch (e) { /* the page closes next */ } });
    log('next-day slips: day set back');
  }
}

/* BUILD 395 - THE CARD CHECK. Ken, 2026-12-27: "ensure this mistake never happens again (skipping safe card), put it on
   record." STANDING RULE: after every run, passed or failed, read back the Safe and Value rows of today and of tomorrow.
   A missing row is written to the publisher issue with its reason (the report-failure job reads the two outputs below).
   Tomorrow is due only from the run that starts at 08:00 UTC or later (nextDayWanted); before that it says "not due yet".
   It only reads. It never issues a card, never fails a run that published, and stops after CARD_CHECK_MS. */
const CARD_CHECK_MS = 60 * 1000;
let nextDayWhy = null;
const cardText = (v) => String(v == null ? '' : v).replace(/[^\s@]+@[^\s@]+/g, '(hidden)').replace(/[\r\n`]+/g, ' ').slice(0, 300);
async function cardAudit(page, today, failure) {
  const h = ND_RUN_START.getUTCHours();
  const days = [{ day: today, name: 'Today', due: true }, { day: lagosNextDay(today), name: 'Tomorrow', due: nextDayWanted() || (h >= 12 && h < 23) }];
  const lines = [];
  let missing = 0;
  for (const d of days) {
    if (!d.due) { lines.push(d.name + ' (' + d.day + '): not due yet.'); continue; }
    let r = null;
    try {
      r = await Promise.race([page.evaluate(async (day) => {
        const wait = (ms) => new Promise((ok) => setTimeout(ok, ms));
        const t0 = Date.now();
        let q = null, raw = false;
        /* One failed read is not a missing card. An answer from the public copy (no publisher access) counts as a failed try. */
        for (let n = 0; n < 3; n++) {
          let x = null, ok = true;
          try {
            x = await Promise.race([(async () => {
              if (typeof fixtureAccess === 'function') ok = !!(await fixtureAccess());
              return dailySharedFetch(day);
            })(), wait(15000).then(() => ({ error: 'the read took too long' }))]);
          } catch (e) { x = { error: String((e && e.message) || e) }; }
          const own = ok && (typeof fixtureRawCurrent !== 'function' || !!fixtureRawCurrent());
          if (!q || !x.error) { q = x; raw = own; }
          if (!x.error && own) break;
          if (n < 2) await wait(3000);
        }
        const rows = q.rows || [], out = { error: q.error || null, have: {}, why: {}, raw };
        for (const t of ['safe', 'value']) out.have[t] = rows.some(x => x.tier === t && (x.legs || []).length > 0);
        /* after a stopped next-day step the prices in hand can still be tomorrow's; this only reads */
        if (!out.error && !(out.have.safe && out.have.value) && slipToday() === day && typeof dailyOddsEnsure === 'function') {
          try { await Promise.race([dailyOddsEnsure(), wait(Math.max(0, Math.min(20000, 55000 - (Date.now() - t0))))]); } catch (e) { /* the reason below says so */ }
        }
        for (const t of ['safe', 'value']) {
          if (!out.error && !out.have[t] && slipToday() === day && typeof cardMissingWhy === 'function') {
            try { out.why[t] = cardMissingWhy(t, rows); } catch (e) { /* the fallback words below are used */ }
          }
        }
        return out;
      }, d.day), sleep(CARD_CHECK_MS).then(() => ({ error: 'no answer from the app' }))]);
    } catch (e) { r = { error: String((e && e.message) || e) }; }
    if (!r || r.error) {
      missing++;
      lines.push(d.name + ' (' + d.day + '): the cards could not be read (' + cardText(r && r.error) + ').' + (failure ? ' The run stopped: ' + cardText(failure) : ''));
      continue;
    }
    for (const t of ['safe', 'value']) {
      const name = t === 'safe' ? 'Safe' : 'Value';
      if (r.have[t]) { lines.push(d.name + ' (' + d.day + '): ' + name + ' is issued.'); continue; }
      missing++;
      if (r.raw === false) {
        lines.push(d.name + ' (' + d.day + '): ' + name + ' is not confirmed. Only the public copy could be read, and it can be a few minutes old.'
          + (d.day !== today && nextDayWhy && nextDayWhy[t] ? ' From the next-day step: ' + cardText(nextDayWhy[t]) : '') + (failure ? ' The run stopped: ' + cardText(failure) : ''));
        continue;
      }
      const why = r.why[t] || (d.day !== today && nextDayWhy && nextDayWhy[t])
        || (d.day !== today && !nextDayWanted() ? 'the 09:17 UTC run did not issue it. The 23:17 UTC run tries again.' : '');
      lines.push(d.name + ' (' + d.day + '): ' + name + ' is MISSING. ' + (failure ? 'The run stopped: ' + cardText(failure) + ' ' : '')
        + (why ? cardText(why) : failure ? '' : 'The app gave no reason.'));
    }
  }
  return { missing, text: lines.map((x) => '- ' + x.trim()).join('\n') };
}
async function reportCards(page, today, failure) {
  let a = null;
  try { a = await cardAudit(page, today, failure); }
  catch (e) { a = { missing: 1, text: '- The card check itself failed: ' + cardText((e && e.message) || e) }; }
  log((a.missing ? 'WARN: card check, something is missing' : 'card check: Safe and Value are in place') + '\n' + a.text);
  if (!process.env.GITHUB_OUTPUT) return a;
  try { appendFileSync(process.env.GITHUB_OUTPUT, 'missing=' + (a.missing ? 'true' : 'false') + '\nreport<<MM_CARDS_END\n' + a.text + '\nMM_CARDS_END\n'); }
  catch (e) { log('WARN: the card check could not be handed to the issue job'); }
  return a;
}

async function main() {
  if (!DRY_RUN && (!EMAIL || !PASSWORD)) throw new Error('MM_PUBLISHER_EMAIL and MM_PUBLISHER_PASSWORD must be set');
  const today = new Date().toLocaleDateString('en-CA', { timeZone: TIMEZONE });
  let before = { predictions:null, slipsToday:null, sharedBars:null };
  log('start', { app: APP_URL, dryRun: DRY_RUN, channel: CHANNEL, today, before });

  const {browser,context:ctx} = await openPublisherBrowser(chromium,CHANNEL,TIMEZONE);
  let code = 0, page = null, failure = null;   // build 395 - both are read by the card check in `finally`
  try {
    page = watchPage(ctx.pages()[0] || await ctx.newPage());
    await openApp(page);

    if (!DRY_RUN) {
      const hasSession = await page.evaluate(async () => {
        const { data } = await supa.auth.getSession();
        return !!(data && data.session);
      });
      if (!hasSession) {
        const err = await page.evaluate(async ([e, p]) => {
          const { error } = await supa.auth.signInWithPassword({ email: e, password: p });
          return error ? String(error.message) : null;
        }, [EMAIL, PASSWORD]);
        if (err) throw new Error('sign-in refused: ' + err);
        log('signed in; reopening so the whole boot runs as the publisher');
        await openApp(page);
      }
      await ensureSignedIn(page, 'boot');
      before = await publisherCounts(page, today);
      log('authorized count baseline', before);
    }

    let record = null, clv = null, board = null, aiShadow = null, nextDay = null;
    const boot = await waitSettled(page, 'boot');

    if (!DRY_RUN) {
      if (!boot.sharedBars) throw new Error('the live app is older than build 324: it has no shared bars to write');
      if (!boot.publisher) throw new Error('signed in, but not as the publisher account, so the shared bars cannot be written');
      if (!boot.sharedRecords) throw new Error('the live app is older than build 325: it has no shared record to write');
      /* Build 324 — measure and write every competition's bar, then publish from what was written. */
      const measured = await waitMeasured(page);
      if (measured.measuresWriteFailed) throw new Error(measured.measuresWriteFailed + ' shared measurement write(s) failed');
      log('reopening so a fresh boot publishes from the shared bars just written', { written: measured.measuresWritten });
      page = await reopenApp(ctx, page, 'republish');
      await ensureSignedIn(page, 'republish');
      const republish = await waitSettled(page, 'republish');
      if (republish.measuresState !== 'loaded') throw new Error('the shared bars did not load on the republish boot: ' + republish.measuresState);
      if (republish.sharedRows < republish.engineComps) {
        throw new Error(`only ${republish.sharedRows} shared bars for ${republish.engineComps} competitions with an engine`);
      }
      /* BUILD 326 FIX — THE RECORD IS WRITTEN HERE, BEFORE THE SMART BET STEP, and that order is the fix. It depends
         only on the archive, not on the slips, and on 2026-09-15 a failure after this point left every device reading a
         record 13 hours stale. Whatever happens to the slips, the record every device shows is already current. */
      record = await page.evaluate(() => sharedRecordsPublish());
      log('shared engine record', record);
      if (!record || !record.ok) throw new Error('the shared engine record was not written: ' + (record && record.error));
      /* BUILD 330 - the closing-line number every device shows. Ken's ruling of 2026-09-20 took M17 off
         M15 and required this figure to be published instead of gated on, so the app must be able to say
         it. Guarded on the function existing, because this script also runs against an older live app. */
      if (boot.sharedClv) {
        clv = await page.evaluate(() => sharedClvPublish());
        if (clv && clv.ok) log('shared CLV record', clv);
        else log('WARN: the closing-line record was not written (the run continues): ' + (clv && clv.error));
      } else {
        log('WARN: the live app is older than build 330; no closing-line record to write');
      }
      /* BUILD 336 - THE 7-DAY BOARD. Ken: "everything must be printed from the robot... not individual
         devices." This writes the board every device will read; the drafts deliberately do NOT go into
         `predictions`, because `sharedRecordsPublish` above grades every row of that table.

         BUILD 337 - AND NOW IT ENDS THE RUN. Until 337 nothing rendered from the board, so a fault
         here reached no user and a warning was the honest level. Devices now DISPLAY the board and
         print nothing of their own, so a board that fails to write leaves every device showing the
         LAST board - which is the stale-record defect build 330 forbade, one table over. It is a
         throw, exactly like the shared record above it.

         Still guarded on the function existing, because this script also runs against an older live
         app - and there the warning remains correct, since an app that cannot build a board cannot
         be reading one either. */
      if (boot.sharedBoard) {
        board = await page.evaluate(() => boardPublish());
        if (board && !board.ok && board.error === DISPLAY_FAILED) board = await waitForRefreshEdition(page, board);   // ROBOT617 fix
        if (!board || !board.ok) {
          throw new Error('the board was not written: ' + (board && board.error));
        }
        log('shared board', board);
        /* `notPassed` counts fixtures inside the horizon that the gate pass never reached, which are
           NOT the same as fixtures it deliberately withheld. A non-zero count means the board is
           short of what the app would show, so it is surfaced rather than averaged away. `noBars`
           is the same shape for the probability bars. */
        if (board.notPassed) log(`WARN: ${board.notPassed} fixtures in the horizon were never priced`);
        if (board.noBars) log(`WARN: ${board.noBars} board rows carry no probability bars`);
      } else {
        log('WARN: the live app is older than build 336; no board to write');
      }
      /* The Smart Bet tab is where the app seeds the day's shared slips (build 297/300). Opened through
         the app's own state and render call, exactly as a tap on the tab does. */
      await page.evaluate(() => { tipState.tab = 'smart'; renderTips(); });
      await waitSlips(page);
      await sleep(15000);
      /* BUILD 339 - THE AI-SHADOW TEST (MatchMind-AI-SHADOW-PREREG.md). It runs LAST, after everything a
         user sees has been published, and it is NON-FATAL: the test is invisible to users, so a refused or
         slow AI answer must never mark a run that published correctly as failed. */
      if (boot.aiShadow) {
        try {
          aiShadow = await page.evaluate(() => aiShadowRun());
          if (aiShadow && aiShadow.ok) log('AI shadow test', aiShadow);
          else log('WARN: the AI shadow test did not run (the run continues): ' + (aiShadow && aiShadow.error));
        } catch (e) {
          log('WARN: the AI shadow test failed (the run continues): ' + String((e && e.message) || e).slice(0, 300));
        }
      } else {
        log('WARN: the live app is older than build 339; no AI shadow test to run');
      }
      /* BUILD 384 - the next Lagos day's cards, last, in the 08:00-10:00 UTC run only (see issueNextDay). */
      if (nextDayWanted()) {
        if (!boot.slipDay) throw new Error('the live app is older than build 384: it cannot issue the next day');
        nextDay = await issueNextDay(page, today);
      }
    }
    const end = await waitSettled(page, 'after slips');

    const after = DRY_RUN ? {predictions:null,slipsToday:null,sharedBars:null} : await publisherCounts(page, today);
    const summary = {
      build: end.build, competitions: end.competitions, expected: end.expected, matches: end.matches,
      duplicates: end.duplicates, signedIn: end.signedIn, publisher: end.publisher, archiveFailed: end.archiveFailed,
      archiveDenied: end.archiveDenied, archiveRows: end.archiveRows,
      measuresState: end.measuresState, sharedRows: end.sharedRows, engineComps: end.engineComps,
      newPredictions: (before.predictions != null && after.predictions != null) ? after.predictions - before.predictions : null,
      slipsToday: after.slipsToday, sharedBarsInTable: after.sharedBars, bootMatches: boot.matches,
      issuedRowsToday: end.issuedRowsToday, engineRecord: record, clvRecord: clv, board: board, aiShadow: aiShadow,
      nextDay: nextDay,
    };
    log('summary', summary);

    if (!DRY_RUN) {
      const problems = [];
      if (!end.signedIn) problems.push('not signed in at the end');
      if (!end.publisher) problems.push('not the publisher account at the end');
      if (end.measuresState !== 'loaded') problems.push('the shared bars were not loaded at the end');
      if (end.archiveFailed) problems.push('the app reported an archive failure');
      if (end.archiveDenied) problems.push('the database refused the archive write');
      if (end.duplicates) problems.push(end.duplicates + ' duplicate matches in memory');
      if (problems.length) { log('FAILED: ' + problems.join('; ')); code = 1; failure = problems.join('; '); }
      else log('OK');
    } else {
      log('DRY RUN complete (signed out: nothing is expected to publish)');
    }
  } catch (e) {
    failure = String((e && e.message) || e);
    throw e;
  } finally {
    if (!DRY_RUN) await reportCards(page, today, failure);   // build 395 - never throws
    await browser.close(); // Destroy the whole per-run context, including its authentication state.
  }
  return code;
}

main().then((code) => process.exit(code)).catch((e) => {
  log('FAILED: ' + String((e && e.message) || e).slice(0, 500));
  process.exit(1);
});
