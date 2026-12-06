#!/usr/bin/env node
/*
 * p0-integration — probe which configuration reproduces the production history plan.
 * Isolated postgres:16.6, --network none, --rm, no volume, no hosted database.
 * Production-faithful: fixtures.date DATE, 130,000 fixtures, edition window 2026-11-30..12-13.
 */
import { spawnSync } from "node:child_process";
import crypto from "node:crypto";
import net from "node:net";

const CONTAINER = `mm-probe-${crypto.randomBytes(4).toString("hex")}`;
let started = false;
const DEADLINE = Date.now() + 900_000;
const left = () => DEADLINE - Date.now();

function docker(args, opts = {}) {
  const r = spawnSync("docker", args, { encoding: "utf8", input: opts.input,
    timeout: Math.max(1000, Math.min(opts.timeout ?? 60000, left())), maxBuffer: 128 << 20, windowsHide: true });
  if (r.error) throw new Error(`docker ${args[0]}: ${r.error.message}`);
  if (r.status !== 0) throw new Error(`docker ${args[0]} exit=${r.status}: ${(r.stderr || r.stdout || "").trim().slice(0, 2000)}`);
  return r.stdout;
}
const PSQL = ["exec", "-i", CONTAINER, "psql", "-U", "postgres", "-d", "bench", "-X", "-q", "-v", "ON_ERROR_STOP=1", "-A", "-t", "-F", "\t"];
function psql(sql, opts = {}) {
  const r = spawnSync("docker", PSQL, { encoding: "utf8", input: sql,
    timeout: Math.max(1000, Math.min(opts.timeout ?? 180000, left())), maxBuffer: 128 << 20, windowsHide: true });
  if (r.status !== 0) throw new Error(`psql exit=${r.status}: ${(r.stderr || "").trim().slice(0, 1200)}`);
  return (r.stdout || "").replace(/\r/g, "").replace(/\n+$/, "");
}
function one(sql) { return psql(sql).trim(); }
function waitReady() {
  const t0 = Date.now();
  while (Date.now() - t0 < 90000) {
    const r = spawnSync("docker", ["exec", CONTAINER, "psql", "-U", "postgres", "-d", "bench", "-X", "-q", "-A", "-t", "-c", "select 1"],
      { encoding: "utf8", timeout: 10000, windowsHide: true });
    if (r.status === 0 && (r.stdout || "").trim() === "1") return;
    const until = Date.now() + 400; while (Date.now() < until) {}
  }
  throw new Error("not ready");
}
function freePort() {
  return new Promise((res, rej) => { const s = net.createServer(); s.unref(); s.on("error", rej);
    s.listen(0, "127.0.0.1", () => { const p = s.address().port; s.close(() => res(p)); }); });
}
function nodes(plan) {
  return plan.split("\n").filter((l) => /Scan|Sort|Aggregate|Limit|Nested Loop|Hash Join/.test(l))
    .map((l) => l.trim().replace(/\s*\(.*$/, "")).join(" | ");
}
function examined(plan) {
  const lines = plan.split("\n"); let total = 0;
  for (let i = 0; i < lines.length; i++) {
    if (!/Scan/.test(lines[i]) || /Subquery Scan|CTE Scan/.test(lines[i])) continue;
    const a = lines[i].match(/actual time=[\d.]+\.\.[\d.]+ rows=(\d+) loops=(\d+)/);
    if (!a) continue;
    let removed = 0;
    for (let j = i + 1; j < Math.min(i + 8, lines.length); j++) {
      const m = lines[j].match(/Rows Removed by Filter:\s*(\d+)/);
      if (m) { removed = +m[1]; break; }
      if (/Scan|Sort|Aggregate|Limit|Nested Loop|Hash Join/.test(lines[j])) break;
    }
    total += (+a[1]) * (+a[2]) + removed;
  }
  return total;
}
function buffers(plan) {
  let t = 0;
  for (const l of plan.split("\n")) { const m = l.match(/Buffers: shared hit=(\d+)(?: read=(\d+))?/); if (m) t += +m[1] + +(m[2] || 0); }
  return t;
}
function ms(plan) { const m = plan.match(/Execution Time:\s*([\d.]+)\s*ms/); return m ? +m[1] : NaN; }

const PROJECTION = String.raw`select f.fxid,f.date::date as date,jsonb_build_object(
  'fxid',f.fxid,'lid',f.lid,'lname',left(bench.league_label(null,f.lname,f.lid),160),'lcountry',coalesce(f.lcountry,''),'date',f.date,'time',f.time,'status',f.status,'elapsed',f.elapsed,'home',f.home,'away',f.away,
  'gh',f.gh,'ga',f.ga,'ft_h',f.ft_h,'ft_a',f.ft_a,'ht_h',f.ht_h,'ht_a',f.ht_a,'updated_at',f.updated_at,'provider',f.provider,
  'prediction',case when p.fxid is null then 'null'::jsonb else jsonb_build_object('lid',p.lid,'lname',left(bench.league_label(p.lname,f.lname,coalesce(p.lid,f.lid)),160),'home',p.home,'away',p.away,'pick',p.pick,'pick_prob',p.pick_prob,'market',p.market,'p_home',p.p_home,'p_draw',p.p_draw,'p_away',p.p_away,'xg_home',p.xg_home,'xg_away',p.xg_away,'kickoff',p.kickoff,'ktime',p.ktime,'made_at',p.made_at,'withheld_at',p.withheld_at,'final_pick',p.final_pick,'build',p.build) end) as card`;
const TAIL = String.raw`select coalesce(jsonb_agg(card order by date desc,fxid desc) filter(where rn<=250),'[]'::jsonb),count(*) filter(where rn<=250),
       max(date) filter(where rn=250),max(fxid) filter(where rn=250),count(*)>250
  from(select *,row_number() over(order by date desc,fxid desc) rn from rows) r`;
const WHERE = `where not(f.date::date between date '2026-11-30' and date '2026-12-13')`;
const ORDER = `order by f.date::date desc,f.fxid desc limit 251`;

function original(cursor = "true") {
  return `with rows as(${PROJECTION} from public.predictions p join public.fixtures f on f.fxid=p.fxid ${WHERE} and(${cursor}) ${ORDER}) ${TAIL}`;
}
function optimized(cursor = "true") {
  return `with rows as(${PROJECTION} from public.predictions p join lateral(select fxid,lid,lname,lcountry,date,time,status,elapsed,home,away,gh,ga,ft_h,ft_a,ht_h,ht_a,updated_at,provider,home_logo,away_logo,llogo from public.fixtures where fxid=p.fxid offset 0) f on true ${WHERE} and(${cursor}) ${ORDER}) ${TAIL}`;
}

function reset({ count, clustered = false, analyze = true, index = "date" }) {
  psql(`drop index if exists public.fixtures_date_idx;`);
  psql(index === "date"
    ? `create index fixtures_date_idx on public.fixtures(date);`
    : `create index fixtures_date_idx on public.fixtures(date,fxid);`);
  psql(`truncate public.predictions;`);
  if (clustered) {
    // Predictions only on the oldest 5% of fixtures: a backward scan from the newest date
    // must cross the whole history before it meets the first match.
    psql(`insert into public.predictions
      select fxid,lid,lname,home,away,'1',0.6,'Home',0.6,0.2,0.2,1.5,0.7,date::text,time,'2026-07-31T12:00:00.000Z',null,'1',355
      from public.fixtures where date < date '2022-03-01' order by fxid limit ${count};`);
  } else {
    psql(`insert into public.predictions
      select fxid,lid,lname,home,away,'1',0.6,'Home',0.6,0.2,0.2,1.5,0.7,date::text,time,'2026-07-31T12:00:00.000Z',null,'1',355
      from public.fixtures where date not between date '2026-11-30' and date '2026-12-13' order by fxid limit ${count};`);
  }
  psql(`insert into public.predictions
    select fxid,lid,lname,home,away,'1',0.6,'Home',0.6,0.2,0.2,1.5,0.7,date::text,time,'2026-07-31T12:00:00.000Z',null,'1',355
    from public.fixtures where date between date '2026-11-30' and date '2026-12-13' order by fxid limit 10;`);
  if (analyze) psql(`analyze public.predictions;`);
  else psql(`delete from pg_statistic where starelid='public.predictions'::regclass;`);
}

function run(label, cfg, cursor = "true") {
  reset(cfg);
  const preds = one("select count(*) from public.predictions;");
  const o = psql(`EXPLAIN (ANALYZE, BUFFERS) ${original(cursor)}`, { timeout: 300000 });
  const p = psql(`EXPLAIN (ANALYZE, BUFFERS) ${optimized(cursor)}`, { timeout: 300000 });
  console.log(`\n=== ${label} predictions=${preds} ===`);
  console.log(`original : examined=${examined(o)} buffers=${buffers(o)} ms=${ms(o)}`);
  console.log(`           nodes=${nodes(o)}`);
  console.log(`optimized: examined=${examined(p)} buffers=${buffers(p)} ms=${ms(p)}`);
  console.log(`           nodes=${nodes(p)}`);
}

async function main() {
  const port = await freePort();
  const pw = crypto.randomBytes(18).toString("hex");
  docker(["run", "-d", "--rm", "--name", CONTAINER, "--network", "none", "-e", `POSTGRES_PASSWORD=${pw}`, "-e", "POSTGRES_DB=bench", "postgres:16.6"], { timeout: 180000 });
  started = true;
  waitReady();
  psql("set timezone='UTC';");
  psql(String.raw`
create schema bench;
create table public.fixtures(fxid bigint primary key,lid bigint not null,lname text not null,lcountry text not null,date date not null,time text,status text not null,elapsed int,home text not null,away text not null,gh int,ga int,ft_h int,ft_a int,ht_h int,ht_a int,updated_at text,provider text,provider_blob jsonb,home_logo text,away_logo text,llogo text);
create table public.predictions(fxid bigint primary key,lid bigint,lname text,home text,away text,pick text,pick_prob numeric,market text,p_home numeric,p_draw numeric,p_away numeric,xg_home numeric,xg_away numeric,kickoff text,ktime text,made_at text,withheld_at text,final_pick text,build int);
create index fixtures_lid_updated_idx on public.fixtures(lid,updated_at desc nulls last);
create function bench.league_label(p_lname text,f_lname text,lid bigint) returns text language sql stable as $$
 select coalesce(nullif(btrim(p_lname),''),nullif(btrim(f_lname),''),
  (select f2.lname from public.fixtures f2 where f2.lid=league_label.lid and nullif(btrim(f2.lname),'') is not null order by f2.date::date desc nulls last,f2.fxid desc limit 1),'Competition') $$;
insert into public.fixtures
select 1000000+g,1+(g%60),'League '||(1+(g%60)),'Country '||(1+(g%60)),date '2022-01-01'+(g%1815),'12:00','FT',null,'Home '||g,'Away '||g,g%4,g%3,g%4,g%3,0,0,
  to_char(timestamp '2022-01-01'+((g*7919)%130000)*interval '1 minute','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),'synthetic',jsonb_build_object('marker','RAW-'||g)
from generate_series(1,130000) g;
analyze public.fixtures;`, { timeout: 600000 });

  run("238, analyzed, (date)", { count: 238 });
  run("238, no stats, (date)", { count: 238, analyze: false });
  run("238, analyzed, (date,fxid)", { count: 238, index: "date_fxid" });
  run("238, clustered oldest, (date)", { count: 238, clustered: true });
  run("238, analyzed, (date), cursor", { count: 238 }, `(f.date::date,f.fxid)<('2024-06-01'::date,1000000)`);
  run("3740, analyzed, (date)", { count: 3740 });
  run("3740, analyzed, (date), cursor", { count: 3740 }, `(f.date::date,f.fxid)<('2024-06-01'::date,1000000)`);
  run("3740, clustered oldest, (date)", { count: 3740, clustered: true });
}

try { await main(); } catch (e) { console.error("FATAL", e.message); process.exitCode = 1; }
finally { if (started) { try { docker(["rm", "-f", CONTAINER], { timeout: 30000 }); } catch {} } }
