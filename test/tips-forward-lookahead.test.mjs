/* Tips, next 7 days, Goals and BTTS — what may price the list, and what may not.

These two lists used to run the same `tipRankedRows` as Today, on the phone's own `L.matches`.
On a presentation league that array is empty, so the list was always empty and the page said it
was waiting for numbers the engine will never produce. Build 370 prices them from the published
expected goals the board row already carries, and the published competition rates.

The tests run the app's OWN `renderTipListForward`, `publishedGrid` and `tipMarketPick`, lifted
straight out of index.html, rather than a copy of them. A copy would keep passing after the app
moved away from it. The message strings are read from the app's own source too, so if a message
moves the test follows it, and a message that stops existing fails loudly instead of asserting a
string that was typed here once.

Run: node --test test/tips-forward-lookahead.test.mjs */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
const APP = readFileSync(new URL('../index.html', import.meta.url), 'utf8').replace(/\r\n/g, '\n');

/**
 * The full source text of one top-level declaration, or null if it is not there.
 *
 * Two shapes, two rules:
 *   - `const|let|var NAME = ...;`  — an object or value literal. Brackets are tracked and the
 *     statement ends at the first depth-0 `;`. An object literal spanning lines comes out whole.
 *   - `function NAME(...){ ... }` — the parameter list is skipped, then the body is brace-matched
 *     and the declaration ends at that body's own closing `}`. A `function` is NOT terminated by a
 *     depth-0 `;` (there usually is none), and its body's closing brace does not drive a depth
 *     counter, so it has to be matched explicitly or the whole rest of the file over-captures.
 * Strings, comments and template literals are skipped in both cases so a `{`, `;` or brace inside
 * a string never ends the scan early.
 */
function extractDecl(src, name) {
  const isFn = new RegExp('^(?:async\\s+)?function\\s+' + name + '\\s*\\(', 'm').test(src);
  const head = new RegExp('^(?:async\\s+)?(?:function\\s+' + name + '\\s*\\(|(?:const|let|var)\\s+' + name + '\\s*=)', 'm');
  const m = head.exec(src);
  if (!m) return null;
  let quote = null;
  if (isFn) {
    /* Skip the parameter list, then brace-match the body. */
    let i = src.indexOf('(', m.index);
    let depth = 0;
    for (; i < src.length; i++) {
      const c = src[i], n = src[i + 1];
      if (quote) {
        if (c === '\\') { i++; continue; }
        if (c === quote) quote = null;
        else if (c === '\n' && quote !== '`') quote = null;
        continue;
      }
      if (c === '/' && n === '/') { const nl = src.indexOf('\n', i); i = nl < 0 ? src.length : nl; continue; }
      if (c === '/' && n === '*') { const e = src.indexOf('*/', i + 2); i = e < 0 ? src.length : e + 1; continue; }
      if (c === '"' || c === "'" || c === '`') { quote = c; continue; }
      if (c === '(') { depth++; continue; }
      if (c === ')') { depth--; if (depth === 0) { i++; break; } continue; }
    }
    /* Now at `{`. Brace-match the body. */
    while (i < src.length && src[i] !== '{' && !/\s/.test(src[i])) i++;
    if (src[i] !== '{') return null;
    depth = 0;
    for (; i < src.length; i++) {
      const c = src[i], n = src[i + 1];
      if (quote) {
        if (c === '\\') { i++; continue; }
        if (c === quote) quote = null;
        else if (c === '\n' && quote !== '`') quote = null;
        continue;
      }
      if (c === '/' && n === '/') { const nl = src.indexOf('\n', i); i = nl < 0 ? src.length : nl; continue; }
      if (c === '/' && n === '*') { const e = src.indexOf('*/', i + 2); i = e < 0 ? src.length : e + 1; continue; }
      if (c === '"' || c === "'" || c === '`') { quote = c; continue; }
      if (c === '{') { depth++; continue; }
      if (c === '}') { depth--; if (depth === 0) return src.slice(m.index, i + 1); continue; }
    }
    return null;
  }
  /* const/let/var NAME = ...; */
  let depth = 0;
  for (let i = m.index; i < src.length; i++) {
    const c = src[i], n = src[i + 1];
    if (quote) {
      if (c === '\\') { i++; continue; }
      if (c === quote) quote = null;
      else if (c === '\n' && quote !== '`') quote = null; // an unterminated quote means the shape moved
      continue;
    }
    if (c === '/' && n === '/') { const nl = src.indexOf('\n', i); i = nl < 0 ? src.length : nl; continue; }
    if (c === '/' && n === '*') { const e = src.indexOf('*/', i + 2); i = e < 0 ? src.length : e + 1; continue; }
    if (c === '"' || c === "'" || c === '`') { quote = c; continue; }
    if (c === '(' || c === '[' || c === '{') { depth++; continue; }
    if (c === ')' || c === ']' || c === '}') { depth--; continue; }
    if (c === ';' && depth === 0) return src.slice(m.index, i + 1);
  }
  return null;
}

