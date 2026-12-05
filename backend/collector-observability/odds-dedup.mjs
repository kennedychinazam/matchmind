/* B-collector-dedup-candidate-v2.mjs
   ISOLATED CANDIDATE — NOT WIRED INTO THE COLLECTOR UNTIL REVIEWED.

   This is v2 of the dependency-free decision layer for the odds collector. The decision
   rules are unchanged from v1; v2 corrects how the collector consumes them:

     · THE LAST-OBSERVED FIELDS ARE NOT CONDITIONAL. `odds_last_h/d/a`, `odds_last_at` and
       `odds_books` are written on EVERY priced capture, stored or skipped. They describe what
       the collector LAST SAW, not what it last persisted. A skipped row changes nothing about
       the observation. v1 moved them inside `if (keep)` and so suppressed the fixture update
       whenever the snapshot was redundant; v2 fixes that.
     · `odds_snapshots.captured_at` (and `odds_snaps`) remain the PERSISTED-snapshot freshness:
       they advance only when a row is actually inserted.

   THE TWO FRESHNESS MEANINGS, STATED ONCE SO THEY ARE NEVER CONFLATED:
     odds_last_at                  = observed-price freshness   (every priced capture)
     odds_snapshots.captured_at    = persisted-snapshot freshness (stored rows only)

   Both are honest. The app stamps a publication price from `odds_snapshots.captured_at`
   (build 255 `stampPublicationPrices`), so issuance depends on persisted freshness, not on
   `odds_last_at`. The freshness bound below is therefore a bound on the PERSISTED gap, and
   the integration test proves a valid snapshot exists inside the app's 36 h lookback.

   States
   ------
     prev = null                      nothing stored yet (opening capture)
     prev = {captured_at, fingerprint, mins_to_kick}   latest stored row in odds_snapshots
     next = a snapshot object shaped exactly like the row the collector would insert.

   Fingerprint coverage (rule 1)
   -----------------------------
   `snapshotFingerprint` covers EVERY stored field except `captured_at` and `mins_to_kick`:
     · fxid
     · books count
     · all ODDS_KEYS consensus values, null vs number distinguished
     · all ODDS_WIDE columns (htft, cs), null market vs present market distinguished,
       and the provider's own labels sorted canonically
     · every per-book price map (`prices`), book names and selection labels sorted
   `captured_at` is excluded by definition (it is the row's identity in time).
   `mins_to_kick` is excluded because it is a function of the clock: including it would make
   consecutive captures differ by one minute and defeat the whole filter. Time is covered by
   the closing-window rule and the freshness bound instead; both are computed from
   `captured_at` / `mins_to_kick` on the OUTSIDE of the fingerprint.

   Rules, in evaluation order
   --------------------------
     R1 OPENING / FAIL-OPEN   prev == null                      -> STORE
        (also: prev without a usable fingerprint -> STORE, never lose data)
     R2 CLOSING WINDOW        next.mins_to_kick <= ODDS_CLOSE_MIN -> STORE
        The closing line is un-retakeable and Milestone 15 measures against it. Every capture
        inside the last 30 minutes is written; the collector's existing closing-column
        overwrite then keeps the last one, which IS the closing line.
     R3 PAYLOAD CHANGE        fingerprint differs               -> STORE
        Any consensus key, wide column, books count, per-book price or market availability
        difference forces a row. Unchanged consensus ALONE never proves redundancy: five
        books can move while the median does not.
     R4 FRESHNESS             age of prev stored capture > bound -> STORE
        Guarantees publication (36 h lookback) and issuance always find a recent row even
        when the payload has not moved for hours. See the bound proof below.
     R5 otherwise                                               -> SKIP (redundant)

   Freshness bound proof
   ---------------------
   The real cadence (`oddsGapMin`) is monotone non-increasing as time passes: 1,440 min far
   out, 360 min, 90 min, 8 min. Therefore no two capture ATTEMPTS are more than 1,440 min
   apart: once 1,440 minutes have elapsed since the last attempt, the current required gap is
   at most 1,440, so the fixture is due. With FRESHNESS_MAX_AGE_MIN = 660 (11 h), a skipped
   capture is at most 660 min old, and the next attempt is at most 1,440 min later:
        660 + 1,440 = 2,100 min = 35 h < 36 h publication lookback.
   So a publication can always find a stored row no older than 35 h, with one hour of margin.
   Choosing 18 h or 24 h here would break that guarantee at the daily -> 6-hour cadence
   boundary; 11 h is deliberately below 12 h.

   ISSUANCE SELECTION (proved by the integration test). The app chooses the newest capture
   with `captured_at <= made_at` and `captured_at >= now - 36 h` and `mins_to_kick >= 0`.
   Let t* be the newest stored row at or before publication P. If t* < P - 35 h, then no row
   was stored for 35 h, so some attempt inside that window must have been skipped; a skipped
   attempt is only possible while the previous stored row is <= 660 min old, and attempts are
   <= 1,440 min apart, so a new row would have been stored by t* + 2,100 min <= P, a
   contradiction. Hence t* >= P - 35 h and the app always finds a stored row. No timestamp is
   invented: the row's own `captured_at`, written by the collector, is what issuance records.

   CAVEAT. The proof is about cadence, not an unconditional guarantee. It assumes the collector
   runs and reaches the fixture at least once per 1,440 minutes. Sustained API-quota, budget or
   time-budget exhaustion can delay the next attempt past that; a skipped capture's stored
   predecessor can then age beyond the 36 h lookback. The failure direction is staleness, not
   loss: nothing is deleted, and the app records the older capture's own `captured_at` (or
   stamps nothing). The next attempt stores because its previous row is either outside the
   24 h read window (prev = null) or older than 660 min. The synthetic simulation encodes
   cadence only and does not model budget starvation.

   No cap
   ------
   There is no maximum number of stored rows per fixture and nothing is discarded from a
   stored row. Per-book `prices` and wide markets are carried through unchanged; a changed
   payload is always stored, however often it changes.
*/

