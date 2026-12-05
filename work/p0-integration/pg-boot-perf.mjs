#!/usr/bin/env node
/*
 * p0-integration — verifies the SHIPPED release SQL for the publisher-boot performance indexes.
 *
 * Artifacts under test (actual files, executed byte-for-byte, never rewritten):
 *   release/publisher-boot/BOOT-PERF-up.sql
 *   release/publisher-boot/BOOT-PERF-down.sql
 *
 * Schema under test: the repository's own synthetic fixtures DDL,
 *   backend/fixture-delivery/synthetic-bootstrap.sql:12-13 (date and updated_at are TEXT there),
 * grown to 150,000 fixtures rows across 60 competitions and ~4 years, plus predictions for a
 * subset. Nothing else in the bootstrap is needed by the three query shapes.
 *
 * Isolated local docker only: one postgres:16.6 container per run, --rm, unique owned name, an
 * ephemeral loopback port, no volume, no hosted service, removed at the end.
 *
 * TAP version 13. Exit 0 only when every assertion passes.
 *
 * Sections:
 *   1. install: does BOOT-PERF-up.sql apply cleanly, and are the three indexes present, valid,
 *      ready, with the claimed keys, order, nulls direction and partial predicate
 *   2. plan: for each of the three query shapes, EXPLAIN (ANALYZE, BUFFERS) with and without the
 *      index, on a table large enough that the plan choice is real
 *   3. SEMANTIC EQUIVALENCE: each shape returns the identical rows in the identical order before
 *      and after its index exists
 *   4. NEGATIVE CONTROLS: dropping an index makes its check fail again; a blank league name that
 *      the partial index excludes is still reachable and is not returned as the label
 *   5. ROUND TRIP: the down file removes the indexes and leaves public.fixtures intact, and the up
 *      file re-installs afterwards
 *   6. GUARDS: the up file refuses over a same-named decoy index (which survives); the type guard
 *      predicate is exercised on a throwaway copy of the table with date as timestamptz
 *
 * NOTE ON SECTION 1: this harness asserts what the candidate CLAIMS. As of this run the candidate
 * does not install on the repository's own synthetic schema, because (date)::date is not an
 * immutable expression for a TEXT column in PostgreSQL 16.6. The failing checks are left failing;
 * no assertion was relaxed to produce a pass. See the observed index definitions in the log.
 */
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import crypto from "node:crypto";
import net from "node:net";
import path from "node:path";
import { fileURLToPath } from "node:url";

const DEADLINE_MS = 1_500_000;
const START = Date.now();
const CONTAINER = `mm-p0i-${crypto.randomBytes(4).toString("hex")}`;
let containerStarted = false;

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const UP_PATH = path.join(REPO, "release", "publisher-boot", "BOOT-PERF-up.sql");
const DOWN_PATH = path.join(REPO, "release", "publisher-boot", "BOOT-PERF-down.sql");
const BOOTSTRAP_PATH = path.join(REPO, "backend", "fixture-delivery", "synthetic-bootstrap.sql");

const NAMES = [
  "fixtures_lid_updated_idx",
  "fixtures_history_date_fxid_idx",
  "fixtures_label_lid_date_fxid_idx",
];

// ---- the three query shapes, verbatim from their callers ------------------
// (a) index.html:21216-21217, competition metadata fallback.
const SHAPE_A = `select lid,lname,lcountry from public.fixtures where lid = 7 order by updated_at desc nulls last limit 1`;
// (b) backend/fixture-delivery/PROPOSAL-up.sql:479-482, history page with a keyset cursor.
const SHAPE_B = `select f.fxid,f.date::date as date,f.lid,f.home,f.away from public.predictions p join public.fixtures f on f.fxid=p.fxid where not(f.date::date between current_date - 6 and current_date + 7) and (f.date::date, f.fxid) < ('2026-11-20', 500000) order by f.date::date desc, f.fxid desc limit 251`;
// (c) backend/fixture-delivery/PROPOSAL-up.sql:407-411, league_label top-1.
const SHAPE_C = `select f2.lname from public.fixtures f2 where f2.lid = 7 and nullif(btrim(f2.lname),'') is not null order by f2.date::date desc nulls last, f2.fxid desc limit 1`;

const SHAPES = [
  { id: "a", index: "fixtures_lid_updated_idx", sql: SHAPE_A },
  { id: "b", index: "fixtures_history_date_fxid_idx", sql: SHAPE_B },
  { id: "c", index: "fixtures_label_lid_date_fxid_idx", sql: SHAPE_C },
];