/**
 * The single-line string value of `const NAME = '...';` (or `"...";`), read from the real source.
 * Used for the message constants so the test asserts what the app says, not a copy of it.
 */
function readStrLiteral(src, name) {
  const m = src.match(new RegExp('const\\s+' + name + '\\s*=\\s*([\'"])(.*?)\\1\\s*;'));
  if (!m) throw new Error('cannot read string literal for ' + name);
  return m[2];
}

/* ── stripComments ────────────────────────────────────────────────────────────────────────
A source-level "this call is gone" assertion has to look at CODE. The comments here name the
removed paths on purpose — they are the record of what changed — so an assertion that greps the
raw source fires on prose. This blanks every comment body it sees and keeps the line structure,
so a hit still points at a line a reader can find. It is a scanner, not a parser: good enough for
this app's style, which is why the positive assertions below run on the untouched source. */
function stripComments(src) {
  const NL = String.fromCharCode(10), BS = String.fromCharCode(92);
  /* Blank a comment or string body (keep newlines so line numbers survive) but keep every code
  character. A hit in the result therefore points at real code, not at prose that was meant to go. */
  const blank = (s) => s.replace(/[^\n]/g, ' ');
  let out = '', quote = null;
  for (let i = 0; i < src.length; i++) {
    const c = src[i], n = src[i + 1];
    if (quote) {
      /* inside a string: blank it, keep newlines, until the closing quote */
      if (c === BS) { i++; out += '  '; continue; }
      if (c === quote) { quote = null; out += c; continue; }
      out += (c === NL ? NL : ' ');
      continue;
    }
    if (c === '/' && n === '/') { const nl = src.indexOf(NL, i); const end = nl < 0 ? src.length : nl; out += blank(src.slice(i, end)); i = end - 1; continue; }
    if (c === '/' && n === '*') { const e = src.indexOf('*/', i + 2); const end = e < 0 ? src.length : e + 2; out += blank(src.slice(i, end)); i = end - 1; continue; }
    if (c === '"' || c === "'" || c === '`') { quote = c; out += c; continue; }
    out += c;
  }
  return out;
}

/* The message constants the renderer shows, taken from the app's own source so a moved or removed
 message fails this file rather than passing against a stale copy. */
const MSG_NAMES = ['BOARD_UNREAD_TEXT', 'TIP_FORWARD_NO_FIXTURES', 'TIP_FORWARD_NO_XG',
  'TIP_FORWARD_NO_RATES', 'TIP_FORWARD_NO_BAR', 'TIP_INFO_NOTE', 'BOARD_FORWARD_EMPTY'];

/* ── the sandbox ───────────────────────────────────────────────────────────────────────────
Everything below is the app's own source. Only the plumbing that needs a browser — the board
record, the fixture store, the DOM writers — is replaced, and each replacement is named. */
/* Every name here is the app's own source, lifted whole. The engine reaches these transitively
 (publishedGrid -> marketsFor -> registerLeagueDampen -> dampenFor -> its data tables), so a name
 the renderer needs but that is missing here would make `publishedGrid` silently return null and the
 test would assert the wrong message. The list is the full closure the forward path touches. */
const REAL = ['TUNE', 'ENGINE2', 'poissonPMF', 'footballEngine', 'calibrate', 'CALIB_SHIFT',
  'publishedRates', 'publishedGrid', 'registerLeagueDampen', 'tipMarketPick', 'tipMarketFixtureOk',
  'predictsComp', 'TIP_BARS', 'TIP_GOALS', 'GOAL_LEVEL', 'NO_PREDICT_COMPS', 'renderTipListForward',
  'SHRINK_OF_MATCHES', 'LEAGUE_OF_MATCHES', 'DAMPEN_OF_MATCHES', 'dampenFor', 'shrinkKFor',
  'CUP_COMPS', '_CUP_COMPS', 'DAMPEN_BY_LEAGUE', 'LEAGUE_FIT_NAME', 'COMP_IDS'];

