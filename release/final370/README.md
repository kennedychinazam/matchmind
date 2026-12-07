# Build 370 final database integration — installation and rollback runbook

Status: SQL TEXT ONLY. Nothing here is applied by this repository. Staging project
`rdcbnvfnxenrpnnwxszs`; production project `toqfdrcjzwnlydqekude` (no hosted SQL in this
release). The latest staging edition expired 2026-11-12; see §6 for the staging-only
presentation refresh.

## Files

| File | Role | SHA-256 (full list in SHA256SUMS.txt) |
|---|---|---|
| PREREQ-up.corrected.sql | corrected prerequisite install (refusal + marker guards) | 92595032a347… |
| PREREQ-down.corrected.sql | corrected prerequisite removal (marker-only drops) | 3ded8cd9916b… |
| WINDOW-up.sql | **adapted** window-bounded delivery contract | ed7965f1054b… |
| WINDOW-down.sql | **adapted** rollback restoring the STAGING-358 baseline | 4259275c6d0a… |
| HISTORY-PREDICTION-FIRST-up/down.sql | accepted history optimisation (required) | 56aa8e79… / 38c8f899… |
| RECOVERY-privileges-grant.sql / -revoke.sql | accepted scoped temporary privileges | 265de4cd… / 8c4ca853… |
| accepted-sources/RECOVERY-up.sql, RECOVERY-down.sql | accepted, unchanged | 627cd2c3… / 9b5a5ba5… |
| accepted-sources/STAGING-358-incremental-up.sql | accepted baseline reference | 9069d07a… |

### WINDOW adaptation (vs the closeout draft)

The closeout WINDOW pair guarded the older ecf001f bodies (`f5bc8baa…` / `8e8eef4c…`).
Live staging actually runs the STAGING-358 bodies, Director-verified:

- `display(text)` prosrc md5 = `0f85fe96b9ed5d269a886b5675516ea6`
- `materialize()` prosrc md5 = `223529aa1b915e96426c26b1c4acb3ff`

Both were re-derived byte-exactly from `accepted-sources/STAGING-358-incremental-up.sql`
and match. The adapted files:

- WINDOW-up.sql: preconditions now require the STAGING-358 pins above (guards strengthened,
  never weakened) plus the PREREQ marker; target bodies unchanged (accepted PROPOSAL-up text,
  edition-pruning DELETE omitted).
- WINDOW-down.sql: rollback now restores the STAGING-358 bodies byte-exactly (not ecf001f);
  postcondition re-checks the STAGING-358 pins. Refusal guards unchanged.

## 1. Installation sequence (staging, non-superuser installer)

```
1. Snapshot + confirm project ref rdcbnvfnxenrpnnwxszs.
   Confirm display/materialize md5 pins 0f85fe96… / 223529aa… (precondition proof).
2. psql -v ON_ERROR_STOP=1 -f PREREQ-up.corrected.sql
3. psql -v ON_ERROR_STOP=1 -f WINDOW-up.sql
4. HISTORY-PREDICTION-FIRST (required for this release):
   grant mm_display_materializer to <installer> with inherit true, set true;
   psql -v ON_ERROR_STOP=1 -f HISTORY-PREDICTION-FIRST-up.sql
   revoke mm_display_materializer from <installer>;
5. RECOVERY, failure-atomic (single session; cleanup always runs):
   psql -v ON_ERROR_STOP=0 \
     -f RECOVERY-privileges-grant.sql \
     -f accepted-sources/RECOVERY-up.sql \
     -f RECOVERY-privileges-revoke.sql
```

Step 5 failure-atomicity: all three files run in ONE psql session with ON_ERROR_STOP off, so
the revoke always executes even if RECOVERY-up fails mid-migration (its transaction rolls back
on abort). RECOVERY-privileges-revoke.sql then hands back exactly what the grant gave and
raises if any SET/INHERIT edge or CREATE-on-public remains. psql exits 3 on any file error.
No temporary elevated privilege can survive a failed installation.

Do NOT run STAGING-358-incremental-up.sql: WINDOW-up already carries rolling admission and
its pins would refuse after WINDOW-up.

Storage considerations (recorded, unchanged):
- The 1000-card staging edition limit (ecf001f) is RETAINED; WINDOW-up does not change the
  table. An edition over 1000 cards fails closed with a check violation.
- There is NO automatic edition pruning anywhere in this release; editions accumulate.
  Outstanding storage consideration for the Director.

## 2. Reverse rollback sequence

```
1. Front end back to Build 369.
2. EXPORT JOURNAL EVIDENCE FIRST: pg logs, audit queries, edition/prediction inventory
   (the postcondition fingerprints in WINDOW files plus any operator audit rows). Do not
   roll RECOVERY back before this export exists.
3. RECOVERY rollback, failure-atomic (same pattern as install step 5):
   psql -v ON_ERROR_STOP=0 \
     -f RECOVERY-privileges-grant.sql \
     -f accepted-sources/RECOVERY-down.sql \
     -f RECOVERY-privileges-revoke.sql
4. psql -v ON_ERROR_STOP=1 -f HISTORY-PREDICTION-FIRST-down.sql   (if applied)
5. psql -v ON_ERROR_STOP=1 -f WINDOW-down.sql                     (restores STAGING-358 bodies)
6. psql -v ON_ERROR_STOP=1 -f PREREQ-down.corrected.sql           (only if prerequisite objects must go)
```

## 3. Staging-only presentation refresh

The latest staging edition expired 2026-11-12, so `display()` raises P0002 until a new edition
is materialised. Refresh path: run the existing scheduling/dispatch refresh
(`staging/mirror/refresh-scheduling/STAGING-dispatch-*.sql` and the scheduled publisher job)
against AUTHORISED EXISTING records only. No fabricated predictions, no retroactive picks.
The staging mirror transformation (`staging/mirror/INSTALL-staging-only.sql` pipeline) must be
used for any HTML: never deploy raw production-bound HTML.

## 4. Focused verification performed for this adaptation

- STAGING-358 body extraction from the accepted source file reproduces the Director's pins
  byte-exactly (display 0f85fe96…, materialize 223529aa…).
- Built WINDOW-down.sql re-extraction: restored bodies re-hash to the same pins (byte-exact).
- Built WINDOW-up.sql guards contain the Director pins; no ecf001f pin remains in either file.
- All accepted-source copies hash-identical to the qualification evidence (SHA256SUMS.txt).
- No local PostgreSQL on this workstation (no psql); behavioural re-testing of the adapted
  guards was not possible here. The behavioural qualification (closeout evidence, PG 16.15
  disposable cluster) already covered this exact guard/restore pattern with the ecf001f pins;
  the adaptation changes only the pin constants and the restored body bytes, both of which are
  byte-verified above against the Director-approved STAGING-358 source.