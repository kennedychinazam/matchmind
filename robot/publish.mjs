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
    if (s.slipsReady) { log('slips: ready', { secs: Math.round((Date.now() - t0) / 1000), issuedRowsToday: s.issuedRowsToday }); return s; }
    await sleep(POLL_MS);
  }
  throw new Error(`the Smart Bet tab did not finish loading within ${SLIPS_TIMEOUT_MS / 60000} minutes`);
}

async function waitSettled(page, label) {
  const t0 = Date.now();
 let quietSince = null, s = null, lastLog = 0; // PROPOSAL 2026-12-07: heartbeat
  while (Date.now() - t0 < LOAD_TIMEOUT_MS) {
    s = await page.evaluate(readState);
 /* PROPOSAL 2026-12-07 — HEARTBEAT. The 2026-12-05 incident (GitHub run 47530611184) waited the
 full 20 minutes in total silence: the only record was the final throw. One line a minute turns
 the wait into evidence and names the failed boot reads through the app's own _loadIssues. */
 if (Date.now() - lastLog > 60000) {
 lastLog = Date.now();
 log(`${label}: waiting`, { secs: Math.round((Date.now() - t0) / 1000), competitions: s.competitions,
 matches: s.matches, loadedAt: s.loadedAt, queued: s.queued, drift: s.drift, loadIssues: s.loadIssues });
 }
    /* A REFUSED ARCHIVE ENDS THE WAIT. Once the database refuses a write, the app stops flushing for the
       session (`archiveWritable()` is false) and its queue never drains, so waiting for an empty queue
       would sit out the whole timeout and then fail with the wrong reason. Found by the signed-out dry
       run, 2026-09-14. The caller reports `archiveDenied` as the failure. */
    if (s.archiveDenied) {
      log(`${label}: the database refused the archive write; not waiting for the queue`, { queued: s.queued });
      return s;
    }
    const settled = s.loadedAt > 0 && !s.backfillRunning && s.queued === 0 && s.drift === 0
      && s.competitions >= Math.floor(s.expected * 0.9);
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
    const done = s.measuresPassDone > 0 && !s.skillRunning;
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

/* ══ PROPOSAL 2026-12-07 — THE BOOT ATTEMPT JOURNAL (Agent A specialist package) ═══════════════
 backend/publication-recovery/RECOVERY-up.sql journals publication attempts; its attempts table
 accepts kind 'boot' (RECOVERY-up.sql:94) and the public wrappers matchmind_publication_begin_attempt,
 matchmind_publication_finish_attempt and matchmind_publication_status_v1 are granted to authenticated
 (RECOVERY-up.sql:371-409). Nothing in this robot called them, so the 2026-12-05 boot timeout (GitHub
 run 47530611184) left no record anywhere — see work/evidence/MM11-final-completion-20261205/
 03-publisher-boot-perf.md §1 and the 6 December development report, item "Agent B's follow-up".
 FAIL-SAFE BY CONSTRUCTION: every call is wrapped, a journal failure is logged and never gates or
 fails the run, and the exit code is untouched. A begin declined by IN_PROGRESS or BACKOFF is logged
 and the run continues exactly as before, so no scheduling behaviour changes here. Wiring the
 journal as a GATE (refusing to publish while an earlier attempt is live) is a separate authorised
 decision and is deliberately not part of this proposal. */
async function journalBootBegin(page) {
 try {
 const r = await page.evaluate(async () => {
 if (typeof supa === 'undefined' || !supa) return null;
 const { data, error } = await supa.rpc('matchmind_publication_begin_attempt', { p_kind: 'boot' });
 return error ? { error: String(error.message) } : data;
 });
 if (!r) { log('boot journal: no app client; the attempt is not journaled'); return null; }
 if (r.error) { log('boot journal: begin refused by the database; the run continues', { error: r.error }); return null; }
 if (r.allowed) { log('boot journal: attempt started', { attemptNo: r.attempt_no }); return r.attempt_id || null; }
 log('boot journal: begin declined; the run continues unchanged', { reason: r.reason, nextRetryAt: r.next_retry_at });
 return null;
 } catch (e) { log('boot journal: begin failed; the run continues', { error: String((e && e.message) || e).slice(0, 200) }); return null; }
}
/* The current live display edition id, for the journal's succeeded requirement. Null when the RPC is
 unavailable or no edition is live. */
async function publicationEditionId(page) {
 try {
 return await page.evaluate(async () => {
 const { data, error } = await supa.rpc('matchmind_publication_status_v1', {});
 if (error || !data) return null;
 return data.current_edition_id || null;
 });
 } catch (e) { return null; }
}
async function journalBootFinish(page, attemptId, outcome, message, editionId) {
 if (!attemptId) return;
 try {
 const r = await page.evaluate(async ([id, oc, msg, ed]) => {
 const args = oc === 'succeeded'
 ? { p_attempt_id: id, p_outcome: 'succeeded', p_edition_id: ed }
 : { p_attempt_id: id, p_outcome: 'failed', p_sqlstate: 'XX000', p_message: String(msg || '').slice(0, 500) };
 const { data, error } = await supa.rpc('matchmind_publication_finish_attempt', args);
 return error ? { error: String(error.message) } : data;
 }, [attemptId, outcome, message || null, editionId || null]);
 if (!r || r.error) { log('boot journal: finish not recorded', { error: (r && r.error) || 'no result' }); return; }
 log('boot journal: attempt finished', { outcome: r.outcome });
 } catch (e) { log('boot journal: finish failed', { error: String((e && e.message) || e).slice(0, 200) }); }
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

async function main() {
  if (!DRY_RUN && (!EMAIL || !PASSWORD)) throw new Error('MM_PUBLISHER_EMAIL and MM_PUBLISHER_PASSWORD must be set');
  const today = new Date().toLocaleDateString('en-CA', { timeZone: TIMEZONE });
  let before = { predictions:null, slipsToday:null, sharedBars:null };
  log('start', { app: APP_URL, dryRun: DRY_RUN, channel: CHANNEL, today, before });

  const {browser,context:ctx} = await openPublisherBrowser(chromium,CHANNEL,TIMEZONE);
  let code = 0;
/* PROPOSAL 2026-12-07 — page, the boot attempt id and the failure text must survive into `finally`,
 so they are declared beside `code` instead of inside the try. */
let page = null, bootAttempt = null, bootJournalFailure = null;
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
 /* PROPOSAL 2026-12-07 — journal the boot attempt. Fail-safe: a refusal or a journal error is logged
 and the run proceeds exactly as before. */
 bootAttempt = DRY_RUN ? null : await journalBootBegin(page);
      before = await publisherCounts(page, today);
      log('authorized count baseline', before);
    }

    let record = null, clv = null, board = null, aiShadow = null;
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
 if (problems.length) { log('FAILED: ' + problems.join('; ')); bootJournalFailure = problems.join('; ').slice(0, 500); code = 1; }
      else log('OK');
    } else {
      log('DRY RUN complete (signed out: nothing is expected to publish)');
    }
} catch (e) {
 /* PROPOSAL 2026-12-07 — keep the failure text for the journal, then rethrow unchanged. */
 bootJournalFailure = String((e && e.message) || e).slice(0, 500);
 throw e;
  } finally {
 /* PROPOSAL 2026-12-07 — finish the boot journal entry before the browser closes. Every helper is
 fail-safe; none of this can change the run's exit code. */
 if (!DRY_RUN && bootAttempt) {
 if (bootJournalFailure != null) await journalBootFinish(page, bootAttempt, 'failed', bootJournalFailure);
 else if (code === 0) {
 const ed = await publicationEditionId(page);
 if (ed) await journalBootFinish(page, bootAttempt, 'succeeded', null, ed);
 else log('boot journal: the run passed but no current edition exists to reference; the attempt is left open');
 } else await journalBootFinish(page, bootAttempt, 'failed', bootJournalFailure || 'the run finished with problems');
 }
    await browser.close(); // Destroy the whole per-run context, including its authentication state.
  }
  return code;
}

main().then((code) => process.exit(code)).catch((e) => {
  log('FAILED: ' + String((e && e.message) || e).slice(0, 500));
  process.exit(1);
});
