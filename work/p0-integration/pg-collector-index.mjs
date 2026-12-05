#!/usr/bin/env node
/*
 * p0-integration — verifies the SHIPPED release SQL for the collector index.
 *
 * Artifacts under test (actual files, executed byte-for-byte):
 *   release/collector-budget/COLLECTOR-INDEX-up.sql
 *   release/collector-budget/COLLECTOR-INDEX-down.sql
 *
 * Index (canonical source: work/p0b-collector/targeted-index.sql):
 *   fixtures_af_inj_pending_season_idx ON public.fixtures (season DESC, lid)
 *   WHERE provider='af' AND inj_h IS NULL AND season IS NOT NULL
 *
 * Query (release/odds-display/refresh-af/refresh-af-af46-source.ts ~2813):
 *   SELECT lid, season FROM public.fixtures
 *    WHERE provider='af' AND inj_h IS NULL AND season IS NOT NULL
 *    ORDER BY season DESC LIMIT 1;
 *
 * Bootstrap copied from work/p0-evidence/pg-qualify.mjs (accepted harness):
 * a throwaway postgres:16.6 container (--rm, unique name, ephemeral loopback
 * port, no volume), the same 200,000-row synthetic distribution, VACUUM
 * (ANALYZE) before plan capture. Never a hosted or production database.
 *
 * TAP version 13. Exit 0 only when every assertion passes.
 */
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import net from "node:net";
import path from "node:path";
import { fileURLToPath } from "node:url";

const DEADLINE_MS = 240_000;
const START = Date.now();
const CONTAINER = `mm-p0i-${process.pid}-${Date.now().toString(36)}`;
let containerStarted = false;

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const UP_PATH = path.join(REPO, "release", "collector-budget", "COLLECTOR-INDEX-up.sql");
const DOWN_PATH = path.join(REPO, "release", "collector-budget", "COLLECTOR-INDEX-down.sql");
const COLLECTOR_SRC = path.join(REPO, "release", "odds-display", "refresh-af", "refresh-af-af46-source.ts");

const INDEX = "fixtures_af_inj_pending_season_idx";
const EXACT_QUERY = `SELECT lid,season FROM public.fixtures
  WHERE provider='af' AND inj_h IS NULL AND season IS NOT NULL
  ORDER BY season DESC LIMIT 1;`;

const tests = [];
function test(ok, name, diag = "") {
  tests.push({ ok: !!ok, name, diag });
  const d = diag ? ` # ${diag}` : "";
  process.stdout.write(`${ok ? "ok" : "not ok"} ${tests.length} - ${name}${d}\n`);
}
function remaining() { return DEADLINE_MS - (Date.now() - START); }
function checkDeadline() {
  if (remaining() < 2_000) throw new Error(`DEADLINE_EXCEEDED remaining=${remaining()}ms`);
}
function log(line) { process.stdout.write(`# ${line}\n`); }

function docker(args, opts = {}) {
  checkDeadline();
  const timeout = Math.max(1_000, Math.min(opts.timeout ?? 60_000, remaining()));
  const r = spawnSync("docker", args, {
    encoding: "utf8",
    input: opts.input,
    timeout,
    maxBuffer: 128 * 1024 * 1024,
  });
  if (r.error) throw new Error(`docker ${args[0]} spawn error: ${r.error.message}`);
  if (r.status !== 0) {
    throw new Error(`docker ${args[0]} exit=${r.status}: ${(r.stderr || "").trim().slice(0, 3000)}`);
  }
  return r.stdout;
}

function psql(sql, opts = {}) {
  checkDeadline();
  const out = docker(
    ["exec", "-i", CONTAINER, "psql", "-U", "postgres", "-d", "postgres",
      "-X", "-q", "-v", "ON_ERROR_STOP=1", "-A", "-t", "-F", "\t"],
    { input: sql, timeout: opts.timeout ?? 90_000 }
  );
  return out.replace(/\r/g, "").replace(/\n+$/, "");
}

function one(sql) {
  const out = psql(sql).trim();
  if (out === "") throw new Error(`expected one value, got empty: ${sql.slice(0, 120)}`);
  return out;
}
function int(sql) {
  const v = parseInt(one(sql), 10);
  if (!Number.isFinite(v)) throw new Error(`not an integer: ${one(sql)}`);
  return v;
}

