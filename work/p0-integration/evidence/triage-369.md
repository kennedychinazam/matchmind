# Triage 369 — genuine regressions vs environmental failures

## Setup

- Current tree: `C:/Users/ZBOOK/Documents/Codex/2026-11-25/read-only-inspection-of-https-kennedychinazam/work/matchmind` first checkout path, corrected to detached HEAD **8f6e64e** (mm11/p0-build369). The worktree arrived checked out at **2b42b1a** (main/Build 368) and was corrected with `git checkout --detach 8f6e64e` before any test ran.
- Baseline tree: detached worktree at **6873c1b** (`git worktree add --detach ... 6873c1b`), verified `rev-parse HEAD` = 6873c1bed903a6df5970883683530fed1d73f52d.
- Each command: `node test/<name>.test.mjs`, cwd = respective tree, 180000 ms timeout, one process at a time (current then baseline per name, 134 runs total).
- Environment: `MM_TEST_CHROMIUM=C:/Program Files/Google/Chrome/Application/chrome.exe`; Docker daemon available, server 29.10.1, default context `desktop-linux`.
- Docker caveat (important): the daemon **is** available, but seven SQL tests hardcode `docker --host=unix:///var/run/docker.sock`, which is unreachable on this Windows host. Those tests cannot exercise PostgreSQL in either tree here. This is an environment mismatch, not a code result.
- Original suite-run1 was produced without a usable chromium path and with that unreachable docker socket; its fails were mostly environmental. The re-run below uses a working chromium, so equal-environment comparison is meaningful.
- No hosted database, Supabase project, production service or network destination was contacted. Every SQL test that ran used `--network none` synthetic PostgreSQL.

## Result table

| name | current exit | baseline exit | classification |
|---|---|---|---|
| account-deletion-browser | 0 | 0 | NOT-REPRODUCED |
| account-lifecycle-sql | 0 | 124 | IMPROVED |
| account-ownership | 0 | 0 | NOT-REPRODUCED |
| analysis-data-sql | 1 | 1 | ENVIRONMENTAL |
| analysis-pick-provenance | 0 | 0 | NOT-REPRODUCED |
| analysis2-sql | 1 | 1 | ENVIRONMENTAL |
| board-played-verdict | 0 | 0 | NOT-REPRODUCED |
| bounded-window-sql | 1 | 1 | ENVIRONMENTAL |
| branding-rights | 1 | 1 | PRE-EXISTING |
| capacity-bounds-consistency | 1 | 1 | PRE-EXISTING |
| capacity2-sql | 1 | 1 | ENVIRONMENTAL |
| combined-security | 1 | 1 | PRE-EXISTING |
| credential-ownership | 0 | 0 | NOT-REPRODUCED |
| director-mobile-display | 0 | 0 | NOT-REPRODUCED |
| director5-release | 1 | 1 | ENVIRONMENTAL |
| display-edition-immutability | 1 | 1 | PRE-EXISTING |
| display-edition-rolling-window | 1 | 1 | PRE-EXISTING |
| display-read-truthfulness | 0 | 0 | NOT-REPRODUCED |
| edition-ordering | 0 | 0 | NOT-REPRODUCED |
| favleagues-order-engine-independent | 0 | 0 | NOT-REPRODUCED |
| favourites-order-engine-independent | 0 | 0 | NOT-REPRODUCED |
| fixture-delivery-consumers | 1 | 0 | NEW-REGRESSION |
| fixture-delivery-ui | 0 | 0 | NOT-REPRODUCED |
| independent-detail-theme | 0 | 0 | NOT-REPRODUCED |
| integration-build357 | 1 | 1 | PRE-EXISTING |
| international-display | 0 | 0 | NOT-REPRODUCED |
| launch-readiness | 1 | 1 | PRE-EXISTING |
| match-context-client | 1 | 1 | PRE-EXISTING |
| mobile-pwa-acceptance | 0 | 0 | NOT-REPRODUCED |
| mobile-text-scaling-layout-defect | 0 | 0 | NOT-REPRODUCED |
| mobile-viewport-scaling | 124 | 0 | NEW-REGRESSION |
| navigation-history | 0 | 0 | NOT-REPRODUCED |
| personal-reconciliation-review | 0 | 0 | NOT-REPRODUCED |
| personal-reconciliation | 0 | 0 | NOT-REPRODUCED |
| personal-storage-recovery | 0 | 0 | NOT-REPRODUCED |
| played-no-snapshot-headline | 0 | 0 | NOT-REPRODUCED |
| production-compat | 0 | 0 | NOT-REPRODUCED |
| prospective-settlement | 1 | 1 | ENVIRONMENTAL |
| public-analysis-visibility | 0 | 0 | NOT-REPRODUCED |
| public-read-recovery-browser | 0 | 0 | NOT-REPRODUCED |
| public-read-recovery | 0 | 0 | NOT-REPRODUCED |
| public-standings-availability | 0 | 0 | NOT-REPRODUCED |
| published-detail-restoration | 0 | 0 | NOT-REPRODUCED |
| published-engine-grid | 0 | 0 | NOT-REPRODUCED |
| published-results-outcomes | 0 | 0 | NOT-REPRODUCED |
| publisher-authority-history-client | 1 | 1 | PRE-EXISTING |
| publisher-session | 0 | 0 | NOT-REPRODUCED |
| real-preview-mirror | 1 | 0 | NEW-REGRESSION |
| recent-cache | 0 | 0 | NOT-REPRODUCED |
| release-cross-browser | 1 | 1 | ENVIRONMENTAL |
| release-remediation | 0 | 0 | NOT-REPRODUCED |
| review-regressions | 0 | 0 | NOT-REPRODUCED |
| review-rolling-window-regressions | 0 | 0 | NOT-REPRODUCED |
| rollout-analysis2-capacity2-sql | 1 | 1 | ENVIRONMENTAL |
| scores-competition-inventory | 0 | 0 | NOT-REPRODUCED |
| scores-predict-filter-recovery | 0 | 0 | NOT-REPRODUCED |
| scores-slate-completeness | 0 | 0 | NOT-REPRODUCED |
| search-accessibility | 0 | 0 | NOT-REPRODUCED |
| slip-outcomes-browser | 0 | 0 | NOT-REPRODUCED |
| staging-preview | 1 | 1 | PRE-EXISTING |
| standings-deduction-scope | 0 | 0 | NOT-REPRODUCED |
| takeover-ui | 1 | 1 | PRE-EXISTING |
| tips-continuity-sql | 1 | 1 | ENVIRONMENTAL |
| tips-empty-issued-market | 0 | 0 | NOT-REPRODUCED |
| tips-issue-continuity | 0 | 0 | NOT-REPRODUCED |
| wo62b-intro | 0 | 0 | NOT-REPRODUCED |
| wo62b-public-boundary | 1 | 1 | PRE-EXISTING |

