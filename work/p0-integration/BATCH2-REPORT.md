# Batch 2 report

Scope: `work/p0-integration/` only. No edit to `index.html`, package files, `test/`, `work/p0d-backlog/` or `docs/ISSUE-REGISTER.md`. No production access.

## What was corrected

- **Backfill admission.** Missing xG no longer disqualifies a fixture; it is admitted and tagged `xg_missing` for coverage only. An xG value, if present, must be observed. Proof: `work/p0-integration/backfill-plan-v2.md` (Correction 1), with the live-engine evidence at `index.html:2341-2351`, `1921-1926`, `2304-2325`, `12418`, `14705-14712`, `14943`, `15043`.
- **Half-time admission.** Missing half-time no longer disqualifies a fixture; it is admitted, tagged `ht_missing`, and excluded only from the HT/FT judgement. No priced 90-minute market and no gate needs a fixture's own half-time. Proof: `work/p0-integration/backfill-plan-v2.md` (Correction 2), code at `index.html:4514-4516`, `4528-4534`, `5607-5622`, `5597-5616`, `13911-13922`, `3201/3234/3243`; gate files contain no HT field.
- **Policy caps separated from data deficits.** The seven Lean XR caps are never backfill targets; the eight insufficient ids are. Proof: `work/p0-integration/competition-readiness.md` (policy/data split) and `index.html:6542`, `5070`.
- **v1 plan retained.** Dedupe key, windows, bounds, stop rules, resumability, rollback unchanged. Only the forced verification step changed: `backfill-plan-v2.md` (Verification after each batch).

## What was measured

- **Extended TAP test:** `node work/p0-integration/synthetic-plan-test.mjs` → TAP 27/27, `# fail 0`, exit 0. The original 15 assertions pass unchanged and assertion 27 says so. Proof: `work/p0-integration/synthetic-plan-test.mjs`; run output in this session.
- **71-row readiness sum:** 48 ready + 7 limited + 8 insufficient + 8 coverage = 71; 71 rows in the inventory; 7 policy caps; 8 backfill targets; 0 overlap; 18 rows with an evidenced gap. Proof: `work/p0-integration/competition-readiness.md`; generated from `work/p0d-backlog/competition-audit.md` and `release/goal-level/gates.json`.
- **Refined gate fact:** 137 and 81 are in `release/goal-level/gates.json` with `size` 233 and 315, `ready=false`, `reason="few"`; the audit's `goal n` stays `-`. Proof: `competition-readiness.md` rows 33-34.
- **MM22 manifest digest:** 142 sorted lines (55 goal + 68 BTTS + 19 XR), SHA-256 `8751f40c9cd8c4f5e8ef3acea5e0d59823aeb9be4b37516a0d1fe20f75b75c5a`. Proof: `work/p0-integration/MM22-assurance.md` (command and real output).
- **Coverage SQL:** four read-only, bounded statements specified, each expected to return exactly 71 rows under `LIMIT 100` and `statement_timeout='5s'`. Proof: `work/p0-integration/coverage-measurement.md`.

## What remains blocked, and why

- **Production coverage numbers.** Not measured. No hosted database or network in this worktree. `coverage-measurement.md` is for Director execution; every count is marked unverified.
- **Fixture-level backtest manifest.** No fixture ids exist locally (`release/xr/xr-out.json` is aggregate). The MM22 hash is competition-population level only. Proof: `MM22-assurance.md` ("What is proven, and what is not").
- **MM22 leakage / same-day chronology / stable fixture matching.** Not tested, not claimed. `MM22-assurance.md`.
- **Notifications delivery.** Code exists (`sw.js:70-110`) but tests are mocked; no real-device delivery evidence. `MM26-status.md` section 2.
- **Offline contract consistency.** Shell caching and explicit `offline` errors exist (`sw.js:3`, `44-62`; `index.html:9031`, `9283`), but no offline acceptance trace or unified contract test. `MM26-status.md` section 3.
- **Signed-in AI verification.** Backend candidate explicitly not deployed; no real provider call or sign-in evidence (`backend/ai-generation/README.md:1-3`, `45-51`, read from the primary checkout). `MM26-status.md` section 4.
- **Any application change.** None. `index.html` was not edited.

## Deliverables

| File | Purpose |
|---|---|
| `work/p0-integration/backfill-plan-v2.md` | Corrected plan: xG and HT admission, degraded bucket, unchanged controls |
| `work/p0-integration/competition-readiness.md` | 71-row matrix with `policy_cap` and `data_deficit`, printed sum 71 |
| `work/p0-integration/synthetic-plan-test.mjs` | Extended TAP test, 27 assertions |
| `work/p0-integration/coverage-measurement.md` | Read-only bounded SQL for four production measurements |
| `work/p0-integration/MM22-assurance.md` | Reproducibility contract, hash command and digest |
| `work/p0-integration/MM26-status.md` | Lookahead present; delivery/offline/AI status without overclaim |
| `work/p0-integration/BATCH2-REPORT.md` | This page |