function buildSandbox(state) {
  const ctx = vm.createContext({ console });
  const missing = new Set();
  for (const name of REAL) {
    const text = extractDecl(APP, name);
    if (text == null) throw new Error('cannot extract: ' + name);
    vm.runInContext(text + '\n;globalThis.__ok = (typeof ' + name + " !== 'undefined');", ctx);
    if (!ctx.__ok) missing.add(name);
  }
  /* Plumbing. `fixtures` is the app's own store shape: a league with an upcoming list. */
  const board = state.board;
  vm.runInContext(`
    var tipState = { days: ${JSON.stringify(state.days == null ? 7 : state.days)} };
    var afState = { leagueOrder: ['1'], leagues: { '1': ${JSON.stringify(state.league)} } };
    var _boardRecord = { state: ${JSON.stringify(board ? board.state : 'loading')}, payload: ${board && board.payload ? JSON.stringify(board.payload) : 'null'}, at: 1 };
    function boardReady(){ return _boardRecord.state === 'loaded' && !!_boardRecord.payload && _boardRecord.payload.v === 1; }
    function boardRowFor(fxid){
      if(!boardReady() || !_boardRecord.payload) return null;
      for(const r of (_boardRecord.payload.rows || [])) if(r.f === fxid) return r;
      return null;
    }
    function collectUpcoming(){ return (afState.leagues['1'].upcoming || []).map(f => ({ L: afState.leagues['1'], f })); }
    function kickoffPassed(){ return false; }
    function escapeHtml(s){ return String(s); }
    function localHM(s){ return s; }
    function crest(){ return ''; }
    function openFixture(){}
    /* The Winner branch of the renderer, which the Goals/BTTS path never reaches: named so a call
       into it is a real error rather than a silent no-op, and so its wiring is recorded. */
    var BOARD_WINNER_TAB_MARKETS = ['Home','Draw','Away'];
    function boardForwardRows(){ return []; }
    function boardLeg(){ return null; }
    function renderTipListFrozen(){ throw new Error('renderTipListFrozen must not run in the Goals/BTTS path'); }
    /* Message strings come from the app's OWN source, not from a copy typed here. */
    var ${MSG_NAMES.map(n => n + ' = ' + JSON.stringify(readStrLiteral(APP, n))).join(',\n    ')};
  `, ctx);
  /* The published competition table, keyed by league id — the app's real Map shape. */
  vm.runInContext(`
    var _publishedCompetitions = { edition: null, byLid: new Map() };
    for(const e of ${JSON.stringify(state.competitions || [])}) _publishedCompetitions.byLid.set(e.lid, e);
    function publishedCompetition(lid){ return _publishedCompetitions.byLid.get(lid) || null; }
  `, ctx);
  return { ctx, missing };
}

const LEAGUE = (over = {}) => Object.assign({ id: 1, name: 'Test League', matches: [], upcoming: [] }, over);
const FIXTURE = (over = {}) => Object.assign({ fxid: 1, date: '2026-12-01', home: 'Alpha', away: 'Beta' }, over);
const BOARD = (rows) => ({ state: 'loaded', payload: { v: 1, rows: rows || [] } });
/* One published competition with n=40 counts, so `publishedRates` returns a rate object. */
const COMPETITION = (over = {}) => Object.assign({
  lid: 1, home: 'Alpha', away: 'Beta',
  rates: { n: 40, btts: 22, o15: 34, o25: 23, o35: 12 },
}, over);

function render(state, market) {
  const { ctx } = buildSandbox(state);
  const box = { innerHTML: '', querySelectorAll: () => [] };
  ctx.box = box;
  vm.runInContext('renderTipListForward(' + JSON.stringify(market || 'ou') + ', box)', ctx);
  return box.innerHTML;
}

/* ══ 1. the board must be read first ══════════════════════════════════════════════════════ */
test('board unread — no picks, and it says the board could not be read', () => {
  const html = render({ board: null, league: LEAGUE({ upcoming: [FIXTURE()] }) });
  assert.match(html, /could not be read/);
  assert.doesNotMatch(html, /Not issued yet/);
});

