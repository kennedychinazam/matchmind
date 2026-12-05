# Competition readiness: policy caps separated from data deficits

Source audit: `work/p0d-backlog/competition-audit.md` (not modified; this file references it). Inputs are the committed files `release/goal-level/gates.json` (55 of 71 ids), `release/btts-tabs/gates.json` (68 of 71 ids) and the walk-forward rows in `release/xr/XR-BACKTEST.md`. Tier assignment is the audit's; it is not re-judged here. All 71 rows and every audit number in the `goal n`, `walk n` and `BTTS gate` columns are preserved.

Line-number note: at this worktree's HEAD `2b42b1a`, `COMP_IDS` is at `index.html:20347` (the same line the audit cites), `NO_PREDICT_COMPS` is at `index.html:20375`, and `XR_STRONG_OK` is at `index.html:6542`. Content is the same 71 ids in the same order.

## The two added columns

`policy_cap` — a deliberate product or model decision, never missing data. The seven Lean-capped competitions are XR competitions outside `XR_STRONG_OK`. `index.html:5253` returns `1.01` for a non-Strong XR competition, so its Strong rung cannot publish. No amount of history changes that. A policy cap is never a backfill target.

`data_deficit` — what the committed evidence shows is missing, with counts: goal-gate sample or gate size, walk-forward `n` against the 120 floor, and the BTTS gate reason. A deficit is a fact about collected evidence, not about policy. Where a Lean-capped competition also has a real evidence gap (12, 20, 32, 5, 10 lack a goal-gate row), the gap is shown and the cap is still policy only.

Per-competition xG and half-time availability are **not** in this matrix. The repo holds no per-competition xG/HT absence counts. The bounded measurement in `coverage-measurement.md` is how they would be obtained. No xG or HT count below is inferred from either correction rule.

The audit's `goal n` column reads `-` for 137 and 81. The committed `release/goal-level/gates.json` does carry those ids with `size` 233 and 315 and `ready=false`, `reason="few"`; the deficit column states that measured fact without changing the audit's `goal n`.

## Totals and printed sum check

| Tier | Count |
|---|---|
| ready | 48 |
| limited | 7 |
| insufficient | 8 |
| coverage | 8 |
| **total** | **71** |

Printed sum check: `48 + 7 + 8 + 8 = 71`. Rows in the inventory below: 71.

Policy/data split:

| Class | Count | Ids |
|---|---|---|
| policy cap (Lean XR) | 7 | 2, 848, 12, 20, 32, 5, 10 |
| backfill-target data deficit (tier insufficient) | 8 | 137, 81, 531, 15, 533, 4, 19, 37 |
| policy cap that is also a backfill target | 5 | 12, 20, 32, 5, 10 — capped, and each lacks a goal-level sample |
| `NO_PREDICT_COMPS` policy exclusion | 8 | 42, 43, 50, 51, 58, 59, 60, 931 |
| rows with any evidenced gap | 18 | see `data_deficit` column |
| ready with no gap evidenced | 43 | remainder of the 48 ready rows |

The 18 rows with an evidenced gap are not 18 backfill targets. Five of them are Lean-capped (12, 20, 32, 5, 10): their gap is real evidence, so they are queued. **Correction, 2026-12-05:** a Lean cap no longer removes a row from the queue. Backfill cannot lift their Strong tier — the cap is policy — but it can close the evidence gap, so the backfill-target count is the thirteen evidenced deficits: eight tier-insufficient rows plus these five capped ones.

## Per-competition inventory (71 rows)

`goal n` = walk-forward sample in `release/goal-level/gates.json`; `walk n` = XR walk-forward row in `release/xr/XR-BACKTEST.md`; `-` = no row in that file. `policy_cap` and `data_deficit` are the added columns.