// The two indexes the candidate cannot build on a text date column, and the two spellings that do
// build there. Used only to carry sections 2-5 to a conclusion after section 1 fails; the shipped
// file is never edited.
const HISTORY_EXPR = `CREATE INDEX fixtures_history_date_fxid_idx ON public.fixtures (((date)::date) DESC, fxid DESC)`;
const HISTORY_DATECOL = `CREATE INDEX fixtures_history_date_fxid_idx ON public.fixtures (date DESC, fxid DESC)`;
const LABEL_EXPR = `CREATE INDEX fixtures_label_lid_date_fxid_idx ON public.fixtures (lid, ((date)::date) DESC NULLS LAST, fxid DESC) WHERE nullif(btrim(lname), '') IS NOT NULL`;
const LABEL_DATECOL = `CREATE INDEX fixtures_label_lid_date_fxid_idx ON public.fixtures (lid, date DESC NULLS LAST, fxid DESC) WHERE nullif(btrim(lname), '') IS NOT NULL`;
const LID_UPDATED = `CREATE INDEX fixtures_lid_updated_idx ON public.fixtures (lid, updated_at DESC NULLS LAST)`;

// ---- TAP plumbing --------------------------------------------------------
const tests = [];
function test(ok, name, diag = "") {
  tests.push({ ok: !!ok, name, diag });
  const d = diag ? ` # ${String(diag).replace(/\s+/g, " ").slice(0, 500)}` : "";
  process.stdout.write(`${ok ? "ok" : "not ok"} ${tests.length} - ${name}${d}\n`);
}
function remaining() { return DEADLINE_MS - (Date.now() - START); }
function checkDeadline() {
  if (remaining() < 5_000) throw new Error(`DEADLINE_EXCEEDED remaining=${remaining()}ms`);
}
function log(line) { process.stdout.write(`# ${line}\n`); }
const results = {};

// ---- docker / psql -------------------------------------------------------
function docker(args, opts = {}) {
  checkDeadline();
  const timeout = Math.max(1_000, Math.min(opts.timeout ?? 60_000, remaining()));
  const r = spawnSync("docker", args, {
    encoding: "utf8",
    input: opts.input,
    timeout,
    maxBuffer: 128 * 1024 * 1024,
    windowsHide: true,
  });
  if (r.error) throw new Error(`docker ${args[0]} spawn error: ${r.error.message}`);
  if (r.status !== 0) {
    throw new Error(`docker ${args[0]} exit=${r.status}: ${(r.stderr || r.stdout || "").trim().slice(0, 3000)}`);
  }
  return r.stdout;
}

const PSQL_ARGS = ["exec", "-i", CONTAINER, "psql", "-U", "postgres", "-d", "postgres",
  "-X", "-q", "-v", "ON_ERROR_STOP=1", "-A", "-t", "-F", "\t"];

// Raw run: never throws on a non-zero exit, so a refusal is observed rather than swallowed.
function psqlRaw(sql, opts = {}) {
  checkDeadline();
  const timeout = Math.max(1_000, Math.min(opts.timeout ?? 180_000, remaining()));
  const r = spawnSync("docker", PSQL_ARGS, {
    encoding: "utf8",
    input: sql,
    timeout,
    maxBuffer: 128 * 1024 * 1024,
    windowsHide: true,
  });
  if (r.error) throw new Error(`psql spawn error: ${r.error.message}`);
  return { status: r.status, out: (r.stdout || "").replace(/\r/g, ""), err: (r.stderr || "").trim() };
}
function psql(sql, opts = {}) {
  const r = psqlRaw(sql, opts);
  if (r.status !== 0) {
    throw new Error(`psql exit=${r.status}: ${r.err.slice(0, 1200)}\n--- sql ---\n${sql.slice(0, 800)}`);
  }
  if (r.err) log(`psql note: ${r.err.replace(/\s+/g, " ").slice(0, 300)}`);
  return r.out.replace(/\n+$/, "");
}
function one(sql) {
  const out = psql(sql).trim();
  if (out === "") throw new Error(`expected one value, got empty: ${sql.slice(0, 140)}`);
  return out;
}
function int(sql) {
  const v = parseInt(one(sql), 10);
  if (!Number.isFinite(v)) throw new Error(`not an integer from: ${sql.slice(0, 140)}`);
  return v;
}
function rows(sql) {
  const out = psql(sql);
  return out === "" ? [] : out.split("\n").map((l) => l.replace(/\t/g, " | "));
}

