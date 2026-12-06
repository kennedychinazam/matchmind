#!/usr/bin/env node
/*
 * p0-integration — history function semantic equivalence and pagination.
 *
 * Isolated postgres:16.6, --network none, --rm, unique name, no volume, no hosted database.
 * Installs the repository's own synthetic bootstrap, PROPOSAL-up.sql, LOGOS-up.sql and the
 * HISTORY-PREDICTION-FIRST incremental pair, then:
 *   1. runs the history assertions from test/bounded-window-sql.test.mjs (pagination, order,
 *      edition binding, projection, cursor validation, immutable source, grants);
 *   2. asserts the incremental up returns byte-identical pages to the prior function;
 *   3. asserts the incremental down restores the prior function definition byte-for-byte;
 *   4. repeats on the PROPOSAL-up.sql-only path (no LOGOS projection, no logo columns).
 *
 * TAP version 13. Exit 0 only when every assertion passes.
 */
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import crypto from "node:crypto";
import net from "node:net";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, "..", "..");
const DEADLINE_MS = 600_000;
const START = Date.now();
const CONTAINER = `mm-sem-${crypto.randomBytes(4).toString("hex")}`;
let started = false;
const left = () => DEADLINE_MS - (Date.now() - START);

const tests = [];
function test(ok, name, diag = "") {
  tests.push({ ok: !!ok, name, diag });
  const d = diag ? ` # ${String(diag).replace(/\s+/g, " ").slice(0, 500)}` : "";
  process.stdout.write(`${ok ? "ok" : "not ok"} ${tests.length} - ${name}${d}\n`);
}
function log(line) { process.stdout.write(`# ${line}\n`); }

function docker(args, opts = {}) {
  const r = spawnSync("docker", args, { encoding: "utf8", input: opts.input,
    timeout: Math.max(1000, Math.min(opts.timeout ?? 60000, left())), maxBuffer: 128 << 20, windowsHide: true });
  if (r.error) throw new Error(`docker ${args[0]}: ${r.error.message}`);
  if (r.status !== 0) throw new Error(`docker ${args[0]} exit=${r.status}: ${(r.stderr || r.stdout || "").trim().slice(0, 2000)}`);
  return r.stdout;
}
const PSQL = ["exec", "-i", CONTAINER, "psql", "-U", "postgres", "-d", "postgres", "-X", "-q", "-v", "ON_ERROR_STOP=1", "-A", "-t", "-F", "\t"];
function psqlRaw(sql, opts = {}) {
  const r = spawnSync("docker", PSQL, { encoding: "utf8", input: sql,
    timeout: Math.max(1000, Math.min(opts.timeout ?? 180000, left())), maxBuffer: 128 << 20, windowsHide: true });
  return { status: r.status, out: (r.stdout || "").replace(/\r/g, ""), err: (r.stderr || "").trim() };
}
function psql(sql, opts = {}) {
  const r = psqlRaw(sql, opts);
  if (r.status !== 0) throw new Error(`psql exit=${r.status}: ${r.err.slice(0, 1200)}\n--- sql ---\n${sql.slice(0, 600)}`);
  return r.out.replace(/\n+$/, "");
}
function one(sql) { const v = psql(sql).trim(); if (v === "") throw new Error(`empty: ${sql.slice(0, 120)}`); return v; }
function waitReady() {
  const t0 = Date.now();
  while (Date.now() - t0 < 90000) {
    // The init-time server accepts a query and then shuts down to restart. Wait for the init
    // process to finish before trusting a successful query.
    const logs = spawnSync("docker", ["logs", CONTAINER], { encoding: "utf8", timeout: 10000, windowsHide: true });
    if ((logs.stdout || "").includes("init process complete")) {
      const r = spawnSync("docker", ["exec", CONTAINER, "psql", "-U", "postgres", "-d", "postgres", "-X", "-q", "-A", "-t", "-c", "select 1"],
        { encoding: "utf8", timeout: 10000, windowsHide: true });
      if (r.status === 0 && (r.stdout || "").trim() === "1") return;
    }
    const until = Date.now() + 400; while (Date.now() < until) {}
  }
  throw new Error("not ready");
}
function freePort() {
  return new Promise((res, rej) => { const s = net.createServer(); s.unref(); s.on("error", rej);
    s.listen(0, "127.0.0.1", () => { const p = s.address().port; s.close(() => res(p)); }); });
}

const PUB = "33333333-3333-4333-8333-333333333333";
const A = "11111111-1111-4111-8111-111111111111";
const as = (role, sub, q) => psql(`begin;set local role ${role};${sub ? `select 1 where set_config('request.jwt.claims','{"sub":"${sub}","role":"${role}"}',true) is null;` : ""}${q};commit;`);
const publish = () => JSON.parse(as("authenticated", PUB, "select public.matchmind_publish_display_v1()::text"));
const history = (d, f) => JSON.parse(as("anon", null, `select public.matchmind_history_v1(${d ? `'${d}'::date,${f}` : ""})::text`));