function freePort() {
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

function waitReady(deadlineMs = 60_000) {
  const t0 = Date.now();
  while (Date.now() - t0 < deadlineMs) {
    checkDeadline();
    const r = spawnSync("docker", ["exec", CONTAINER, "pg_isready", "-U", "postgres", "-d", "postgres"],
      { encoding: "utf8", timeout: Math.max(1_000, Math.min(10_000, remaining())) });
    if (r.status === 0) return;
    const until = Date.now() + 400;
    while (Date.now() < until) { /* bounded spin, no shell sleep */ }
  }
  throw new Error("postgres did not become ready within 60s");
}

function sumBuffers(plan) {
  let total = 0;
  for (const line of plan.split("\n")) {
    const m = line.match(/Buffers: shared hit=(\d+)(?: read=(\d+))?/);
    if (m) total += parseInt(m[1], 10) + parseInt(m[2] || "0", 10);
  }
  return total;
}
function heapFetches(plan) {
  let total = 0;
  for (const m of plan.matchAll(/Heap Fetches:\s*(\d+)/g)) total += parseInt(m[1], 10);
  return total;
}
function usesCandidate(plan) { return plan.includes(INDEX); }
function usesIndexOnly(plan) { return /Index Only Scan/.test(plan); }
function hasSeqScan(plan) { return /Seq Scan/.test(plan); }
function hasSortNode(plan) { return /^\s*->\s*Sort\b/m.test(plan); }
function execTimeMs(plan) {
  const m = plan.match(/Execution Time:\s*([\d.]+)\s*ms/);
  if (!m) throw new Error("no Execution Time in plan:\n" + plan);
  return parseFloat(m[1]);
}
function planLineSummary(plan) {
  return plan.split("\n").filter((l) => /Scan|Sort|Limit/.test(l)).map((l) => l.trim()).join(" | ");
}
function indexExists() {
  return int(`SELECT count(*) FROM pg_indexes WHERE schemaname='public' AND indexname='${INDEX}';`) === 1;
}
function indexDef() {
  return one(`SELECT indexdef FROM pg_indexes WHERE schemaname='public' AND indexname='${INDEX}';`);
}
function indexValid() {
  const [valid, ready] = one(`SELECT indisvalid,indisready FROM pg_index WHERE indexrelid='public.${INDEX}'::regclass;`).split("\t");
  return valid === "t" && ready === "t";
}
function stripSqlComments(sql) {
  return sql.split(/\r?\n/).map((l) => l.replace(/--.*$/, "")).join("\n");
}

const results = {};
const upRaw = readFileSync(UP_PATH, "utf8");
const downRaw = readFileSync(DOWN_PATH, "utf8");
const upSql = stripSqlComments(upRaw);
const downSql = stripSqlComments(downRaw);

function assertSourceQuery() {
  const src = readFileSync(COLLECTOR_SRC, "utf8");
  const anchor = '.from("fixtures").select("lid,season")';
  const at = src.indexOf(anchor);
  if (at < 0) throw new Error(`collector query anchor not found in ${COLLECTOR_SRC}`);
  const span = src.slice(at, at + 400);
  const end = span.indexOf('.limit(1);');
  if (end < 0) throw new Error("collector query .limit(1); not found after anchor");
  const chain = span.slice(0, end);
  return {
    chain: chain.replace(/\s+/g, " ").trim(),
    filtersAf: chain.includes('.eq("provider", "af")'),
    filtersPending: chain.includes('.is("inj_h", null)'),
    filtersSeason: chain.includes('.not("season", "is", null)'),
    orderCount: (chain.match(/\.order\(/g) || []).length,
    ordersSeasonDesc: chain.includes('.order("season", { ascending: false })'),
  };
}

async function main() {
  // ---- static: files are independently runnable and non-concurrent ----------
  const upStatements = upSql.split(";").map((s) => s.trim()).filter(Boolean);
  const downStatements = downSql.split(";").map((s) => s.trim()).filter(Boolean);
  results.upStatement = upStatements;
  results.downStatement = downStatements;

  const upCreates = upSql.match(/create\s+index\s+if\s+not\s+exists/gi) || [];
  const downDrops = downSql.match(/drop\s+index\s+if\s+exists/gi) || [];
  test(upCreates.length === 1, "up file contains exactly one CREATE INDEX IF NOT EXISTS",
    `creates=${upCreates.length}`);
  test(downDrops.length === 1, "down file contains exactly one DROP INDEX IF EXISTS",
    `drops=${downDrops.length}`);
  test(upSql.lastIndexOf("$guard$;") < upSql.search(/create\s+index\s+if\s+not\s+exists/i) &&
    upSql.search(/do\s+\$verify\$/i) > upSql.search(/create\s+index\s+if\s+not\s+exists/i),
    "up file guards before creation and verifies after it");
  test(downSql.lastIndexOf("$guard$;") < downSql.search(/drop\s+index\s+if\s+exists/i) &&
    downSql.search(/do\s+\$verify\$/i) > downSql.search(/drop\s+index\s+if\s+exists/i),
    "down file guards before the drop and verifies after it");
  test(!/concurrently/i.test(upSql) && !/concurrently/i.test(downSql),
    "neither file uses CONCURRENTLY (plain build, transaction-safe)");
  test(/refusing to drop/i.test(downSql) && /is not the collector index/i.test(upSql),
    "both files refuse an index of this name that is not the collector index");
  test(!/\\i\b|include/i.test(upSql) && !/\\i\b|include/i.test(downSql),
    "neither file references the other (independently runnable)");
  const named = new Set([...(`${upSql} ${downSql}`).matchAll(/public\.([a-z0-9_]+_idx)\b/gi)].map((m) => m[1]));
  test(named.size === 1 && named.has(INDEX) &&
    upSql.includes(INDEX) && downSql.includes(INDEX),
    "both files name the same single index and no other", [...named].join(","));
  const upNorm = upSql.replace(/\s+/g, " ").toLowerCase();
  test(upNorm.includes("on public.fixtures (season desc, lid)"),
    "up file declares the key order (season DESC, lid)");
  test(upNorm.includes("provider = 'af'") && upNorm.includes("inj_h is null") && upNorm.includes("season is not null"),
    "up file declares the exact partial predicate");

  // ---- static: the real collector query has no ORDER BY tiebreaker ---------
  const q = assertSourceQuery();
  results.sourceChain = q.chain;
  test(q.filtersAf && q.filtersPending && q.filtersSeason,
    "collector source applies provider='af', inj_h IS NULL, season IS NOT NULL");
  test(q.orderCount === 1 && q.ordersSeasonDesc,
    "collector source orders by season DESC only (no deterministic tiebreaker)",
    `orderClauses=${q.orderCount}`);

  // ---- container lifecycle -------------------------------------------------
  const port = await freePort();
  log(`container=${CONTAINER} port=${port} image=postgres:16.6 deadline=${DEADLINE_MS}ms`);
  docker(["run", "-d", "--rm", "--name", CONTAINER,
    "-p", `127.0.0.1:${port}:5432`,
    "-e", "POSTGRES_PASSWORD=p0i-local-only",
    "-e", "POSTGRES_DB=postgres",
    "postgres:16.6"], { timeout: 120_000 });
  containerStarted = true;
  waitReady();
  const version = one("SHOW server_version;");
  results.serverVersion = version;
  test(/^16\.6\b/.test(version), "isolated server is PostgreSQL 16.6", `server_version=${version}`);

  // ---- synthetic fixtures at representative scale (same as accepted run) ---
  psql(`
CREATE TABLE public.fixtures (
  fxid    text PRIMARY KEY,
  provider text NOT NULL,
  lid     text NOT NULL,
  season  integer,
  inj_h   integer,
  kickoff timestamptz NOT NULL
);
INSERT INTO public.fixtures (fxid, provider, lid, season, inj_h, kickoff)
SELECT
  'sx' || g,
  CASE WHEN g % 100 < 55 THEN 'af' ELSE 'sportmonks' END,
  CASE WHEN g % 100 < 55 THEN 'L' || (((g / 97) % 80) + 1)
       ELSE 'S' || (((g / 97) % 60) + 1) END,
  CASE WHEN g % 100 < 55
       THEN (CASE WHEN g % 1000 = 0 THEN NULL ELSE 2015 + (g % 12) END)
       ELSE NULL END,
  CASE WHEN g % 100 < 55
       THEN (CASE WHEN g % 97 = 0 THEN NULL ELSE 0 END)
       ELSE NULL END,
  timestamptz '2024-01-01 00:00:00+00' + (g % 5000) * interval '1 hour'
FROM generate_series(1, 200000) AS g;
CREATE INDEX fixtures_provider_idx ON public.fixtures (provider);
VACUUM (ANALYZE) public.fixtures;
`);
  const rows = int("SELECT count(*) FROM public.fixtures;");
  results.rows = rows;
  test(rows === 200_000, "synthetic fixtures table has 200000 rows", `rows=${rows}`);
  results.pendingRows = int("SELECT count(*) FROM public.fixtures WHERE provider='af' AND inj_h IS NULL AND season IS NOT NULL;");
  results.maxSeason = int("SELECT max(season) FROM public.fixtures WHERE provider='af' AND inj_h IS NULL AND season IS NOT NULL;");

  // ---- baseline before the index ------------------------------------------
  const beforePlan = psql(`EXPLAIN (ANALYZE, BUFFERS) ${EXACT_QUERY}`);
  results.beforePlan = planLineSummary(beforePlan);
  results.beforeBuffers = sumBuffers(beforePlan);
  results.beforeMs = execTimeMs(beforePlan);
  test(hasSeqScan(beforePlan) && !usesCandidate(beforePlan),
    "before install: exact query is a Seq Scan, candidate absent",
    planLineSummary(beforePlan));

  // ---- install the ACTUAL up file, then run it a second time --------------
  psql(upRaw);
  const created = indexExists();
  const defFirst = created ? indexDef() : "";
  psql(upRaw); // must be a no-op, not an error
  const createdAgain = indexExists();
  const defSecond = createdAgain ? indexDef() : "";
  results.created = created;
  results.indexDef = defFirst;
  results.indexDefStable = defFirst === defSecond;
  test(created, "running the release up file installs the index");
  test(createdAgain && defFirst === defSecond,
    "running the up file twice is a no-op (same index, same definition)");
  test(indexValid(), "installed index is valid and ready");
  test(/using btree \(season desc, lid\)/i.test(defFirst) &&
    /where .*provider = 'af'::text.*inj_h is null.*season is not null/i.test(defFirst),
    "installed definition has (season DESC, lid) and the exact predicate", defFirst);

  // ---- exact ownership and standalone-ness ---------------------------------
  const idxOwner = one(`SELECT c.relowner::regrole::text FROM pg_class c
    WHERE c.oid='public.${INDEX}'::regclass;`);
  const tblOwner = one(`SELECT relowner::regrole::text FROM pg_class
    WHERE oid='public.fixtures'::regclass;`);
  results.idxOwner = idxOwner;
  results.tblOwner = tblOwner;
  test(idxOwner === tblOwner,
    "index owner is the table owner (a rebuild cannot change who owns it)",
    `index=${idxOwner} table=${tblOwner}`);
  const idxFlags = one(`SELECT i.indisunique,i.indisprimary,
      (SELECT count(*) FROM pg_constraint k WHERE k.conindid=i.indexrelid)
    FROM pg_index i WHERE i.indexrelid='public.${INDEX}'::regclass;`).split("\t");
  results.idxFlags = idxFlags;
  test(idxFlags[0] === "f" && idxFlags[1] === "f" && idxFlags[2] === "0",
    "index is standalone: not unique, not a primary key, no constraint depends on it",
    `unique=${idxFlags[0]} primary=${idxFlags[1]} constraints=${idxFlags[2]}`);

  // ---- same-season tie: the deterministic spelling is free ----------------
  const detQuery = `SELECT lid,season FROM public.fixtures
    WHERE provider='af' AND inj_h IS NULL AND season IS NOT NULL
    ORDER BY season DESC, lid LIMIT 1`;
  const detPlan = psql(`EXPLAIN (ANALYZE, BUFFERS) ${detQuery};`);
  results.detPlan = planLineSummary(detPlan);
  results.detHeapFetches = heapFetches(detPlan);
  test(usesCandidate(detPlan) && usesIndexOnly(detPlan) && !hasSeqScan(detPlan) && !/\bSort\b/.test(detPlan),
    "ORDER BY season DESC, lid is served by the index with no sort",
    planLineSummary(detPlan));
  test(results.detHeapFetches === 0,
    "ORDER BY season DESC, lid needs no heap fetch", `heapFetches=${results.detHeapFetches}`);
  const det1 = one(detQuery);
  const det2 = one(detQuery);
  const detSeq = one(`SET enable_indexscan=off; SET enable_indexonlyscan=off;
SET enable_bitmapscan=off;
${detQuery};`);
  results.detRow = det1;
  test(det1 === det2 && det1 === detSeq,
    "ORDER BY season DESC, lid returns the same row every time and matches the forced Seq Scan",
    `index=${det1.replace(/\t/g, "/")} again=${det2.replace(/\t/g, "/")} seq=${detSeq.replace(/\t/g, "/")}`);
  const tieRows = int(`SELECT count(*) FROM public.fixtures
    WHERE provider='af' AND inj_h IS NULL AND season IS NOT NULL
      AND season=(SELECT max(season) FROM public.fixtures
                   WHERE provider='af' AND inj_h IS NULL AND season IS NOT NULL);`);
  results.tieRowsAtRun = tieRows;
  test(tieRows > 1,
    "ties are exercised here, so the tiebreaker result is meaningful", `rowsAtMaxSeason=${tieRows}`);

  psql("VACUUM (ANALYZE) public.fixtures;");

  // ---- size ratio (<1% of heap) -------------------------------------------
  const sizeRow = one(`SELECT pg_relation_size('public.fixtures'),
      pg_relation_size('public.${INDEX}');`).split("\t").map((x) => parseInt(x, 10));
  results.heapBytes = sizeRow[0];
  results.indexBytes = sizeRow[1];
  results.indexPctOfHeap = (100 * sizeRow[1] / sizeRow[0]);
  test(sizeRow[1] > 0 && results.indexPctOfHeap < 1,
    "index size is positive and under 1% of heap",
    `index=${sizeRow[1]}B heap=${sizeRow[0]}B pct=${results.indexPctOfHeap.toFixed(3)}%`);

  // ---- exact query after install: custom match, no heap, no sort ----------
  const afterPlan = psql(`EXPLAIN (ANALYZE, BUFFERS) ${EXACT_QUERY}`);
  const afterRaw = one(EXACT_QUERY).split("\t");
  const [afterLid, afterSeason] = [afterRaw[0], parseInt(afterRaw[1], 10)];
  results.afterPlan = planLineSummary(afterPlan);
  results.afterPlanFull = afterPlan;
  results.afterBuffers = sumBuffers(afterPlan);
  results.afterMs = execTimeMs(afterPlan);
  results.afterRow = { lid: afterLid, season: afterSeason };
  results.afterHeapFetches = heapFetches(afterPlan);

  test(usesCandidate(afterPlan) && usesIndexOnly(afterPlan) && !hasSeqScan(afterPlan),
    "after install: exact query is an Index Only Scan on the candidate",
    planLineSummary(afterPlan));
  test(!hasSortNode(afterPlan),
    "after install: plan has no Sort node (ORDER BY is served by the index)");
  test(results.afterHeapFetches === 0,
    "after install: zero heap fetches for the covered columns",
    `heapFetches=${results.afterHeapFetches}`);
  test(afterSeason === results.maxSeason,
    "after install: returned season equals max(season) over the predicate",
    `season=${afterSeason} max=${results.maxSeason}`);
  test(results.afterBuffers < results.beforeBuffers,
    "after install: fewer shared buffers than the Seq Scan",
    `before=${results.beforeBuffers} after=${results.afterBuffers}; ${results.beforeMs}ms -> ${results.afterMs}ms`);

  // ---- tie semantics -------------------------------------------------------
  const tieCount = int(`SELECT count(*) FROM public.fixtures
    WHERE provider='af' AND inj_h IS NULL AND season IS NOT NULL AND season=${results.maxSeason};`);
  const totalPending = results.pendingRows;
  const distinctPendingPairs = int(`SELECT count(DISTINCT (lid,season)) FROM public.fixtures
    WHERE provider='af' AND inj_h IS NULL AND season IS NOT NULL;`);
  results.tieCount = tieCount;
  results.pendingRows = totalPending;
  results.distinctPendingPairs = distinctPendingPairs;

  test(tieCount > 1,
    "ties exist at max season: ORDER BY season alone is not unique",
    `tieCount=${tieCount} season=${results.maxSeason}`);
  test(distinctPendingPairs < totalPending,
    "duplicate (season, lid) rows exist, so index tie reordering cannot change the projection",
    `rows=${totalPending} distinctPairs=${distinctPendingPairs}`);

  const topRows = psql(`SET enable_seqscan=off;
SET enable_bitmapscan=off;
SELECT season FROM (
  SELECT lid,season FROM public.fixtures
   WHERE provider='af' AND inj_h IS NULL AND season IS NOT NULL
   ORDER BY season DESC LIMIT 10
) t;`).trim().split("\n").map((x) => parseInt(x, 10));
  results.topTenSeasons = topRows;
  test(topRows.length === 10 && topRows.every((s) => s === results.maxSeason),
    "index-order LIMIT returns only max-season rows (season-major order holds)",
    `seasons=${topRows.join(",")}`);

  const seqRowRaw = one(`SET enable_indexscan=off;
SET enable_indexonlyscan=off;
SET enable_bitmapscan=off;
${EXACT_QUERY}`).split("\t");
  const seqSeason = parseInt(seqRowRaw[1], 10);
  results.seqRow = { lid: seqRowRaw[0], season: seqSeason };
  results.tieLidDiffers = seqRowRaw[0] !== afterLid;
  test(seqSeason === results.maxSeason,
    "forced Seq Scan also returns a max-season row (LIMIT class is unchanged)",
    `indexLid=${afterLid} seqLid=${seqRowRaw[0]} differs=${results.tieLidDiffers}`);
  const seqRowMatches = int(`SELECT count(*) FROM public.fixtures
    WHERE provider='af' AND inj_h IS NULL AND season IS NOT NULL
      AND lid='${seqRowRaw[0]}' AND season=${seqSeason};`) > 0;
  results.seqRowMatchesPredicate = seqRowMatches;
  test(seqRowMatches,
    "forced Seq Scan row also satisfies the full predicate (both plans return a valid max-season row)",
    `indexLid=${afterLid} seqLid=${seqRowRaw[0]}`);

  // ---- prepared statement: custom vs generic ------------------------------
  const prep = `PREPARE pgq(text) AS
  SELECT lid,season FROM public.fixtures
   WHERE provider=$1 AND inj_h IS NULL AND season IS NOT NULL
   ORDER BY season DESC LIMIT 1;
`;
  const customPlan = psql(`${prep}SET plan_cache_mode=force_custom_plan;
EXPLAIN (ANALYZE, BUFFERS) EXECUTE pgq('af');`);
  const genericPlan = psql(`${prep}SET plan_cache_mode=force_generic_plan;
EXPLAIN (ANALYZE, BUFFERS) EXECUTE pgq('af');`);
  const literalPrep = `PREPARE pgl AS
  SELECT lid,season FROM public.fixtures
   WHERE provider='af' AND inj_h IS NULL AND season IS NOT NULL
   ORDER BY season DESC LIMIT 1;
`;
  const literalGenericPlan = psql(`${literalPrep}SET plan_cache_mode=force_generic_plan;
EXPLAIN (ANALYZE, BUFFERS) EXECUTE pgl;`);

  const customRes = one(`${prep}SET plan_cache_mode=force_custom_plan;
EXECUTE pgq('af');`).split("\n").pop().split("\t");
  const genericRes = one(`${prep}SET plan_cache_mode=force_generic_plan;
EXECUTE pgq('af');`).split("\n").pop().split("\t");

  results.customPlan = planLineSummary(customPlan);
  results.customPlanFull = customPlan;
  results.customBuffers = sumBuffers(customPlan);
  results.customMs = execTimeMs(customPlan);
  results.customHeapFetches = heapFetches(customPlan);
  results.genericPlan = planLineSummary(genericPlan);
  results.genericPlanFull = genericPlan;
  results.genericBuffers = sumBuffers(genericPlan);
  results.genericMs = execTimeMs(genericPlan);
  results.literalGenericPlan = planLineSummary(literalGenericPlan);
  results.literalGenericPlanFull = literalGenericPlan;
  results.literalGenericBuffers = sumBuffers(literalGenericPlan);
  results.literalGenericMs = execTimeMs(literalGenericPlan);
  results.literalGenericHeapFetches = heapFetches(literalGenericPlan);

  test(usesCandidate(customPlan) && usesIndexOnly(customPlan) && !hasSeqScan(customPlan),
    "custom plan ($1='af') uses the candidate (Index Only Scan)",
    `buffers=${results.customBuffers} ms=${results.customMs}`);
  test(results.customHeapFetches === 0 && parseInt(customRes[1], 10) === results.maxSeason,
    "custom plan has zero heap fetches and returns max season",
    `heapFetches=${results.customHeapFetches} season=${customRes[1]}`);

  // Documented limitation: a forced generic plan cannot prove provider='af'.
  test(!usesCandidate(genericPlan),
    "forced generic plan ($1) cannot use the partial index (provider is unprovable)",
    `buffers=${results.genericBuffers} ms=${results.genericMs}`);
  test(!hasSeqScan(genericPlan) && parseInt(genericRes[1], 10) === results.maxSeason,
    "forced generic plan falls back to an existing index and still returns max season",
    planLineSummary(genericPlan));

  test(usesCandidate(literalGenericPlan) && usesIndexOnly(literalGenericPlan) && !hasSeqScan(literalGenericPlan),
    "generic plan with a literal provider='af' uses the candidate",
    `buffers=${results.literalGenericBuffers} ms=${results.literalGenericMs}`);
  test(results.literalGenericHeapFetches === 0,
    "literal generic plan has zero heap fetches",
    `heapFetches=${results.literalGenericHeapFetches}`);

  // ---- rollback: actual down file, twice, then up again -------------------
  psql(downRaw);
  const dropped = !indexExists();
  psql(downRaw); // DROP IF EXISTS must also be a no-op
  const droppedAgain = !indexExists();
  results.dropped = dropped;
  results.droppedIdempotent = droppedAgain;
  test(dropped, "running the release down file removes the index");
  test(droppedAgain, "running the down file twice is a no-op");

  const afterDropPlan = psql(`EXPLAIN (ANALYZE, BUFFERS) ${EXACT_QUERY}`);
  results.afterDropPlan = planLineSummary(afterDropPlan);
  test(!usesCandidate(afterDropPlan),
    "rollback: exact query no longer uses the candidate",
    planLineSummary(afterDropPlan));

  psql(upRaw);
  const restored = indexExists();
  const restoredDef = restored ? indexDef() : "";
  results.restored = restored;
  results.restoredDefMatches = restoredDef === defFirst;
  test(restored && restoredDef === defFirst,
    "running the up file again restores the identical index (round-trip)");

  // ---- impostor: a look-alike name must be refused, not dropped or accepted --
  psql(`DROP INDEX public.${INDEX};
    CREATE INDEX ${INDEX} ON public.fixtures (lid) WHERE provider='af';`);
  let downRefused = false;
  let downMessage = "";
  try { psql(downRaw); } catch (e) { downRefused = true; downMessage = e.message; }
  results.downRefusedImpostor = downRefused;
  test(downRefused && indexExists() && /not the collector index/.test(downMessage),
    "down refuses to drop a same-named index that is not the collector index",
    downMessage.slice(0, 200));
  let upRefused = false;
  let upMessage = "";
  try { psql(upRaw); } catch (e) { upRefused = true; upMessage = e.message; }
  results.upRefusedImpostor = upRefused;
  test(upRefused && /not the collector index/.test(upMessage),
    "up refuses to proceed over a same-named index that is not the collector index",
    upMessage.slice(0, 200));

  psql(`DROP INDEX public.${INDEX};`);
  psql(upRaw);
  test(indexExists() && indexValid() && indexDef() === defFirst,
    "removing the impostor lets the real index install and match the original definition");
}

function cleanup() {
  if (!containerStarted) return;
  const r = spawnSync("docker", ["rm", "-f", CONTAINER],
    { encoding: "utf8", timeout: 30_000 });
  if (r.status !== 0) log(`WARNING: container cleanup failed for ${CONTAINER}: ${(r.stderr || "").trim()}`);
  else log(`container ${CONTAINER} removed (--rm, no volume)`);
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
log(`RESULT_JSON ${JSON.stringify(results)}`);

if (failure || failed > 0) {
  process.exitCode = failure ? 2 : 1;
} else {
  process.exitCode = 0;
}