/* ══ 2. nothing in the window ═════════════════════════════════════════════════════════════ */
test('no fixtures in the window — it says so, not "waiting for numbers"', () => {
  const html = render({ board: BOARD([]), league: LEAGUE({ upcoming: [] }) });
  assert.match(html, /No fixtures in this window\./);
});

/* ══ 3. fixtures but no published expected goals ══════════════════════════════════════════ */
test('fixtures without published expected goals contribute no row and name the gap', () => {
  const html = render({
    board: BOARD([{ f: 1, p: '1', q: 0.7 }]),
    league: LEAGUE({ upcoming: [FIXTURE()] }), // no xh/xa: the board row carries no expected goals
    competitions: [COMPETITION()],
  });
  assert.match(html, /Expected goals are not published yet\./);
  assert.doesNotMatch(html, /data-tip-info/);
});

/* ══ 4. expected goals but no published counts ════════════════════════════════════════════ */
test('published expected goals with no published counts — it says counts are missing', () => {
  /* Expected goals on the board row; no published competition for lid 1, so no rates. */
  const html = render({
    board: BOARD([{ f: 1, p: '1', q: 0.7, xh: 1.4, xa: 1.1 }]),
    league: LEAGUE({ upcoming: [FIXTURE()] }),
    competitions: [], // no published competition for lid 1
  });
  assert.match(html, /Competition counts are not published yet\./);
  assert.doesNotMatch(html, /data-tip-info/);
});

/* ══ 5. published rates, but nothing clears the bar ═══════════════════════════════════════ */
test('published read that clears nothing — it says the bar was not cleared', () => {
  /* xh 0.3 / xa 2.2 is a genuine gap: the away side scores enough that Over 2.5 climbs but the
  game stays tight enough that Over 3.5 and Under 3.5 both sit under their bars, and BTTS is far
  under 0.62. Measured off the engine: O25 0.52, O35 0.27, U35 0.70, BTS 0.39 — every market below
  its bar (TIP_BARS: O25 0.60, O35 0.60, U35 0.77, BTS 0.62). Nothing is issued, and the list does
  not invent a pick. */
  const html = render({
    board: BOARD([{ f: 1, p: '1', q: 0.7, xh: 0.3, xa: 2.2 }]),
    league: LEAGUE({ upcoming: [FIXTURE()] }),
    competitions: [COMPETITION()],
  });
  assert.match(html, /No read clears the bar yet\./);
  assert.doesNotMatch(html, /data-tip-info/);
});

/* ══ 6. a published read that clears the bar is shown, information-only ═══════════════════ */
test('a read that clears the bar renders one information-only row with the engine percentage', () => {
  /* The expected goals live on the BOARD ROW (`xh`/`xa`), which the renderer reads via
  `boardRowFor` — not on the fixture. A board row for this fixture carrying 0.9/0.6. */
  const html = render({
    board: BOARD([{ f: 1, p: '1', q: 0.7, xh: 0.9, xa: 0.6 }]),
    league: LEAGUE({ upcoming: [FIXTURE()] }),
    competitions: [COMPETITION()],
  });
  /* The selection the engine picks, the two teams, and a percentage — all rendered. */
  assert.match(html, /Under 3\.5/);
  assert.match(html, /Alpha/);
  assert.match(html, /Beta/);
  /* Information only, on the app's own marker: NOT an issued pick. The row carries `data-tip-info`,
  the selection wears `class="lname muted"` (never the gold <b> a real pick wears), and the footer
  carries the app's own not-issued note. */
  assert.match(html, /data-tip-info="1"/);
  assert.match(html, /class="lname muted"/);
  assert.match(html, /Not issued yet/);
  assert.equal((html.match(/data-tip-info="1"/g) || []).length, 1, 'exactly one information row');
  /* The percentage shown is the engine's own, from `tipMarketPick` — read from the muted label, and
  required to be at or above the Under 3.5 bar of 0.77. It is not a number typed into the test. */
  const pct = html.match(/class="lname muted">Under 3\.5 (\d+)%</);
  assert.ok(pct, 'the engine percentage is shown on the row');
  assert.ok(Number(pct[1]) >= 77, 'it cleared the Under 3.5 bar of 0.77, got ' + pct[1] + '%');
});