// ---- plan introspection --------------------------------------------------
function sumBuffers(plan) {
  let total = 0;
  for (const line of plan.split("\n")) {
    const m = line.match(/Buffers: shared hit=(\d+)(?: read=(\d+))?/);
    if (m) total += parseInt(m[1], 10) + parseInt(m[2] || "0", 10);
  }
  return total;
}
function execTimeMs(plan) {
  const m = plan.match(/Execution Time:\s*([\d.]+)\s*ms/);
  if (!m) throw new Error("no Execution Time in plan:\n" + plan);
  return parseFloat(m[1]);
}
function planNodes(plan) {
  return plan.split("\n").filter((l) => /Scan|Sort|Aggregate|Limit/.test(l))
    .map((l) => l.trim().replace(/\s*\(.*$/, "")).join(" | ");
}
function planLines(plan) { return plan.split("\n").map((l) => l.trim()); }
function errorsOf(text) { return text.split("\n").filter((l) => /ERROR/.test(l)).join(" ").slice(0, 400); }

// ---- catalogue introspection ---------------------------------------------
function indexState(name) {
  // Absent indexes must report null, not raise: several checks assert absence.
  if (toRegclass(`public.${name}`) === null) return null;
  const out = psql(`select indisvalid, indisready, indrelid::regclass::text, indpred is not null
    from pg_index where indexrelid = 'public.${name}'::regclass;`).trim();
  if (out === "") return null;
  const [valid, ready, table, partial] = out.split("\t");
  return { valid: valid === "t", ready: ready === "t", table, partial: partial === "t" };
}
function toRegclass(name) {
  const out = psql(`select coalesce(to_regclass('${name}')::text, '<ABSENT>');`).trim();
  return out === "<ABSENT>" ? null : out;
}
function indexDef(name) {
  const out = psql(`select indexdef from pg_indexes where schemaname='public' and indexname='${name}';`).trim();
  return out === "" ? null : out;
}
function indexKeyText(name) {
  return one(`select array_to_string((select array_agg(a.attname || ':'
    || case when (i.indoption[k.ord - 1] & 1) = 1 then 'desc' else 'asc' end
    || case when (i.indoption[k.ord - 1] & 2) = 1 then ' nulls-last' else '' end
    order by k.ord) from pg_index i
    join unnest(i.indkey) with ordinality k(attnum, ord) on true
    join pg_attribute a on a.attrelid = i.indrelid and a.attnum = k.attnum
    where i.indexrelid = 'public.${name}'::regclass), ', ');`);
}

// ---- fixtures / data helpers ---------------------------------------------
function fixturesDigest() {
  return one(`select md5(string_agg(t::text, E'\\n' order by t::text)) from (select to_jsonb(f.*)::text as t from public.fixtures f) s;`);
}
function fixturesColumns() {
  const out = psql(`select attname from pg_attribute
    where attrelid = 'public.fixtures'::regclass and attnum > 0 and not attisdropped order by attnum;`);
  return out.split("\n");
}

// The DDL at synthetic-bootstrap.sql:12 already declares every column used below, so the growth
// step only inserts. fxid = 1000000 + g. 150,000 rows, 60 competitions (lid = 1 + g%60), dates
// spread over 2022-01-02 .. 2026-01-02 (day = (g*1000)%1461), updated_at a TEXT ISO timestamp
// deliberately out of step with fxid.
// public.fixtures.lname is NOT NULL in this DDL, so generated names are never NULL; two rows of
// lid 7 are made the newest by date and left blank or all-space, so the partial index has to skip
// past them while the raw query still sees them.
const GROW_SQL = String.raw`
insert into public.fixtures
  (fxid, lid, lname, lcountry, date, time, status, elapsed, home, away, gh, ga, ft_h, ft_a,
   ht_h, ht_a, updated_at, provider, provider_blob)
select
  1000000 + g,
  1 + (g % 60),
  case
    when 1 + (g % 60) = 7 then
      case when g % 25 = 0 then repeat(' ', 1 + (g % 5))
           else (array['Premier Seven A', 'Premier Seven B', 'Seven Cup', 'Premier Seven C', 'Seven Legacy'])[(g / 7) % 5 + 1]
      end
    when g % 20 = 0 then case when g % 40 = 0 then '' else repeat(' ', 3) end
    else 'League ' || (1 + (g % 60))
  end,
  'Country ' || (1 + (g % 60)),
  to_char(date '2022-01-02' + ((g * 1000) % 1461), 'YYYY-MM-DD'),
  '12:00',
  'FT',
  null,
  'Home ' || g,
  'Away ' || g,
  g % 4, g % 3, g % 4, g % 3,
  0, 0,
  to_char(timestamp '2022-01-01 00:00:00' + (((g * 7919) % 150000) * interval '1 minute'), 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
  'synthetic',
  jsonb_build_object('marker', 'RAW-SYNTHETIC-' || g)
from generate_series(1, 150000) g;
insert into public.predictions (fxid, lid, lname, home, away, pick, pick_prob, market, made_at, build)
select 1000000 + g, 1 + (g % 60),
  case when g % 50 = 0 then null else 'League ' || (1 + (g % 60)) end,
  'Home ' || g, 'Away ' || g, '1', 0.6, 'Home', '2022-01-01T00:00:00.000Z', 355
from generate_series(1, 150000) g where g % 7 <> 0;
-- lid 7 is the lid of every g with g % 60 = 6, so the blanks have to be chosen on lid, not on
-- an fxid literal. These become the newest lid 7 rows and are left empty or all-space.
update public.fixtures set
  date = '2026-12-31',
  lname = case when fxid % 2 = 0 then '' else repeat(' ', 6) end,
  updated_at = '2026-12-31T23:59:59.000Z'
  where lid = 7 and (fxid - 1000000) % 60 = 6 and (fxid - 1000000) % 1461 < 20;
analyze public.fixtures;
analyze public.predictions;
`;

async function freePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on("error", reject);
    srv.listen(0, "127.0.0.1", () => {
      const p = srv.address().port;
      srv.close(() => resolve(p));
    });
  });
}

