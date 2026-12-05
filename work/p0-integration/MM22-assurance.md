# MM-22 research assurance: a reproducibility contract for evaluation only

Scope: research evaluation. This is not a claim about production correctness, and it changes no model, no gate and no source. It records what the committed artifacts already define, what can be hashed locally, and what remains unproven. `docs/ISSUE-REGISTER.md:96` names the open MM-22 requirements: reproducible backtest export/hash/cutoff, untouched prospective evaluation, same-day kickoff chronology and stable fixture matching, ROI denominator and accuracy/profit distinction. Only the first is partly addressed here.

## Local artifacts that define the cutoff

| Artifact | What it fixes |
|---|---|
| `release/xr/XR-BACKTEST.md:3` | Walk-forward windows: clubs from `2024-07-01`; national teams from `2022-01-01`. The harness "loads the live `index.html` in Chromium and runs `xr-page.js` over every finished match in `public.fixtures`", each match priced from the state before it. |
| `release/xr/xr-out.json` | Build 364 output: `fitClub` (`a=0.23`, `b=0.90`, `n=2187`), `fitNT` (`a=0.14`, `b=0.92`, `n=3327`), and `seg` with per-competition `n`, `coverage`, `logloss`, strong/lean counts. This is the closest thing to an evaluation manifest that exists locally. |
| `release/goal-level/gates.json` | 55 competition entries with `n`, `bar`, `ready` and `edgeFloor`. |
| `release/btts-tabs/gates.json` | 68 competition entries with `ready`, `bar`, `edgeFloor`, `met` and `reason`. |
| `index.html:20347` | `COMP_IDS` — the 71-competition population. `index.html:6542` fixes `XR_STRONG_OK`. |

The cutoff is therefore: **window start date, plus the evaluation run date as upper bound, plus these committed gate/output files at build 364 / build 368**. No single manifest file states the run date. `release/xr/xr-out.json` carries `"build": 364` but no timestamp; the audit records the gate files as committed `2026-11-22`. That date is from the audit, not from a git object available in this worktree.

## What is hashed

A canonical, sorted manifest of the evaluated populations:

- `goal|<id>|n=<n or size>|ready=<true|false>` for each id in `release/goal-level/gates.json`.
- `btts|<id>|ready=<true|false>|bar=<bar>` for each id in `release/btts-tabs/gates.json`.
- `xr|<lid>|n=<n>|strong=<strong.n>` for each per-competition XR segment (`xr|L:<id>`) in `release/xr/xr-out.json`.

The lines are sorted lexicographically, joined with `\n`, given one trailing newline, and hashed as UTF-8 with SHA-256. Sorting makes key order in the JSON irrelevant. Including `n` makes an added or removed evaluation row change the digest even when readiness did not.

**Fixture-level ids are not hashed.** No fixture-level sample exists in this worktree: `release/xr/xr-out.json` holds aggregates, and the gate files hold counts. The task's example of a "sorted list of evaluated fixture ids" cannot be produced from local artifacts. That is a missing input, not a zero.

## How the hash is produced and re-checked

Producing command (run from the repository root):

```bash
node -e 'const fs=require("fs"),crypto=require("crypto");const g=JSON.parse(fs.readFileSync("release/goal-level/gates.json","utf8"));const b=JSON.parse(fs.readFileSync("release/btts-tabs/gates.json","utf8"));const x=JSON.parse(fs.readFileSync("release/xr/xr-out.json","utf8"));const lines=[];for(const id of Object.keys(g).sort((p,q)=>p-q))lines.push("goal|"+id+"|n="+(g[id].n??g[id].size??"")+"|ready="+(g[id].ready===true));for(const id of Object.keys(b).sort((p,q)=>p-q))lines.push("btts|"+id+"|ready="+(b[id].ready===true)+"|bar="+(b[id].bar??""));for(const k of Object.keys(x.seg).filter(k=>/^xr\|L:\d+$/.test(k)).sort())lines.push("xr|"+k.split(":")[1]+"|n="+x.seg[k].n+"|strong="+x.seg[k].strong.n);lines.sort();const text=lines.join("\n")+"\n";console.log("lines="+lines.length);console.log(crypto.createHash("sha256").update(text,"utf8").digest("hex"));'
```

Real local output, at this worktree and HEAD `2b42b1a`:

```
lines=142
8751f40c9cd8c4f5e8ef3acea5e0d59823aeb9be4b37516a0d1fe20f75b75c5a
```

142 lines = 55 goal-gate ids + 68 BTTS-gate ids + 19 per-competition XR segments. The digest is `8751f40c9cd8c4f5e8ef3acea5e0d59823aeb9be4b37516a0d1fe20f75b75c5a`.

Re-check: run the same command on the same checkout. A matching digest means the sorted manifest bytes are unchanged. A different digest means at least one of: an id was added or removed, an `n`/`size`/`bar`/`ready` changed, or the XR segment set changed. It does **not** mean the model changed, and it does **not** by itself mean the evaluation changed — the digest is a tripwire, not an explanation.

Record the digest beside the run, and refuse to compare a run whose digest does not match the one recorded for its stated cutoff. Do not "repair" a mismatch by regenerating the manifest; a changed manifest is evidence of a changed population.

## How prospective evaluation is kept untouched

- **Fixed window, fixed upper bound.** A fixture is in the evaluation only when its date is at or after the window start and at or before the run date. `release/xr/XR-BACKTEST.md:3` states the harness prices each finished match "from the state before it".
- **Walk-forward, not refit-after-the-fact.** The live engine's `predict(home, away, upTo)` takes an explicit cutoff index (`index.html:2341`), and the half-time engine slices to the cutoff **before** dropping matches with no half-time score, precisely so `upTo` cannot index a differently-sized array (`index.html:4528-4531`).
- **Append-only predictions.** `backfill-plan-v2.md` keeps the v1 rule that a backfilled fixture never receives a retroactive prediction and an existing prediction is never overwritten. A prospective evaluation is therefore not contaminated by a later backfill.
- **Separate population.** The prospective stream is every settled fixture dated after the recorded run date. It is not in `release/xr/xr-out.json` and not in either gate file. The digest above covers only the evaluated population, so a prospective row cannot enter without changing the digest.

## What is proven, and what is not

Proven locally:

- The 71-competition population and the 55/68/19 evaluated entries exist and are byte-reproducible into the digest above.
- The window constants and the settled-status definition are in the repo at the cited lines.
- The digest re-checks deterministically on this checkout.

Not proven:

- **No leakage claim.** Nothing here proves the original tuning did not see evaluation data. The digest proves consistency of a manifest, not chronology of the fit.
- **Same-day kickoff chronology.** No local artifact records kickoff time ordering within a day. `release/xr/XR-BACKTEST.md` says matches are built "in date order", which is date-level, not same-day-time-level.
- **Stable fixture matching.** No local artifact carries fixture ids, so identity stability across runs is unverified.
- **ROI denominator and accuracy/profit distinction.** MM-22's other requirements are not addressed by this hash and remain open.
- **Prospective untouchedness is a process contract, not a cryptographic proof.** The digest cannot detect a prospective row that was never in the manifest. Only a separate, append-only prospective log could. None exists in this worktree.
- **Production.** No production query, export or database was touched.

## Minimum next step for a real contract

A fixture-level manifest would need one new, read-only export: `(competition id, provider fixture id, date, kickoff time, status)` for every settled fixture inside each window. Its sorted `comp|fxid|date|time` lines could then be hashed exactly as above. Until that export exists, the digest in this document is a competition-population hash and must be labelled as such.
