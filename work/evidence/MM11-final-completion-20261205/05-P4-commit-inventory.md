# Priority 4 — outgoing commit inventory and exact changed paths

Branch `mm11/p0-build369`. Base `3507d30`. HEAD `402275a`.
**16 commits ahead of base, all local, none pushed.** No history rewritten.

No remote was contacted. Nothing was deployed or published.

## 1. Git identity and state

| Item | Value |
|---|---|
| `user.name` | `Claude Code` |
| `user.email` | `noreply@anthropic.com` |
| Branch | `mm11/p0-build369` |
| HEAD | `402275a98bd849e21353fb0fdf6c6a9e811fb020` |
| Commits `3507d30..HEAD` | 16 |
| Tracked files modified, uncommitted | **none** — `git status --porcelain` shows only untracked paths |
| Git locks (`.git/*.lock`, refs) | none |
| Remote | `origin https://github.com/kennedychinazam/matchmind.git`, fetch+push |

The untracked paths are pre-existing artifacts from earlier milestones (stage candidates,
`AGENTS.md`, `tools/`, `.claude/`, MM11 stage-5B review output). They were **not** added by any
commit in this range and were left untracked rather than swept into a commit.

### Worktrees

24 worktrees are registered under `.claude/worktrees/`, all from earlier agent runs. One is
`locked` (`agent-aa945c4715163cd04`, detached at `8f6e64e`). Every one was **preserved**: nothing
was pruned, unlocked or removed. This inventory read them; it did not write them.

## 2. Commit inventory, in order

`paths` counts files the commit touched. `ev` counts how many of those are evidence.

| # | Commit | Paths | ev | Subject | Disposition |
|---|---|---|---|---|---|
| 1 | `f2b7d9e` | 2 | 0 | honest public load, Tips emptiness, strip affordance | **qualified** |
| 2 | `2a0c764` | 5 | 1 | partial collector index, install and rollback apart | **qualified** |
| 3 | `1483f70` | 125 | 109 | reconciliation contract into `materialize()` | **qualified** |
| 4 | `8f6e64e` | 1 | 1 | regenerate build-369 evidence manifest | **qualified** |
| 5 | `41eab11` | 15 | 4 | acceptance corrections: reconciliation, index, cold-load fence | **qualified** |
| 6 | `d953adb` | 145 | 142 | regression triage: correct three genuine regressions | **qualified** |
| 7 | `5c63c2c` | 1 | 1 | evidence manifest for the corrected archive | **qualified** |
| 8 | `bd2fb7c` | 6 | 0 | spent cold retry no longer holds the public line | **qualified** |
| 9 | `09a81b1` | 3 | 0 | expired-edition chip honesty, stale test pins | **qualified** |
| 10 | `d10f2d3` | 1 | 1 | evidence manifest after sweep triage rebuild | **qualified** |
| 11 | `2e83953` | 5 | 0 | scope public chip; drop Lean-cap exclusion | **qualified** |
| 12 | `03243b9` | 2 | 1 | close slip-reference and issuance-concurrency gaps | **qualified** |
| 13 | `e7d8d45` | 2 | 0 | publisher boot performance indexes | **EXCLUDED — rejected** |
| 14 | `a8ddfb8` | 5 | 5 | final completion report, per-priority notes | **qualified** |
| 15 | `a0ead82` | 8 | 8 | MM11 frozen 29-case recheck, qualified and executed | **qualified** |
| 16 | `402275a` | 4 | 3 | RETRACT the boot-perf verification claim | **qualified as a record** |

13 qualified + 1 excluded + 1 record. Commit 16 is qualified **as the retraction itself**; the
candidate it retracts is commit 13.

## 3. Exact changed paths

294 paths changed across the range. 30 core, 264 evidence.

| Group | Paths |
|---|---|
| Application root | 2 |
| `release/` SQL | 6 |
| `test/` | 5 |
| `work/p0-integration/` (non-evidence) | 16 |
| `work/p0d-backlog/` | 1 |
| Evidence (`work/p0-integration/evidence/`, `work/evidence/`) | 264 |
| **Total** | **294** |

### The 30 core paths