## NEW-REGRESSION detail (first failing line, file:line)

1. **fixture-delivery-consumers** — current exit 1, baseline exit 0 (baseline: 15/15 pass). Current: 5 failures.
   `test/fixture-delivery-consumers.test.mjs:116:9` — AssertionError: "the changed backing must be represented honestly beside the preserved issued claim"; actual `Withheld`, expected match `/withdrawn|no longer|stopped backing|unbacked/i`. Also `:132:242` (`/no longer backed/` vs `Withheld`) and `:133:15` (`Published pick unavailable` vs `No pick`).
2. **real-preview-mirror** — current exit 1, baseline exit 0 (baseline: 11/11 pass). Current: 2 failures.
   `test/real-preview-mirror.test.mjs:187:246` — AssertionError strictEqual: actual `Published pick unavailable`, expected `No qualifying pick` (320px and 390px).
3. **mobile-viewport-scaling** — current exit 124 (also 124 on the one retry), baseline exit 0 (3/3 pass). A targeted diagnostic run gave the real assertion:
   `test/mobile-viewport-scaling.test.mjs:124:12` (assertUsable, called `:172:7`) — AssertionError: `browser, S23 Ultra (360x772 @3.5), 100% text scaling: Scores competition chip "segCompsS" has a 149x43 CSS px tap target (box 134x26), below the 44px floor`. The full-file run fails two tests and then hangs past 180 s (same 124 on retry).

## ENVIRONMENTAL detail (same exit both trees)

- analysis-data-sql, analysis2-sql, bounded-window-sql, capacity2-sql, prospective-settlement, rollout-analysis2-capacity2-sql, tips-continuity-sql — `Cannot connect to the Docker daemon at unix:///var/run/docker.sock` from the hardcoded `--host` in each test's docker helper (e.g. analysis-data-sql.test.mjs:10; identical current and baseline log line 17).
- director5-release, release-cross-browser — `browserType.launch: Failed to launch chromium because executable doesn't exist at /usr/bin/chromium` (they read `PWA_CHROMIUM`, not `MM_TEST_CHROMIUM`; director5-release.test.mjs:11:57, release-cross-browser.test.mjs:13:33); identical in both trees.

## IMPROVED / flake note

- account-lifecycle-sql — current 0, baseline 124 on first run. Retry of baseline passed 20/20 in 171460 ms, i.e. 9 s inside the 180 s cap. This is timing-bound variance, not evidence of improvement. It uses the default Docker context, so it genuinely ran PostgreSQL.

## Totals

- 67 names. NEW-REGRESSION **3**; PRE-EXISTING **12**; ENVIRONMENTAL **9**; IMPROVED **1** (flake, see note); NOT-REPRODUCED **42** (both trees exit 0 under a working chromium).
- 67 pairs (134 runs): 42 both-pass, 21 both-fail, 3 current-fail-only, 1 current-timeout-only, 1 baseline-timeout-only.

## Artifacts

Raw per-run logs: `work/p0-integration/evidence/triage-369/<name>.current.log` and `<name>.baseline.log`; retry logs `account-lifecycle-sql.baseline-retry.log`, `mobile-viewport-scaling.current-retry.log`, `mobile-viewport-scaling.current-diag.log`.

No hosted database was contacted.