/* Mirrors ODDS_MARKETS in refresh-af-af46-source.ts, flattened in declaration order.
   Kept as an explicit list because this module must stay dependency-free. The test asserts
   the count and the exact order. */
export const ODDS_KEYS = Object.freeze([
  "h", "d", "a",                                   // match winner
  "o15", "u15", "o25", "u25", "o35", "u35",        // goals over/under
  "bttsy", "bttsn",                                // both teams score
  "dc1x", "dc12", "dcx2",                          // double chance
  "dnbh", "dnba",                                  // home/away (draw no bet)
]);

/* Mirrors Object.values(ODDS_WIDE) in the collector. */
export const ODDS_WIDE = Object.freeze(["htft", "cs"]);

/* Same constants as the collector. Duplicated on purpose: this module is isolated until the
   patch is reviewed, and must not import the edge function. */
export const ODDS_CLOSE_MIN = 30;              // minutes before kick-off
export const PUBLICATION_LOOKBACK_H = 36;      // hours the app looks back for a price

/* R4 bound. Must satisfy FRESHNESS_MAX_AGE_MIN + MAX_ATTEMPT_GAP_MIN < 60 * lookback. */
export const FRESHNESS_MAX_AGE_MIN = 660;      // 11 h
export const MAX_ATTEMPT_GAP_MIN = 1440;       // max oddsGapMin value

/* Bounded read window used by the patch for the per-fixture previous-snapshot query.
   24 h comfortably exceeds the 11 h bound; anything older would be stored by R4 anyway.
   A missing row inside this window is treated as prev = null and stores (R1 fail-open). */
export const ODDS_DEDUP_PREV_WINDOW_MS = 24 * 60 * 60 * 1000;

/* V2 READ BOUNDS, mirrored by the patch. The extra read is chunked, hard-capped, and skipped
   when the odds time budget is already low. Kept here so the integration test can assert the
   collector's literals match these values. */
export const ODDS_DEDUP_PREV_CHUNK = 50;
export const ODDS_DEDUP_PREV_ROW_CAP = 3000;
export const ODDS_DEDUP_PREV_MAX_CHUNKS = 20;
export const ODDS_DEDUP_PREV_TIME_RESERVE_MS = 4000;

function numberToken(v) {
  return typeof v === "number" && Number.isFinite(v) ? String(v) : "null";
}