function waitReady(deadlineMs = 90_000) {
  const t0 = Date.now();
  while (Date.now() - t0 < deadlineMs) {
    checkDeadline();
    const r = spawnSync("docker", ["exec", CONTAINER, "pg_isready", "-U", "postgres", "-d", "postgres"],
      { encoding: "utf8", timeout: Math.max(1_000, Math.min(10_000, remaining())), windowsHide: true });
    if (r.status === 0) return;
    const until = Date.now() + 400;
    while (Date.now() < until) { /* bounded spin, no shell sleep */ }
  }
  throw new Error("postgres did not become ready within 90s");
}

function cleanup() {
  if (!containerStarted) return;
  const r = spawnSync("docker", ["rm", "-f", CONTAINER],
    { encoding: "utf8", timeout: 30_000, windowsHide: true });
  if (r.status !== 0) log(`WARNING: container cleanup failed for ${CONTAINER}: ${(r.stderr || "").trim()}`);
  else log(`container ${CONTAINER} removed (--rm, no volume)`);
}

// ---- semantic equivalence capture ----------------------------------------
const captured = {};
function capture(shape) {
  const out = psql(`select coalesce(string_agg(l, E'\\n' order by i), '<EMPTY>') from (
    select row_number() over () - 1 as i, l from (
      select (${shape.sql}) as r
    ) q, lateral (select to_jsonb(q.r)::text as l) j
  ) s;`, { timeout: 240_000 });
  if (out === "") throw new Error(`empty capture for shape ${shape.id}`);
  return out;
}

function measure(shape, label, indexName) {
  const plan = psql(`EXPLAIN (ANALYZE, BUFFERS) ${shape.sql}`, { timeout: 300_000 });
  const rec = { buffers: sumBuffers(plan), ms: execTimeMs(plan), nodes: planNodes(plan) };
  results[label] = { buffers: rec.buffers, ms: rec.ms, nodes: rec.nodes };
  log(`--- shape ${shape.id} ${label} ---\n${plan.split("\n").map((l) => "# " + l).join("\n")}`);
  return { ...rec, plan, uses: planLines(plan).some((l) => l.includes(indexName)) };
}