| # | id | competition | kind | goal n | walk n | BTTS gate | tier | policy_cap | data_deficit |
|---|---|---|---|---|---|---|---|---|---|
| 1 | 39 | Premier League | league | 951 | - | ready | **ready** | no | none evidenced (goal n=951; BTTS ready) |
| 2 | 140 | La Liga | league | 1001 | - | ready | **ready** | no | none evidenced (goal n=1001; BTTS ready) |
| 3 | 135 | Serie A | league | 1038 | - | ready | **ready** | no | none evidenced (goal n=1038; BTTS ready) |
| 4 | 78 | Bundesliga | league | 686 | - | ready | **ready** | no | none evidenced (goal n=686; BTTS ready) |
| 5 | 61 | Ligue 1 | league | 661 | - | ready | **ready** | no | none evidenced (goal n=661; BTTS ready) |
| 6 | 88 | Eredivisie | league | 744 | - | ready | **ready** | no | none evidenced (goal n=744; BTTS ready) |
| 7 | 94 | Primeira Liga | league | 937 | - | ready | **ready** | no | none evidenced (goal n=937; BTTS ready) |
| 8 | 40 | Championship | league | 1138 | - | ready | **ready** | no | none evidenced (goal n=1138; BTTS ready) |
| 9 | 71 | Brasileirao Serie A | league | 727 | - | ready | **ready** | no | none evidenced (goal n=727; BTTS ready) |
| 10 | 2 | UEFA Champions League | cup/XR | 429 | 722 | ready | **limited** | yes — Lean XR cap (not in `XR_STRONG_OK`) | none evidenced (goal n=429; BTTS ready); cap is policy only |
| 11 | 3 | UEFA Europa League | cup/XR | 285 | 692 | ready | **ready** | no | none evidenced (goal n=285; BTTS ready) |
| 12 | 848 | UEFA Conference League | cup/XR | 478 | 1130 | ready | **limited** | yes — Lean XR cap (not in `XR_STRONG_OK`) | none evidenced (goal n=478; BTTS ready); cap is policy only |
| 13 | 13 | CONMEBOL Libertadores | cup/XR | 300 | - | ready | **ready** | no | none evidenced (goal n=300; BTTS ready) |
| 14 | 141 | Segunda Division | league | 914 | - | ready | **ready** | no | none evidenced (goal n=914; BTTS ready) |
| 15 | 136 | Serie B | league | 884 | - | ready | **ready** | no | none evidenced (goal n=884; BTTS ready) |
| 16 | 79 | 2. Bundesliga | league | 222 | - | ready | **ready** | no | none evidenced (goal n=222; BTTS ready) |
| 17 | 62 | Ligue 2 | league | 673 | - | ready | **ready** | no | none evidenced (goal n=673; BTTS ready) |
| 18 | 89 | Eerste Divisie | league | 490 | - | ready | **ready** | no | none evidenced (goal n=490; BTTS ready) |
| 19 | 95 | Segunda Liga | league | 551 | - | ready | **ready** | no | none evidenced (goal n=551; BTTS ready) |
| 20 | 307 | Saudi Pro League | league | 768 | - | ready | **ready** | no | none evidenced (goal n=768; BTTS ready) |
| 21 | 292 | K League 1 | league | 337 | - | ready | **ready** | no | none evidenced (goal n=337; BTTS ready) |
| 22 | 305 | Qatar Stars League | league | 183 | - | ready | **ready** | no | none evidenced (goal n=183; BTTS ready) |
| 23 | 169 | Chinese Super League | league | 682 | - | ready | **ready** | no | none evidenced (goal n=682; BTTS ready) |
| 24 | 253 | Major League Soccer | league | 342 | - | ready | **ready** | no | none evidenced (goal n=342; BTTS ready) |
| 25 | 188 | A-League | league | 198 | - | ready | **ready** | no | none evidenced (goal n=198; BTTS ready) |
| 26 | 233 | Egyptian Premier League | league | 844 | - | ready | **ready** | no | none evidenced (goal n=844; BTTS ready) |
| 27 | 288 | South African PSL | league | 589 | - | ready | **ready** | no | none evidenced (goal n=589; BTTS ready) |
| 28 | 200 | Botola Pro | league | 585 | - | ready | **ready** | no | none evidenced (goal n=585; BTTS ready) |
| 29 | 186 | Algerian Ligue 1 | league | 682 | - | ready | **ready** | no | none evidenced (goal n=682; BTTS ready) |
| 30 | 98 | J1 League | league | 731 | - | ready | **ready** | no | none evidenced (goal n=731; BTTS ready) |
| 31 | 45 | FA Cup | cup/XR | 123 | - | ready | **ready** | no | none evidenced (goal n=123; BTTS ready) |
| 32 | 143 | Copa del Rey | cup/XR | 258 | - | ready | **ready** | no | none evidenced (goal n=258; BTTS ready) |
| 33 | 137 | Coppa Italia | cup/XR | - | - | few | **insufficient** | no | goal gate not ready (`few`, size=233); BTTS gate `few` |
| 34 | 81 | DFB Pokal | cup/XR | - | - | few | **insufficient** | no | goal gate not ready (`few`, size=315); BTTS gate `few` |
| 35 | 66 | Coupe de France | cup/XR | 319 | - | ready | **ready** | no | none evidenced (goal n=319; BTTS ready) |
| 36 | 90 | KNVB Beker | cup/XR | 259 | - | ready | **ready** | no | none evidenced (goal n=259; BTTS ready) |
| 37 | 96 | Taca de Portugal | cup/XR | 226 | - | ready | **ready** | no | none evidenced (goal n=226; BTTS ready) |
| 38 | 41 | EFL League One | league | 1038 | - | ready | **ready** | no | none evidenced (goal n=1038; BTTS ready) |
| 39 | 42 | EFL League Two | league | 636 | - | ready | **coverage** | no — `NO_PREDICT_COMPS` policy (never priced) | none evidenced (goal n=636; BTTS ready) |
| 40 | 43 | National League | league | 1126 | - | ready | **coverage** | no — `NO_PREDICT_COMPS` policy (never priced) | none evidenced (goal n=1126; BTTS ready) |
| 41 | 50 | National League North | league | 829 | - | ready | **coverage** | no — `NO_PREDICT_COMPS` policy (never priced) | none evidenced (goal n=829; BTTS ready) |
| 42 | 51 | National League South | league | 285 | - | ready | **coverage** | no — `NO_PREDICT_COMPS` policy (never priced) | none evidenced (goal n=285; BTTS ready) |
| 43 | 58 | Isthmian Premier | league | 500 | - | ready | **coverage** | no — `NO_PREDICT_COMPS` policy (never priced) | none evidenced (goal n=500; BTTS ready) |
| 44 | 59 | Northern Premier | league | 889 | - | ready | **coverage** | no — `NO_PREDICT_COMPS` policy (never priced) | none evidenced (goal n=889; BTTS ready) |
| 45 | 60 | Southern Premier South | league | 510 | - | ready | **coverage** | no — `NO_PREDICT_COMPS` policy (never priced) | none evidenced (goal n=510; BTTS ready) |
| 46 | 931 | Southern Premier Central | league | 447 | - | ready | **coverage** | no — `NO_PREDICT_COMPS` policy (never priced) | none evidenced (goal n=447; BTTS ready) |
| 47 | 80 | 3. Liga | league | 350 | - | ready | **ready** | no | none evidenced (goal n=350; BTTS ready) |
| 48 | 170 | Chinese League One | league | 605 | - | ready | **ready** | no | none evidenced (goal n=605; BTTS ready) |
| 49 | 887 | Egyptian Second League | league | 793 | - | ready | **ready** | no | none evidenced (goal n=793; BTTS ready) |
| 50 | 138 | Serie C Girone A | league | 615 | - | ready | **ready** | no | none evidenced (goal n=615; BTTS ready) |
| 51 | 942 | Serie C Girone B | league | 894 | - | ready | **ready** | no | none evidenced (goal n=894; BTTS ready) |
| 52 | 943 | Serie C Girone C | league | 809 | - | ready | **ready** | no | none evidenced (goal n=809; BTTS ready) |
| 53 | 435 | Primera Federacion G1 | league | 800 | - | ready | **ready** | no | none evidenced (goal n=800; BTTS ready) |
| 54 | 436 | Primera Federacion G2 | league | 764 | - | ready | **ready** | no | none evidenced (goal n=764; BTTS ready) |
| 55 | 865 | Liga 3 Portugal | league | 599 | - | ready | **ready** | no | none evidenced (goal n=599; BTTS ready) |
| 56 | 531 | UEFA Super Cup | cup/XR | - | 3 | absent | **insufficient** | no | no goal-level sample (n=0); walk n=3 (short 117 of 120); BTTS gate `absent` |
| 57 | 15 | FIFA Club World Cup | cup/XR | - | 63 | few | **insufficient** | no | no goal-level sample (n=0); walk n=63 (short 57 of 120); BTTS gate `few` |
| 58 | 12 | CAF Champions League | cup/XR | - | 391 | ready | **limited** | yes — Lean XR cap (not in `XR_STRONG_OK`) | no goal-level sample (n=0); cap is policy only |
| 59 | 20 | CAF Confederation Cup | cup/XR | - | 355 | ready | **limited** | yes — Lean XR cap (not in `XR_STRONG_OK`) | no goal-level sample (n=0); cap is policy only |
| 60 | 533 | CAF Super Cup | cup/XR | - | 3 | absent | **insufficient** | no | no goal-level sample (n=0); walk n=3 (short 117 of 120); BTTS gate `absent` |
| 61 | 1 | World Cup | cup/XR | - | 168 | few | **ready** | no | no goal-level sample (n=0); BTTS gate `few`; tier from XR_STRONG_OK walk n=168 |
| 62 | 4 | Euro Championship | cup/XR | - | 51 | few | **insufficient** | no | no goal-level sample (n=0); walk n=51 (short 69 of 120); BTTS gate `few` |
| 63 | 6 | Africa Cup of Nations | cup/XR | - | 155 | few | **ready** | no | no goal-level sample (n=0); BTTS gate `few`; tier from XR_STRONG_OK walk n=155 |
| 64 | 19 | African Nations Championship | cup/XR | - | 73 | few | **insufficient** | no | no goal-level sample (n=0); walk n=73 (short 47 of 120); BTTS gate `few` |
| 65 | 32 | WC Qualification Europe | cup/XR | - | 212 | few | **limited** | yes — Lean XR cap (not in `XR_STRONG_OK`) | no goal-level sample (n=0); BTTS gate `few`; cap is policy only |
| 66 | 29 | WC Qualification Africa | cup/XR | - | 266 | ready | **ready** | no | no goal-level sample (n=0); tier from XR_STRONG_OK walk n=266 |
| 67 | 960 | Euro Qualification | cup/XR | - | 239 | few | **ready** | no | no goal-level sample (n=0); BTTS gate `few`; tier from XR_STRONG_OK walk n=239 |
| 68 | 36 | AFCON Qualification | cup/XR | - | 341 | ready | **ready** | no | no goal-level sample (n=0); tier from XR_STRONG_OK walk n=341 |
| 69 | 5 | UEFA Nations League | cup/XR | - | 510 | ready | **limited** | yes — Lean XR cap (not in `XR_STRONG_OK`) | no goal-level sample (n=0); cap is policy only |
| 70 | 10 | International Friendlies | cup/XR | - | 1590 | ready | **limited** | yes — Lean XR cap (not in `XR_STRONG_OK`) | no goal-level sample (n=0); cap is policy only |
| 71 | 37 | WC Qualification Playoffs | cup/XR | - | 6 | absent | **insufficient** | no | no goal-level sample (n=0); walk n=6 (short 114 of 120); BTTS gate `absent` |

## What this does not establish

- Production fixture coverage per competition is unverified in-repo. A gate `n` is a historical evaluation sample, not a production completeness count.
- xG availability and half-time availability per competition are unverified in-repo. See `coverage-measurement.md`.
- Whether the eight insufficient competitions would become ready if fully collected is unproven. Backfill can move `n` for 531, 533, 37, 4, 15 and 19; it cannot promise a tier change.
- The two cup deficits (137 Coppa Italia, 81 DFB Pokal) have measured gate sizes 233 and 315 but no readiness. A complete pull settles the question; it cannot invent fixtures.
- No xG or half-time absence is counted as a reason to withhold any row in this matrix. Those are admission corrections, not tier inputs.