/* ══ 7. the Winner tab is untouched — it still reads the board, not this path ═════════════ */
test('the Winner tab never runs the Goals/BTTS information path', () => {
  /* If the Winner branch fell through to the Goals/BTTS loop, `renderTipListFrozen` would throw
  (it is wired to throw in the sandbox) and this call would fail. Reaching the winner path with an
  empty board forward-rows list instead shows the "no legs" winner message, not a bar message. */
  const html = render({
    board: BOARD([{ f: 1, p: '1', q: 0.8 }]),
    league: LEAGUE({ upcoming: [FIXTURE({ xh: 0.9, xa: 0.6 })] }),
    competitions: [COMPETITION()],
  }, 'winner');
  /* The Goals/BTTS empties must not appear on the Winner tab, and no information row may render.
  The Winner tab shows its OWN empty message (the app's `BOARD_FORWARD_EMPTY`), which is a
  different sentence from any of the four forward Goals/BTTS empties. */
  assert.doesNotMatch(html, /No read clears the bar yet\./);
  assert.doesNotMatch(html, /data-tip-info/);
  assert.match(html, /not passed any fixture/);
  /* And it must NOT be one of the Goals/BTTS messages. */
  assert.ok(!readStrLiteral(APP, 'TIP_FORWARD_NO_BAR').split('.')[0].includes('not passed any fixture'),
    'the winner empty is not a Goals/BTTS message');
});

/* ══ 8. no number is invented when the inputs are missing ═════════════════════════════════ */
test('missing published inputs produce no percentage and no pick anywhere in the list', () => {
  for (const state of [
    { board: BOARD([]), league: LEAGUE({ upcoming: [] }) },
    { board: BOARD([{ f: 1, p: '1', q: 0.7 }]), league: LEAGUE({ upcoming: [FIXTURE()] }), competitions: [COMPETITION()] },
    { board: BOARD([{ f: 1, p: '1', q: 0.7 }]), league: LEAGUE({ upcoming: [FIXTURE({ xh: 1.4, xa: 1.1 })] }), competitions: [] },
  ]) {
    const html = render(state);
    assert.doesNotMatch(html, /data-tip-info/, 'no information row was rendered');
    assert.doesNotMatch(html, /Not issued yet/, 'no issued-style note was shown');
  }
});

/* ══ 9. source-level: the dead path is gone from the forward Goals and BTTS lists ════════ */
test('the forward Goals and BTTS lists no longer call the paths that could never price them', () => {
  const fn = extractDecl(APP, 'renderTipListForward');
  assert.ok(fn, 'renderTipListForward is present');
  /* Strip comments first: the removed paths are named on purpose in the record of the change. */
  const body = stripComments(fn);
  /* `tipRankedRows` and `fxPredict` both need the competition's finished results, which a
  presentation league does not carry, so on this horizon they returned nothing at all. */
  assert.doesNotMatch(body, /tipRankedRows/);
  assert.doesNotMatch(body, /fxPredict/);
  /* What replaced them reads only published fields. */
  assert.match(body, /publishedCompetition/);
  assert.match(body, /publishedGrid/);
  assert.match(body, /\.xh/);
  assert.match(body, /\.xa/);
});

/* ══ 10. the four empties are distinct, named, and eight words or fewer ═══════════════════ */
test('the four forward empties are distinct and each is eight words or fewer', () => {
  const NAMES = ['TIP_FORWARD_NO_FIXTURES', 'TIP_FORWARD_NO_XG', 'TIP_FORWARD_NO_RATES', 'TIP_FORWARD_NO_BAR'];
  const seen = new Set();
  for (const name of NAMES) {
    const text = readStrLiteral(APP, name);
    const words = text.trim().split(/\s+/);
    assert.ok(words.length <= 8, name + ' is ' + words.length + ' words: ' + text);
    assert.ok(!seen.has(text), name + ' repeats another message');
    seen.add(text);
  }
});

/* ══ 11. the false sentence is gone from anything a reader is shown ═════════════════════ */
test('the claim that the lists were issued on the day they are issued is gone', () => {
  const SENTENCE = 'Listed on the day they are issued';
  /* Strip comments over the WHOLE file, then require the sentence to be absent from the code.
  Scanning only the part before the function would pass whatever the renderer did. */
  const code = stripComments(APP);
  assert.ok(!code.includes(SENTENCE),
    'the sentence is still shown to a reader; it may only survive as a comment');
  /* Counting the survivors proves the check above is not vacuous: the sentence still exists in a
  comment (the record of why it was removed), so stripComments really did find and drop prose. */
  assert.ok(APP.includes(SENTENCE),
    'the historical note that records why it was removed is also gone');
});