```
index.html
sw.js
release/collector-budget/COLLECTOR-INDEX-down.sql
release/collector-budget/COLLECTOR-INDEX-up.sql
release/fixture-delivery/RECONCILE-down.sql
release/fixture-delivery/RECONCILE-up.sql
release/publisher-boot/BOOT-PERF-down.sql          <- excluded (commit 13)
release/publisher-boot/BOOT-PERF-up.sql            <- excluded (commit 13)
test/display-edition-rolling-window.test.mjs
test/integration-build357.test.mjs
test/launch-readiness.test.mjs
test/mm369-public-repairs.test.mjs
test/wo62b-public-boundary.test.mjs
work/p0-integration/BATCH2-REPORT.md
work/p0-integration/COLLECTOR-INDEX-REPORT.md
work/p0-integration/MM22-assurance.md
work/p0-integration/MM26-status.md
work/p0-integration/RECONCILE-REPORT.md
work/p0-integration/backfill-plan-v2.md
work/p0-integration/competition-readiness.md
work/p0-integration/coverage-measurement.md
work/p0-integration/pg-boot-perf.mjs                <- record of the failed verification
work/p0-integration/pg-collector-index.mjs
work/p0-integration/pg-reconcile-integration.mjs
work/p0-integration/synthetic-plan-test.mjs
work/p0-integration/build-evidence-zip.mjs
work/p0-integration/backup/index.after-369.html
work/p0-integration/backup/index.before-integration.html
work/p0-integration/backup/preexisting-index.patch
work/p0-integration/evidence/MANIFEST.json
work/p0d-backlog/backfill-plan.md
```

Two application files carry the whole product change: `index.html` and `sw.js`. Everything else is
SQL, tests, plans or evidence.

## 4. Qualified release delivery, scoped

**Excluded from delivery**, per the Director's Priority A:

| Path | Why |
|---|---|
| `release/publisher-boot/BOOT-PERF-up.sql` | indexes 2 and 3 fail `CREATE INDEX` on the repository's own `date text` schema; the guard is inverted. Never measured. |
| `release/publisher-boot/BOOT-PERF-down.sql` | the rollback for the above |
| `work/p0-integration/pg-boot-perf.mjs` | the harness that produced the failed verification |

These three are **not deleted and not reverted**. They stay on the branch as the record of a failed
attempt. Excluding them from delivery is a scoping statement about what may ship, not a history edit.

**Qualified deliverable set** — 28 paths: `index.html`, `sw.js`, 4 `release/` SQL files
(`COLLECTOR-INDEX-up/-down`, `RECONCILE-up/-down`), 5 `test/` files, 15 `work/p0-integration/`
files, `work/p0d-backlog/backfill-plan.md`.

Two of the four qualified SQL packages are install candidates; none was applied to anything hosted.

## 5. Unresolved inherited failures, under their original IDs

The 59-file sweep gave 53 pass and 6 failures. All 6 are pre-existing and environmental.
**No MM ID is recorded in-repo for any of them**, so they are named by suite, not by milestone.

| Suite | Failure | Class |
|---|---|---|
| `branding-rights` | cached-image surfaces | other project's suite |
| `combined-security` | `backup: null` key | other project's suite |
| `director5-release` | Postponed badge, elapsed minute | hardcoded `/usr/bin/chromium` fallback |
| `display-edition-immutability` | Display "No pick" chip | other project's suite |
| `staging-preview` | `Cannot find module 'C:\C:\Users\…'` | pre-existing test defect, `new URL().pathname` on Windows |
| `takeover-ui` | takeover "Sample data" line | other project's suite |

Control: the same five files against a pristine `bd2fb7c` export give **identical** results —
33 pass, the same 6 fail. None is a Build 369 regression. They remain unresolved and unchanged.

## 6. Not done here, and why

| Item | Status |
|---|---|
| P1 boot-perf remedy | **blocked**. Two materially justified attempts are used. The remaining options need authority and a measured run. |
| `PROPOSAL-up.sql:422` seven-day slip window | **blocked**. Proven defect, needs a Director decision. |
| Push / deploy / hosted SQL | not authorised, not attempted |
| Production index confirmation | **cannot be done from the repository.** The trace in `03-publisher-boot-perf.md` §3 infers a missing index from repository absence alone, which is not sufficient evidence on its own. It needs the hosted catalogue before it is treated as a finding. |

That last row matters. §3 of the boot-perf note is a well-formed trace but rests on the absence of
a `CREATE INDEX` in this repository. Absence here is not absence in production. The four query
shapes and the 20-minute timeout are evidenced; the index conclusion is not.