function walk() {
  const pages = [];
  let cursor = null;
  for (let i = 0; i < 400; i++) {
    const p = history(cursor && cursor.date, cursor && cursor.fxid);
    pages.push(p);
    if (p.next === null || p.next === undefined) break;
    cursor = p.next;
  }
  return pages;
}
function historyDef() { return one("select pg_get_functiondef('mm_fixture_delivery.history(date,bigint)'::regprocedure);"); }

async function main() {
  const port = await freePort();
  const pw = crypto.randomBytes(18).toString("hex");
  log(`container=${CONTAINER} port=127.0.0.1:${port} image=postgres:16.6 deadline=${DEADLINE_MS}ms`);
  docker(["run", "-d", "--rm", "--name", CONTAINER, "--network", "none", "-e", `POSTGRES_PASSWORD=${pw}`, "-e", "POSTGRES_DB=postgres", "postgres:16.6"], { timeout: 180000 });
  started = true;
  waitReady();
  const version = one("SHOW server_version;");
  test(/^16\.6\b/.test(version), "isolated local server is PostgreSQL 16.6", `server_version=${version}`);
  psql("set timezone='UTC';");

  const read = (p) => readFileSync(path.join(REPO, p), "utf8");
  const bootstrap = read("backend/fixture-delivery/synthetic-bootstrap.sql");
  const proposal = read("backend/fixture-delivery/PROPOSAL-up.sql");
  const logos = read("release/production-cutover/LOGOS-up.sql");
  const up = read("release/history-prediction-first/HISTORY-PREDICTION-FIRST-up.sql");
  const down = read("release/history-prediction-first/HISTORY-PREDICTION-FIRST-down.sql");

  test(proposal.includes("from public.predictions p join public.fixtures f on f.fxid=p.fxid"),
    "PROPOSAL-up.sql keeps the plain history join");
  test(up.includes("join lateral(select fxid,lid,lname,lcountry,date,time,status,elapsed,home,away,gh,ga,ft_h,ft_a,ht_h,ht_a,updated_at,provider,home_logo,away_logo,llogo from public.fixtures where fxid=p.fxid offset 0) f on true"),
    "incremental up carries the logo-aware LATERAL select list");
  test(up.includes("join lateral(select fxid,lid,lname,lcountry,date,time,status,elapsed,home,away,gh,ga,ft_h,ft_a,ht_h,ht_a,updated_at,provider from public.fixtures where fxid=p.fxid offset 0) f on true"),
    "incremental up carries the logo-free LATERAL select list");
  test(down.includes("from public.predictions p join public.fixtures f on f.fxid=p.fxid"),
    "incremental down restores the plain join");

  psql(bootstrap);
  psql("alter table public.fixtures alter column lname drop not null;");
  const today = "(now() at time zone 'UTC')::date";
  // fixtures.date is DATE on the qualified branch; the existing test still casts to ::text and
  // would fail here. This harness uses DATE values directly and casts only the text kickoff.
  psql(`insert into public.fixtures select 920000+n,2,'Old League','Old Country',(${today}-30-(n%40)),'15:00','FT',null,'Old Home '||n,'Old Away '||n,1,1,1,1,0,0,null,'synthetic',null from generate_series(1,600) n;
       insert into public.predictions select fxid,lid,lname,home,away,'X',.4,'Draw',.3,.4,.3,1.1,1.1,date::text,time,'2026-07-31T12:00:00.000Z',null,'X',355 from public.fixtures where fxid between 920001 and 920600;`);
  psql(`insert into public.fixtures values(930001,2,null,'Old Country',(${today}+1),'18:00','NS',null,'Named Home','Named Away',null,null,null,null,null,null,null,'synthetic',null),
                                         (930002,77,null,'Nowhere',(${today}+2),'18:00','NS',null,'Neutral Home','Neutral Away',null,null,null,null,null,null,null,'synthetic',null);
       insert into public.predictions values(930001,2,null,'Named Home','Named Away','1',.5,'Home',.5,.3,.2,1.4,1,(${today}+1)::text,'18:00','2026-11-20T10:00:00.000Z',null,'1',358),
                                            (930002,77,null,'Neutral Home','Neutral Away','2',.5,'Away',.2,.3,.5,1,1.4,(${today}+2)::text,'18:00','2026-11-20T10:00:00.000Z',null,'2',358);`);
  const sourceDigest = () => one("select md5(coalesce(jsonb_agg(to_jsonb(p) order by fxid)::text,'')) from public.predictions p;");
  const before = sourceDigest();

  psql(proposal);
  test(true, "PROPOSAL-up.sql installs cleanly");
  const baseDef = historyDef();
  test(baseDef.includes("from public.predictions p join public.fixtures f on f.fxid=p.fxid"), "base history() is the plain join");
  test(!baseDef.includes("home_logo"), "base history() has no logo projection");

  // Authority is the server's: nobody is enrolled yet.
  test(JSON.parse(as("authenticated", PUB, "select public.matchmind_publisher_v1()::text")).publisher === false,
    "publisher authority is false before enrolment");
  const denied = psqlRaw(`begin;set local role authenticated;select 1 where set_config('request.jwt.claims','{"sub":"${PUB}","role":"authenticated"}',true) is null;select public.matchmind_publish_display_v1();commit;`);
  test(denied.status !== 0 && /Scoped publisher required/.test(denied.err), "publish is refused without a scoped publisher");
  const anonPub = psqlRaw(`begin;set local role anon;select public.matchmind_publisher_v1();commit;`);
  test(anonPub.status !== 0 && /permission denied/.test(anonPub.err), "anon cannot read publisher authority");

  psql(`insert into mm_fixture_delivery.principals values('${PUB}','publisher',true,now()+interval '1 hour','synthetic-only'),('${A}','research',true,now()+interval '1 hour','synthetic-only');`);
  test(JSON.parse(as("authenticated", PUB, "select public.matchmind_publisher_v1()::text")).publisher === true, "enrolled publisher is recognised");
  test(JSON.parse(as("authenticated", A, "select public.matchmind_publisher_v1()::text")).publisher === false, "research principal is not a publisher");

  const r = publish();
  const total = +one("select count(*) from public.predictions;");
  const inWindow = +one(`select count(*) from public.predictions p join public.fixtures f using(fxid) where f.date::date between ${today}-6 and ${today}+7;`);
  test(r.predictions === inWindow && total >= 747 && inWindow === 2, "edition holds exactly the window predictions", `total=${total} inWindow=${inWindow}`);
  test(r.cards === +one(`select count(*) from public.fixtures where date::date between ${today}-6 and ${today}+7;`), "edition holds exactly the window fixtures");

  const hist = JSON.parse(as("anon", null, "select public.matchmind_display_v1('history')::text"));
  test(hist.history_paged === true, "the window edition tells the client to page the rest");
  const label = Object.fromEntries(hist.cards.filter((c) => c.prediction).map((c) => [c.fxid, c.prediction.lname]));
  test(label[930001] === "Old League", "null lname resolved from the competition");
  test(label[930002] === "Competition", "unresolvable lname gets the neutral label");
  const basePages = walk();

  // ---- Path A: production order, PROPOSAL-up.sql then LOGOS-up.sql ----------
  psql("alter table public.fixtures add column home_logo text, add column away_logo text, add column llogo text;");
  psql("update public.fixtures set home_logo='https://media.api-sports.io/football/teams/1.png',away_logo='https://media.api-sports.io/football/teams/2.png',llogo='https://media.api-sports.io/football/leagues/2.png' where fxid between 920001 and 920600;");
  psql(logos);
  test(true, "LOGOS-up.sql installs after PROPOSAL-up.sql");
  const logosDef = historyDef();
  const logosPages = walk();
  test(logosDef.includes("'home_logo',nullif(f.home_logo,'')"), "LOGOS-up.sql rewrites history() to read the logo columns");
  test(logosDef.includes("from public.predictions p join public.fixtures f on f.fxid=p.fxid"), "LOGOS history() still uses the plain join");

  psql(up);
  test(true, "HISTORY-PREDICTION-FIRST-up.sql installs after LOGOS-up.sql");
  const optDef = historyDef();
  const optPages = walk();
  test(optDef.includes("join lateral(select fxid,lid,lname,lcountry,date,time,status,elapsed,home,away,gh,ga,ft_h,ft_a,ht_h,ht_a,updated_at,provider,home_logo,away_logo,llogo from public.fixtures where fxid=p.fxid offset 0) f on true"),
    "optimized history() selects the logo columns in the LATERAL");
  test(JSON.stringify(optPages) === JSON.stringify(logosPages), "optimized pages are byte-identical to the prior pages", `pages=${optPages.length}`);
  test(optPages.flatMap((p) => p.cards).every((c) => Object.hasOwn(c, "home_logo") && Object.hasOwn(c, "away_logo") && Object.hasOwn(c, "llogo")),
    "every optimized card still carries the three logo fields");

  // History pages: everything outside the window, once each, newest first, same edition.
  const seen = new Set(hist.cards.filter((c) => c.prediction).map((c) => c.fxid));
  let cursor = null, pages = 0, last = null, orderOk = true, pageOk = true, predOk = true, editionOk = true;
  do {
    const p = history(cursor && cursor.date, cursor && cursor.fxid);
    pages++;
    if (p.version !== "matchmind-display/1" || p.screen !== "history") pageOk = false;
    if (p.edition_id !== r.edition_id) editionOk = false;
    if (p.cards.length > 250) pageOk = false;
    for (const c of p.cards) {
      if (!c.prediction) predOk = false;
      if (seen.has(c.fxid)) orderOk = false;
      seen.add(c.fxid);
      const k = [c.date, c.fxid];
      if (last && !(k[0] < last[0] || (k[0] === last[0] && k[1] < last[1]))) orderOk = false;
      last = k;
    }
    cursor = p.next;
  } while (cursor);
  test(pageOk, "every history page is the history screen, at most 250 cards");
  test(editionOk, "every history page names the same edition");
  test(predOk, "every history card carries its prediction");
  test(orderOk, "no repeats and strict keyset order");
  test(pages === 3, "history needs three pages", `pages=${pages}`);
  test(seen.size === total, "edition plus history account for every prediction", `seen=${seen.size} total=${total}`);
  const badCursor = psqlRaw(`begin;set local role anon;select public.matchmind_history_v1('2026-01-01'::date,null);commit;`);
  test(badCursor.status !== 0 && /Incomplete history cursor/.test(badCursor.err), "an incomplete cursor is refused");
  test(sourceDigest() === before, "immutable prediction rows are unchanged");

  // ---- Path A rollback: exact prior body -----------------------------------
  psql(down);
  const restoredDef = historyDef();
  const restoredPages = walk();
  test(restoredDef === logosDef, "incremental down restores the prior function definition byte-for-byte");
  test(JSON.stringify(restoredPages) === JSON.stringify(logosPages), "incremental down restores the prior pages");
  const downAgain = psqlRaw(down);
  test(downAgain.status !== 0 && /not installed/.test(downAgain.err), "incremental down refuses when not installed");

  // ---- Path B: PROPOSAL-up.sql only, no LOGOS projection -------------------
  psql(baseDef);
  psql("alter table public.fixtures drop column home_logo, drop column away_logo, drop column llogo;");
  test(historyDef() === baseDef, "base function restored for the no-LOGOS path");
  psql(up);
  const opt2Def = historyDef();
  const opt2Pages = walk();
  test(opt2Def.includes("join lateral(select fxid,lid,lname,lcountry,date,time,status,elapsed,home,away,gh,ga,ft_h,ft_a,ht_h,ht_a,updated_at,provider from public.fixtures where fxid=p.fxid offset 0) f on true"),
    "no-LOGOS optimized history() omits the logo columns");
  test(!opt2Def.includes("home_logo"), "no-LOGOS optimized history() has no logo reference");
  test(JSON.stringify(opt2Pages) === JSON.stringify(basePages), "no-LOGOS optimized pages are byte-identical to the base pages");
  psql(down);
  test(historyDef() === baseDef, "no-LOGOS incremental down restores the base definition byte-for-byte");
  test(JSON.stringify(walk()) === JSON.stringify(basePages), "no-LOGOS incremental down restores the base pages");

  // Grants: anon and authenticated may execute; PUBLIC may not.
  test(one("select has_function_privilege('anon','public.matchmind_history_v1(date,bigint)','EXECUTE');") === "t", "anon may execute matchmind_history_v1");
  test(one("select has_function_privilege('authenticated','public.matchmind_history_v1(date,bigint)','EXECUTE');") === "t", "authenticated may execute matchmind_history_v1");
  test(one("select has_function_privilege('public','public.matchmind_history_v1(date,bigint)','EXECUTE');") === "f", "PUBLIC may not execute matchmind_history_v1");
  test(one("select has_function_privilege('anon','mm_fixture_delivery.history(date,bigint)','EXECUTE');") === "t", "anon may execute the private history function, as granted");
  test(one("select has_function_privilege('anon','mm_fixture_delivery.publisher_scope()','EXECUTE');") === "f", "anon may not execute publisher_scope");
  test(one("select has_function_privilege('anon','mm_fixture_delivery.materialize()','EXECUTE');") === "f", "anon may not execute materialize");
}

let exitCode = 0;
try { await main(); } catch (e) { test(false, "harness completed without a fatal error", e.message); exitCode = 1; }
finally { if (started) { try { docker(["rm", "-f", CONTAINER], { timeout: 30000 }); } catch {} } }
const pass = tests.filter((t) => t.ok).length;
const fail = tests.length - pass;
process.stdout.write(`1..${tests.length}\n# pass ${pass} fail ${fail}\n`);
if (fail > 0) exitCode = 1;
process.exit(exitCode);