/* Canonical, order-independent rendering of the per-book price map. Book names and label
   names are JSON-quoted so names containing separators cannot collide. */
function canonicalPrices(prices) {
  if (prices == null) return "null";
  const books = Object.keys(prices).sort();
  const parts = books.map((book) => {
    const sel = prices[book];
    const labels = sel == null ? [] : Object.keys(sel).sort();
    const inner = labels.map((l) => JSON.stringify(l) + ":" + numberToken(sel[l])).join(",");
    return JSON.stringify(book) + ":{" + inner + "}";
  });
  return "{" + parts.join(",") + "}";
}

/* null means "market not offered"; an object (even empty) means "offered". The distinction is
   part of the fingerprint; `{}` is unreachable from pickOdds but the shape is preserved. */
function canonicalWide(v) {
  if (v == null) return "null";
  if (typeof v !== "object") return "null";
  const labels = Object.keys(v).sort();
  return "{" + labels.map((l) => JSON.stringify(l) + ":" + numberToken(v[l])).join(",") + "}";
}

/* Stable canonical string for the immutable payload of a stored snapshot.
   Two snapshots produce the same string iff every stored column except captured_at and
   mins_to_kick is the same, with null-vs-present distinguished. */
export function snapshotFingerprint(snapshot) {
  const s = snapshot ?? {};
  return [
    "fxid=" + numberToken(s.fxid),
    "books=" + numberToken(s.books),
    "k:" + ODDS_KEYS.map((k) => k + "=" + numberToken(s[k])).join(","),
    "w:" + ODDS_WIDE.map((c) => c + "=" + canonicalWide(s[c])).join(","),
    "p:" + canonicalPrices(s.prices),
  ].join("|");
}

function finiteNumber(v) {
  const n = typeof v === "number" ? v : Number(v);
  return Number.isFinite(n) ? n : null;
}

/* prev: null | { captured_at: string, fingerprint: string, mins_to_kick: number }
   next: snapshot row about to be inserted (captured_at, mins_to_kick, ...payload fields)
   Returns true when the collector must write a row. */
export function shouldStoreCapture(prev, next) {
  if (next == null) return false;

  /* R1 — first capture of a fixture, or an unusable previous row: always store. */
  if (prev == null) return true;
  if (typeof prev.fingerprint !== "string" || prev.fingerprint.length === 0) return true;

  /* R2 — closing window: every capture in the last ODDS_CLOSE_MIN minutes is un-retakeable. */
  const mins = finiteNumber(next.mins_to_kick);
  if (mins != null && mins <= ODDS_CLOSE_MIN) return true;

  /* R3 — any payload difference, including per-book-only and availability-only changes. */
  if (snapshotFingerprint(next) !== prev.fingerprint) return true;

  /* R4 — freshness: previous stored row old enough that publication needs a newer one. */
  const nextMs = Date.parse(next.captured_at);
  const prevMs = Date.parse(prev.captured_at);
  if (!Number.isFinite(nextMs) || !Number.isFinite(prevMs)) return true;   // fail open
  if (nextMs - prevMs > FRESHNESS_MAX_AGE_MIN * 60 * 1000) return true;

  /* R5 — same payload, recent previous row: redundant. */
  return false;
}

/* Convert a snapshot row (as returned by the bounded Supabase read) into the `prev` shape. */
export function toPrev(snapshot) {
  if (snapshot == null) return null;
  return {
    captured_at: snapshot.captured_at,
    mins_to_kick: snapshot.mins_to_kick,
    fingerprint: snapshotFingerprint(snapshot),
  };
}

/* Offline simulation helper. Captures must be in chronological order.
   Returns both what would be stored and what would be skipped, plus row counts.
   Fully equivalent to running the guard in the collector: `prev` is the last STORED row,
   never merely the previous attempt. */
export function planCaptures(captures) {
  const stored = [];
  const skipped = [];
  let prev = null;
  for (const cap of captures ?? []) {
    if (shouldStoreCapture(prev, cap)) {
      stored.push(cap);
      prev = toPrev(cap);
    } else {
      skipped.push(cap);
    }
  }
  return {
    stored,
    skipped,
    rowsBefore: (captures ?? []).length,
    rowsAfter: stored.length,
    rowsSkipped: skipped.length,
  };
}
