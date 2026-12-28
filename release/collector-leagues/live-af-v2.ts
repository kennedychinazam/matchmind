// live-af v2 (build 397: eight more leagues; otherwise v1, after Release 1.0, 13 Dec 2026): fast live-minute pass for MatchMind.
// One API-Football call per run: /fixtures?live=all.
// For matches in the leagues refresh-af tracks, it updates only status, elapsed, goals and
// half-time score of rows ALREADY in public.fixtures. It never inserts a row, never marks a
// match finished, and touches no other column. refresh-af (every 10 min) stays the source
// of everything else, including the final result.
// Rollback: select cron.unschedule('live-af-2min'); the function then sits idle.
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const FN = "live-af-2";
const API = "https://v3.football.api-sports.io";
// Same 79 league ids as refresh-af af-48 (AF_LEAGUES + EXTRA_LEAGUES).
const TRACKED = new Set([39,140,135,78,61,88,94,40,71,2,3,848,13,141,136,79,62,89,95,307,292,305,169,253,188,233,288,200,186,98,45,143,137,81,66,90,96,41,42,43,50,51,58,59,60,931,80,170,887,138,942,943,435,436,865,531,12,20,533,1,4,6,19,32,29,960,36,5,10,15,37,202,301,308,180,542,197,144,179]);
// In-play codes only, mapped the way refresh-af af-47 maps them. FT/AET/PEN are left to refresh-af.
const LIVE_MAP: Record<string, string> = { "1H":"1H", HT:"HT", "2H":"2H", ET:"ET", BT:"BT", P:"P", SUSP:"SUSPENDED", INT:"INT", LIVE:"LIVE" };
const DONE = new Set(["FINISHED","CANCELLED","AWARDED","POSTPONED"]);

const json = (o: unknown, s = 200) => new Response(JSON.stringify(o), { status: s, headers: { "content-type": "application/json" } });

export function checkSecret(header: string | null, secret: string): number {
  if (!secret) return 503;
  const u = new TextEncoder().encode(header ?? ""), w = new TextEncoder().encode(secret);
  let diff = u.length ^ w.length;
  for (let i = 0; i < w.length; i++) diff |= (u[i] ?? 0) ^ w[i];
  return diff === 0 ? 0 : 401;
}

const intOrNull = (v: unknown) => (v == null || v === "" || !Number.isFinite(Number(v)) ? null : Math.trunc(Number(v)));

export function liveRows(body: any, nowIso: string) {
  const rows: any[] = [];
  let skippedLeague = 0, skippedStatus = 0;
  for (const f of body?.response ?? []) {
    const lid = Number(f?.league?.id), fxid = Number(f?.fixture?.id);
    if (!fxid) continue;
    if (!TRACKED.has(lid)) { skippedLeague++; continue; }
    const status = LIVE_MAP[String(f?.fixture?.status?.short ?? "")];
    if (!status) { skippedStatus++; continue; }
    rows.push({ fxid, status, elapsed: intOrNull(f?.fixture?.status?.elapsed),
      gh: intOrNull(f?.goals?.home), ga: intOrNull(f?.goals?.away),
      ht_h: intOrNull(f?.score?.halftime?.home), ht_a: intOrNull(f?.score?.halftime?.away),
      updated_at: nowIso });
  }
  return { rows, skippedLeague, skippedStatus };
}

export async function handle(req: Request, env: (k: string) => string | undefined, sbFactory: (u: string, k: string) => any, fetchFn: typeof fetch) {
  if (req.method !== "POST") return json({ ok: false, fn: FN, step: "method" }, 405);
  const code = checkSecret(req.headers.get("x-mm-secret"), env("MM_CRON_SECRET") ?? "");
  if (code) return json({ ok: false }, code);
  const t0 = Date.now();
  const key = env("AF_KEY"), url = env("SUPABASE_URL"), srk = env("SUPABASE_SERVICE_ROLE_KEY");
  const missing = [key ? null : "AF_KEY", url ? null : "SUPABASE_URL", srk ? null : "SUPABASE_SERVICE_ROLE_KEY"].filter(Boolean);
  if (missing.length) return json({ ok: false, fn: FN, step: "env", missing }, 500);

  const r = await fetchFn(API + "/fixtures?live=all", { headers: { "x-apisports-key": key! } });
  const remHdr = r.headers.get("x-ratelimit-requests-remaining");
  const quotaRemaining = remHdr == null || remHdr === "" ? null : Number(remHdr);
  if (!r.ok) return json({ ok: false, fn: FN, step: "api", http: r.status, quotaRemaining, ms: Date.now() - t0 });
  const body = await r.json();
  if (body?.errors && !Array.isArray(body.errors) && Object.keys(body.errors).length)
    return json({ ok: false, fn: FN, step: "api", apiErrors: body.errors, quotaRemaining, ms: Date.now() - t0 });

  const { rows, skippedLeague, skippedStatus } = liveRows(body, new Date().toISOString());
  let updated = 0, notInTable = 0, alreadyDone = 0;
  const errors: string[] = [];
  if (rows.length) {
    const sb = sbFactory(url!, srk!);
    const { data, error } = await sb.from("fixtures").select("fxid,status").in("fxid", rows.map((x) => x.fxid));
    if (error) return json({ ok: false, fn: FN, step: "select", error: error.message, ms: Date.now() - t0 });
    const known = new Map<number, string>((data ?? []).map((d: any) => [Number(d.fxid), String(d.status ?? "")] as [number, string]));
    const todo = rows.filter((x) => {
      if (!known.has(x.fxid)) { notInTable++; return false; }
      if (DONE.has(known.get(x.fxid)!)) { alreadyDone++; return false; }
      return true;
    });
    for (let i = 0; i < todo.length; i += 10) {
      const res = await Promise.all(todo.slice(i, i + 10).map(({ fxid, ...cols }) =>
        sb.from("fixtures").update(cols).eq("fxid", fxid).not("status", "in", "(FINISHED,CANCELLED,AWARDED,POSTPONED)")));
      for (const x of res) { if (x?.error) errors.push(x.error.message); else updated++; }
    }
  }
  return json({ ok: errors.length === 0, fn: FN, liveFromApi: Number(body?.results ?? 0), tracked: rows.length,
    updated, notInTable, alreadyDone, skippedLeague, skippedStatus, errors: errors.slice(0, 5), quotaRemaining, ms: Date.now() - t0 });
}

if (typeof Deno !== "undefined") {
  Deno.serve((req) => handle(req, (k) => Deno.env.get(k), createClient, fetch).catch((e) =>
    json({ ok: false, fn: FN, step: "crash", error: String(e?.message ?? e) }, 500)));
}
