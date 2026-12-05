# MM11 frozen 29-case comparison — recheck, 2026-12-05

Exclusive evidence directory: `work/evidence/MM11-29case-recheck-20261205/`. No other workstream
wrote here. Nothing in `test/`, `docs/` or the frozen evidence archives was modified.

## 1. The retained comparison, not a substitute

The frozen bundle is the MM11 Stage 5B focused set, four files, hashes re-verified against
`work/evidence/MatchMind-Parallel-Development-Batch-20261202/00-STARTING-CHECKPOINT.md` before use:

| File | Bytes | SHA-256 (frozen) | SHA-256 (this run) |
|---|---|---|---|
| `harness.mjs` | 5 656 | `8d7139de…88c245b` | matches |
| `f1-historical-issued.test.mjs` | 8 991 | `efbfdb74…dbbe26` | matches |
| `f2-archive-pending.test.mjs` | 23 847 | `8046aa1e…17df` | matches |
| `f4-attribution-lineage.test.mjs` | 9 589 | `841a5faf…8b23` | matches |

Expected outcome on record: **baseline 29 cases = 21 pass + 8 intended behavioural failures;
candidate = 29 pass.** No general browser sweep was run for this; the 59-file sweep is closed and was
not repeated.

## 2. Chrome qualification against the established safety requirements

The harness launches the browser itself (`harness.mjs:45-51`). Qualified, unchanged:

| Requirement | How the harness meets it | Where |
|---|---|---|
| No browser security weakening | `chromiumSandbox: true`; no `--no-sandbox`, no `--disable-web-security`, no `--allow-insecure-…` | `harness.mjs:45` |
| Background traffic | args are only `--disable-background-networking`, `--disable-component-update`, `--disable-sync` | `harness.mjs:46` |
| No service worker | `newContext({ serviceWorkers: 'block' })` | `harness.mjs:49` |
| No backend, provider or credential | every request is fulfilled only for the single synthetic origin, everything else `abort()` | `harness.mjs:50-51` |
| The bytes under test are the bytes served | SHA-256 of the served main document is asserted equal to the pin, before and after load | `harness.mjs:37, 61-62` |
| Local executable only | `MM_TEST_CHROMIUM` → `C:/Program Files/Google/Chrome/Application/chrome.exe`; the path list is checked with `existsSync` | `harness.mjs:20-22` |

Qualification result: **qualified.** The comparison was executed.

## 3. One re-pointing, and why it does not weaken the comparison

The harness pins its baseline by absolute path **and** SHA-256. The canonical `index.html` has moved
on since that pin (Build 369 now hashes `ef911383…5304b`), so the frozen baseline path no longer
resolves to the frozen baseline bytes. The baseline document was therefore extracted from git at the
commit that holds it:

| Side | Source | SHA-256 |
|---|---|---|
| Baseline R2 | `git show 3507d30:index.html` → `sources/r2-3507d30/index.html` | `3c8a7605f0bfe87653f9bcfdae3fff2a8ffd150493898b5b7b84259319e0da10` — **the frozen pin, unchanged** |
| Candidate | `work/evidence/MM11-Stage5B-Followup-DirectorRevision-20261202/MM11-Stage5B-Followup-DirectorRevision-20261202.html` | `4bebd3481e40e85a1d6f602d6f6cc81cbc8d7ed7eb8a73636f24b25dbc28929a` — **the frozen pin, unchanged** |

Only the *path* in the harness copy's allowlist was re-pointed, to the extracted file. Both expected
hashes are untouched, so the exact frozen bytes are what ran on both sides, and the served-document
assertion still binds each run to its pin. The frozen originals in
`work/evidence/MM11-Stage5B-NativeCodex-Focused-Execution-20261202/03-corrected-tests/` are unmodified;
the copy lives only in this directory.

One consequence is recorded rather than hidden: the first baseline attempt reported 20 pass / 9 fail,
because the extracted file was named `baseline-R2-3507d30.html` and the structural case `F2/A10`
asserts the run is labelled by the file actually served (`/index\.html|DirectorRevision/`). The file
was placed at `sources/r2-3507d30/index.html`, which is what it is — `index.html` at that commit.
`A10` then passed on its own terms. No assertion was edited.

## 4. Result

| Side | Command | Exit | tests | pass | fail |
|---|---|---|---|---|---|
| Baseline R2 (`3c8a7605…`) | `MM_SOURCE=…/sources/r2-3507d30/index.html node --test tests/f1… f2… f4…` | 1 | **29** | **21** | **8** |
| Candidate (`4bebd348…`) | `MM_SOURCE=…/MM11-Stage5B-Followup-DirectorRevision-20261202.html node --test …` | **0** | **29** | **29** | **0** |

Both match the frozen expectation exactly. The eight intended behavioural failures on R2:

`F1/B1` withheld issued pick keeps its exact probability · `F1/B2` expired issued pick reports expiry ·
`F1/B8` DNB identity, payout and original vector untouched · `F1/B9` historical hero line fits at
320/390 px · `F2/A1` unresolved archive read renders Checking then releases truthfully ·
`F2/A12` reachable pending path renders Checking in hero, market and narrative ·
`F4/C1` a local vector is never attributed to the publisher · `F4/C8` a separately published vector
without a pick is attributed as published.

Logs: `baseline.log` (exit 1, 29/21/8), `candidate.log` (exit 0, 29/29/0).