async function main() {
  // ---- static reading of the shipped files -------------------------------
  const upRaw = readFileSync(UP_PATH, "utf8");
  const downRaw = readFileSync(DOWN_PATH, "utf8");
  const upSql = upRaw.split(/\r?\n/).map((l) => l.replace(/--.*$/, "")).join("\n");
  results.hashes = {
    up: crypto.createHash("sha256").update(upRaw).digest("hex"),
    down: crypto.createHash("sha256").update(downRaw).digest("hex"),
  };
  log(`sha256 BOOT-PERF-up.sql = ${results.hashes.up}`);
  log(`sha256 BOOT-PERF-down.sql = ${results.hashes.down}`);

  test(NAMES.every((n) => upRaw.includes(n)) && NAMES.every((n) => downRaw.includes(n)),
    "both shipped files name all three publisher-boot indexes", NAMES.join(","));
  test((upSql.match(/create\s+index\b/gi) || []).length === 3,
    "up file creates exactly three indexes", `creates=${(upSql.match(/create\s+index\b/gi) || []).length}`);

  // ---- container ---------------------------------------------------------
  const port = await freePort();
  const password = crypto.randomBytes(18).toString("hex");
  log(`container=${CONTAINER} port=127.0.0.1:${port} image=postgres:16.6 deadline=${DEADLINE_MS}ms`);
  docker(["run", "-d", "--rm", "--name", CONTAINER,
    "-p", `127.0.0.1:${port}:5432`,
    "-e", `POSTGRES_PASSWORD=${password}`,
    "-e", "POSTGRES_DB=postgres",
    "postgres:16.6"], { timeout: 180_000 });
  containerStarted = true;
  waitReady();
  const version = one("SHOW server_version;");
  results.serverVersion = version;
  test(/^16\.6\b/.test(version), "isolated local server is PostgreSQL 16.6", `server_version=${version}`);
  psql("set timezone='UTC';");
  log(`server timezone=${one("show timezone;")} server_version=${version}`);

  // ---- synthetic schema --------------------------------------------------
  const bootstrap = readFileSync(BOOTSTRAP_PATH, "utf8");
  const bootLines = bootstrap.split(/\r?\n/).slice(11, 13); // lines 12-13: fixtures, predictions DDL
  test(bootLines.length === 2 && bootLines[0].startsWith("create table public.fixtures(")
    && bootLines[1].startsWith("create table public.predictions("),
    "synthetic DDL taken verbatim from synthetic-bootstrap.sql:12-13");
  test(/\bdate text not null\b/.test(bootLines[0]) && /\bupdated_at text\b/.test(bootLines[0]),
    "synthetic fixtures declares date TEXT and updated_at TEXT",
    bootLines[0].match(/date [a-z]+ not null|updated_at text/g)?.join(", "));
  psql(bootLines.join("\n") + "\n");

  const dateType = one(`select format_type(atttypid, atttypmod) from pg_attribute
    where attrelid='public.fixtures'::regclass and attname='date';`);
  const updatedType = one(`select format_type(atttypid, atttypmod) from pg_attribute
    where attrelid='public.fixtures'::regclass and attname='updated_at';`);
  test(dateType === "text" && updatedType === "text",
    "installed public.fixtures.date and updated_at are text", `date=${dateType} updated_at=${updatedType}`);

  const tGen = Date.now();
  psql(GROW_SQL, { timeout: 600_000 });
  const fixtureRows = int("select count(*) from public.fixtures;");
  const predRows = int("select count(*) from public.predictions;");
  const lidCount = int("select count(distinct lid) from public.fixtures;");
  const dayCount = int("select count(distinct (date)::date) from public.fixtures;");
  results.scale = { fixtures: fixtureRows, predictions: predRows, lids: lidCount, distinctDates: dayCount };
  log(`generated ${fixtureRows} fixtures / ${predRows} predictions / ${lidCount} lids / ${dayCount} distinct dates in ${Date.now() - tGen}ms`);
  test(fixtureRows >= 150_000 && lidCount >= 60 && dayCount >= 1000,
    "synthetic table is large enough for a real plan choice",
    `fixtures=${fixtureRows} predictions=${predRows} lids=${lidCount} distinctDates=${dayCount}`);

  // Inspect the generated distribution before touching it: how many blank names, and what the
  // three shapes actually return on the raw table.
  const blankAll = int("select count(*) from public.fixtures where nullif(btrim(lname),'') is null;");
  const blankL7 = int("select count(*) from public.fixtures where lid=7 and nullif(btrim(lname),'') is null;");
  const l7Newest = rows(`select fxid, date, '[' || lname || ']' from public.fixtures where lid=7 order by (date)::date desc nulls last, fxid desc limit 6;`);
  const aAnswer = rows(SHAPE_A).join("");
  const cAnswer = rows(SHAPE_C).join("");
  results.generation = { blankAll, blankL7, l7Newest, shapeA: aAnswer, shapeC: cAnswer };
  log(`blank names: all=${blankAll} lid7=${blankL7}`);
  log(`six newest lid 7 rows (fxid, date, [lname]):\n${l7Newest.map((v) => "# " + v).join("\n")}`);
  log(`shape (a) answer="${aAnswer}"  shape (c) answer="${cAnswer}"`);
  test(blankL7 >= 2, "lid 7 carries blank league names in the generated data", `lid7Blanks=${blankL7}`);
  test(aAnswer === "7 | Premier Seven A | Country 7",
    "shape (a) really reads the row the index puts first", `answer=${aAnswer}`);

  const digestBefore = fixturesDigest();
  const columns = fixturesColumns();

  // ---- 1. install: what the candidate claims ------------------------------
  const upRun = psqlRaw(upRaw);
  test(upRun.status === 0, "BOOT-PERF-up.sql installs cleanly on the synthetic schema",
    upRun.status === 0 ? "exit=0" : `exit=${upRun.status} ${errorsOf(upRun.err)}`);
  if (upRun.status !== 0) log(`up file stderr:\n${upRun.err.split("\n").map((l) => "# " + l).join("\n")}`);

  const CLAIM = {
    fixtures_lid_updated_idx: { keys: "lid:asc,updated_at:desc nulls-last", partial: false, table: "fixtures" },
    fixtures_history_date_fxid_idx: { keys: "?date:desc,fxid:desc", partial: false, table: "fixtures" },
    fixtures_label_lid_date_fxid_idx: { keys: "lid:asc,?date:desc nulls-last,fxid:desc", partial: true, table: "fixtures" },
  };
  results.indexes = {};
  for (const n of NAMES) {
    const st = indexState(n);
    results.indexes[n] = st ? { ...st, keys: indexKeyText(n), def: indexDef(n) } : null;
    log(`index ${n} = ${JSON.stringify(results.indexes[n])}`);
  }
  test(NAMES.every((n) => indexState(n) !== null), "all three indexes exist in pg_index after install",
    NAMES.map((n) => `${n}=${toRegclass("public." + n)}`).join(" "));
  test(NAMES.every((n) => indexState(n)?.valid && indexState(n)?.ready),
    "all three indexes are valid and ready");
  for (const n of NAMES) {
    const st = indexState(n);
    const c = CLAIM[n];
    test(st?.table === c.table && indexKeyText(n) === c.keys,
      `${n} keys, order and nulls direction are as claimed`,
      `table=${st?.table} keys=${st ? indexKeyText(n) : "<absent>"} expected=${c.keys}`);
    test(indexState(n)?.partial === c.partial,
      `${n} ${c.partial ? "IS" : "is NOT"} partial`,
      `indpred is not null = ${indexState(n)?.partial}`);
  }

  // ---- the immutability question, answered directly on this server --------
  const volatile = rows(`select p.oid::regprocedure::text as fn, p.provolatile, l.lanname
    from pg_proc p join pg_language l on l.oid = p.prolang
    where p.proname = 'date' and p.prorettype = 'date'::regtype order by 1;`);
  results.dateCasts = volatile;
  log(`casts producing date, with volatility:\n${volatile.map((v) => "# " + v).join("\n")}`);
  test(volatile.some((v) => v.startsWith("date(text)") && /s/.test(v.split("\t")[1] ?? "")),
    "the text->date cast is STABLE, not IMMUTABLE, on this server",
    volatile.find((v) => v.startsWith("date(text)")) ?? "no date(text) cast found");

  // ---- 2-5 on the indexes as they would have to exist ---------------------
  // The shipped file does not build here (section 1 above). To measure the three query shapes and
  // the partial-index behaviour at all, the same three indexes are built with the only spelling
  // PostgreSQL 16.6 accepts for a text `date` column: the plain column instead of (date)::date.
  // That is a measurement stand-in, NOT the candidate; the candidate's own claim stays failed.
  const shippedInstalled = upRun.status === 0;
  const dropAll = `drop index if exists public.fixtures_lid_updated_idx;
    drop index if exists public.fixtures_history_date_fxid_idx;
    drop index if exists public.fixtures_label_lid_date_fxid_idx;`;
  const rebuildAll = () => { psql(LID_UPDATED); psql(HISTORY_DATECOL); psql(LABEL_DATECOL); };
  if (!shippedInstalled) {
    log("SECTION 1 FAILED: building the stand-in indexes so sections 2-5 can still be measured.");
    log("  stand-in for (2): " + HISTORY_DATECOL);
    log("  stand-in for (3): " + LABEL_DATECOL);
    psql(dropAll); // the failed up file left index (1) behind
    rebuildAll();
    results.standIn = {
      lid_updated: indexDef("fixtures_lid_updated_idx"),
      history: indexDef("fixtures_history_date_fxid_idx"),
      label: indexDef("fixtures_label_lid_date_fxid_idx"),
    };
    log(`stand-in defs: ${JSON.stringify(results.standIn, null, 1)}`);
    test(indexState("fixtures_label_lid_date_fxid_idx")?.partial === true
      && indexState("fixtures_lid_updated_idx")?.partial === false
      && indexState("fixtures_history_date_fxid_idx")?.partial === false,
      "stand-in indexes: only the label index is partial, matching the candidate's claim",
      NAMES.map((n) => `${n}=${indexState(n)?.partial}`).join(" "));
  }
  
  const hints = "set local enable_indexscan = off; set local enable_indexonlyscan = off;\n";
  for (const shape of SHAPES) {
    const seqPlan = psql(`${hints}\nEXPLAIN (ANALYZE, BUFFERS) ${shape.sql}`, { timeout: 300_000 });
    const withPlan = measure(shape, `with_${shape.id}`, shape.index);
    const seqRec = { buffers: sumBuffers(seqPlan), ms: execTimeMs(seqPlan), nodes: planNodes(seqPlan) };
    results[`without_${shape.id}`] = { buffers: seqRec.buffers, ms: seqRec.ms, nodes: seqRec.nodes };
    log(`--- shape ${shape.id} without index (index scans disabled) ---\n${seqPlan.split("\n").map((l) => "# " + l).join("\n")}`);

    test(withPlan.uses, `shape ${shape.id} uses ${shape.index} with the index present`, withPlan.nodes);
    test(!/Sort\b/.test(withPlan.nodes),
      `shape ${shape.id} needs no Sort with its index`, withPlan.nodes);
    test(/Seq Scan/.test(seqPlan) && !planLines(seqPlan).some((l) => l.includes(shape.index)),
      `shape ${shape.id} uses a sequential scan without its index`, seqRec.nodes);
    test(withPlan.buffers < seqRec.buffers,
      `shape ${shape.id} buffers fall with the index`,
      `with=${withPlan.buffers} without=${seqRec.buffers}`);

    // Semantic equivalence: with the index, against index scans disabled, and with it dropped.
    const live = capture(shape);
    captured[shape.id] = live;
    const off = psql(`${hints}${shape.sql}`, { timeout: 240_000 });
    psql(`drop index public.${shape.index};`);
    let dropped = "";
    try { dropped = psql(shape.sql, { timeout: 240_000 }); } finally {
      if (shippedInstalled) psql(upRaw);
      else psql(shape.index === "fixtures_lid_updated_idx" ? LID_UPDATED
        : shape.index === "fixtures_history_date_fxid_idx" ? HISTORY_DATECOL : LABEL_DATECOL);
    }
    test(live === off && live === dropped,
      `shape ${shape.id} returns identical rows in identical order with, without and against its index`,
      `rows=${live.split("\n").length} sha=${crypto.createHash("sha256").update(live).digest("hex").slice(0, 12)}`);
    if (live !== off) log(`shape ${shape.id} MISMATCH live-vs-index-disabled:\nLIVE:\n${live}\nOFF:\n${off}`);
    if (live !== dropped) log(`shape ${shape.id} MISMATCH live-vs-dropped:\nLIVE:\n${live}\nDROPPED:\n${dropped}`);

    // Negative control: with the index gone, the plan the check asserted is gone too.
    psql(`drop index public.${shape.index};`);
    const negPlan = psql(`EXPLAIN (ANALYZE, BUFFERS) ${shape.sql}`, { timeout: 300_000 });
    test(!planLines(negPlan).some((l) => l.includes(shape.index)),
      `negative control: shape ${shape.id} check fails once ${shape.index} is dropped`,
      planNodes(negPlan));
    rebuildAll();
    test(indexState(shape.index)?.valid, `${shape.index} reinstalls cleanly after the negative control`);
  }

  // ---- 4. partial-index coverage control ----------------------------------
  const labelPlan = psql(`EXPLAIN (ANALYZE, BUFFERS) ${SHAPE_C}`, { timeout: 300_000 });
  test(planLines(labelPlan).some((l) => l.includes("fixtures_label_lid_date_fxid_idx")),
    "label top-1 query uses the partial label index");
  const indexHolds = int(`select count(*) from public.fixtures f where f.lid=7 and nullif(btrim(f.lname),'') is not null;`);
  const idxLines = planLines(labelPlan).filter((l) => l.includes("fixtures_label_lid_date_fxid_idx"));
  const idxHeap = idxLines.map((l) => { const m = l.match(/Heap Fetches:\s*(\d+)/); return m ? parseInt(m[1], 10) : 0; })[0] ?? 0;
  results.partial = { blankInTable: blankL7, indexHolds, idxHeap };
  log(`partial coverage: lid7 blanks in table=${blankL7} rows in index=${indexHolds} label-index Heap Fetches=${idxHeap}`);
  test(blankL7 > 0 && indexHolds > 0 && idxHeap > 0 && idxHeap >= blankL7,
    "blank names are excluded by the partial index, stay in the table, and are reached by the scan",
    `blanks=${blankL7} indexRows=${indexHolds} heapFetches=${idxHeap}`);
  const newestLabel = rows(`select lname from public.fixtures where lid=7 and nullif(btrim(lname),'') is not null order by (date)::date desc nulls last, fxid desc limit 1;`).join("");
  test(newestLabel !== "" && rows(SHAPE_C).join("") === newestLabel,
    "the partial index skips the blank names and still returns the newest real league name",
    `returned="${rows(SHAPE_C).join("")}" newestNonBlank="${newestLabel}"`);

  // ---- 5. round trip ------------------------------------------------------
  let downRun;
  if (shippedInstalled) {
    downRun = psqlRaw(downRaw);
  } else {
    log("SECTION 5: the shipped down file cannot be run, its indexes were never created;");
    log("  the stand-in indexes are dropped directly and the shipped down file is then run to");
    log("  confirm it refuses rather than damaging anything.");
    psql(dropAll);
    downRun = psqlRaw(downRaw);
    log(`down file on an uninstalled schema: exit=${downRun.status} ${errorsOf(downRun.err)}`);
    test(downRun.status !== 0 && /nothing to roll back/.test(downRun.err),
      "the down file refuses when its indexes are absent, instead of dropping something else",
      errorsOf(downRun.err));
    rebuildAll();
    downRun = psqlRaw(downRaw);
    test(downRun.status === 0, "BOOT-PERF-down.sql runs cleanly over the stand-in indexes",
      downRun.status === 0 ? "exit=0" : `exit=${downRun.status} ${errorsOf(downRun.err)}`);
  }
  if (shippedInstalled) {
    test(downRun.status === 0, "BOOT-PERF-down.sql runs cleanly",
      downRun.status === 0 ? "exit=0" : `exit=${downRun.status} ${errorsOf(downRun.err)}`);
  }
  const surviving = NAMES.filter((n) => indexState(n) !== null);
  test(surviving.length === 0, "the rollback removes all three indexes", `survived=${JSON.stringify(surviving)}`);
  const digestAfter = fixturesDigest();
  const colsAfter = fixturesColumns();
  results.digest = { before: digestBefore, after: digestAfter };
  test(digestAfter === digestBefore && colsAfter.join(",") === columns.join(","),
    "public.fixtures rows and columns are intact after the rollback",
    `digest ${digestBefore.slice(0, 12)} -> ${digestAfter.slice(0, 12)}, cols=${colsAfter.length}`);
  const reInstall = shippedInstalled ? psqlRaw(upRaw) : null;
  if (!shippedInstalled) rebuildAll();
  test(shippedInstalled
    ? (reInstall.status === 0 && NAMES.every((n) => indexState(n)?.valid && indexState(n)?.ready))
    : NAMES.every((n) => indexState(n)?.valid && indexState(n)?.ready),
    "the indexes re-install cleanly after the rollback (idempotent re-install)",
    shippedInstalled ? errorsOf(reInstall.err) : "stand-in indexes only; the shipped up file still fails");
  test(capture(SHAPES[0]) === captured.a && capture(SHAPES[2]) === captured.c,
    "shapes (a) and (c) answer identically after the full round trip");

  // ---- 6. guard behaviour -------------------------------------------------
  // 6a. a same-named decoy: the up file must refuse, and the decoy must survive.
  if (shippedInstalled) psql(downRaw); else psql(dropAll);
  psql(`create index fixtures_label_lid_date_fxid_idx on public.fixtures (fxid, provider);`);
  const decoyDef = indexDef("fixtures_label_lid_date_fxid_idx");
  const decoyOid = one(`select 'public.fixtures_label_lid_date_fxid_idx'::regclass::oid::text;`);
  const guardRun = psqlRaw(upRaw);
  test(guardRun.status !== 0 && /refusing to proceed/.test(guardRun.err),
    "the up file refuses to proceed over a same-named index that is not this index",
    errorsOf(guardRun.err));
  test(indexDef("fixtures_label_lid_date_fxid_idx") === decoyDef
    && one(`select 'public.fixtures_label_lid_date_fxid_idx'::regclass::oid::text;`) === decoyOid,
    "the decoy index survives the refusal unchanged", decoyDef);
  test(NAMES.slice(0, 2).every((n) => indexState(n) === null),
    "the refusal is total: neither of the other two indexes was created",
    NAMES.slice(0, 2).map((n) => `${n}=${indexState(n)}`).join(" "));
  psql("drop index public.fixtures_label_lid_date_fxid_idx;");
  if (shippedInstalled) {
    test(psqlRaw(upRaw).status === 0, "removing the decoy lets the real up file install");
  } else {
    rebuildAll();
  }

  // 6b. the type guard, on a throwaway copy of the table, never on public.fixtures.
  const tzType = psql(`
    create table public.fixtures_tz as select * from public.fixtures with no data;
    alter table public.fixtures_tz alter column date type timestamptz using (date::timestamptz);
    select format_type(atttypid, atttypmod) from pg_attribute
      where attrelid='public.fixtures_tz'::regclass and attname='date';`).trim();
  test(tzType === "timestamptz", "throwaway copy public.fixtures_tz has date timestamptz", tzType);

  // The shipped type-guard predicate, with only the table name substituted.
  const typeGuard = (table) => `
do $guard$
begin
 if exists(select 1 from pg_attribute a join pg_type t on t.oid = a.atttypid
  where a.attrelid = '${table}'::regclass and a.attname = 'date'
  and t.typname <> 'text' and t.typname <> 'date') then
  raise exception 'public.fixtures.date is not text or date; (date)::date is not immutable on it and cannot be indexed';
 end if;
end $guard$;`;
  const tzGuard = psqlRaw(typeGuard("public.fixtures_tz"));
  test(tzGuard.status !== 0 && /is not text or date/.test(tzGuard.err),
    "the type guard raises on a timestamptz date column", errorsOf(tzGuard.err));
  const realGuard = psqlRaw(typeGuard("public.fixtures"));
  test(realGuard.status === 0,
    "the same type guard passes on the real public.fixtures (date is text)", errorsOf(realGuard.err));
  const tzCreate = psqlRaw(`create index bootperf_probe_tz_idx on public.fixtures_tz (((date)::date) desc, fxid desc);`);
  test(tzCreate.status !== 0 && /immutable/i.test(tzCreate.err),
    "independent confirmation: CREATE INDEX does reject (date)::date on timestamptz",
    errorsOf(tzCreate.err) || "unexpected success");
  const textCreate = psqlRaw(`create index bootperf_probe_text_idx on public.fixtures (((date)::date) desc, fxid desc);`);
  test(textCreate.status !== 0 && /immutable/i.test(textCreate.err),
    "independent confirmation: CREATE INDEX also rejects (date)::date on the real text date column",
    errorsOf(textCreate.err) || "unexpected success");
  psql(`drop table public.fixtures_tz;`);
  test(toRegclass("public.fixtures_tz") === null,
    "throwaway copy removed", `public.fixtures_tz=${toRegclass("public.fixtures_tz")}`);
  test(fixturesDigest() === digestBefore && fixturesColumns().join(",") === columns.join(","),
    "after every negative and guard run public.fixtures is unchanged",
    `digest=${fixturesDigest().slice(0, 12)}`);
}

let failure = null;
process.stdout.write("TAP version 13\n");
try {
  await main();
} catch (e) {
  failure = e;
  process.stdout.write(`# FATAL ${e && e.message ? e.message : String(e)}\n`);
} finally {
  cleanup();
}

const passed = tests.filter((t) => t.ok).length;
const failed = tests.length - passed;
process.stdout.write(`1..${tests.length}\n`);
log(`total=${tests.length} passed=${passed} failed=${failed}${failure ? " fatal=1" : ""} elapsedMs=${Date.now() - START}`);
log(`RESULT_JSON ${JSON.stringify(results, null, 1)}`);

if (failure || failed > 0) {
  process.exitCode = failure ? 2 : 1;
} else {
  process.exitCode = 0;
}