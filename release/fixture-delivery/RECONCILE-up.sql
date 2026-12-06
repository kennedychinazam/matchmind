-- LOCAL/STAGING CANDIDATE. NOT APPLIED ANYWHERE BY THIS REPOSITORY. Not a hosted or production change.
--
-- Owns the fixture-delivery reconciliation inside the real materialisation contract:
--   mm_fixture_delivery.materialize()  -- published only through public.matchmind_publish_display_v1()
-- which is the function that reads public.shared_records 'board' and writes
-- mm_fixture_delivery.editions. Reconciliation therefore runs where the board is materialised, not as
-- a standalone utility.
--
-- Integration is one exact-once text replacement of the owning function, the same pattern as
-- release/lean-tiers/LEAN-TIERS-up.sql and release/odds-display/ODDS-DISPLAY-up.sql: the live body is
-- read with pg_get_functiondef() (which yields CREATE OR REPLACE), the verbatim prior projection line is
-- located exactly once, and the call is inserted immediately before it. That keeps owner, SECURITY
-- DEFINER, volatility and search_path unchanged and preserves later release edits to the same body
-- (the Lean and odds projections) instead of overwriting them. The effective contract this is tested
-- against installs PROPOSAL-up.sql, then LEAN-TIERS-up.sql, then ODDS-DISPLAY-up.sql, then this file.
--
-- What is preserved, visibly:
--   * A legitimate null board is preserved. A published board payload of jsonb null (no board yet)
--     is returned unchanged as nextBoard, with zeroed counters and skipped='BOARD-NULL'. It is not
--     an error and it is not converted to an empty board, because 'null' and '{"rows":[]}' are
--     different published states. A SQL NULL board is still refused: materialize() already refuses
--     that earlier, and no caller may substitute an empty board for a missing one.
--   * Issued records are kept. reconcile_board() only classifies. A row with an identity mismatch and
--     any issued reference (predictions, predictions_retired, lean_picks, daily_slips leg) is kept on
--     the next board and marked ISSUED-NEEDS-REVIEW. No row of any issued table is deleted, edited or
--     transferred. Only STALE-UNISSUED-QUARANTINE rows leave the returned board.
--   * Issuance authority is required and validated. The inventory must declare an authority object
--     (format 'matchmind-issued-inventory/1', non-empty role) and every entry must be an object with
--     a numeric fxid; every slip leg must be an object with a numeric fxid. A missing or malformed
--     inventory raises instead of being read as "zero issued references", which is what would let an
--     issued row be quarantined by accident.
--   * Reference collection is bounded by the board. The integration collects issued references for
--     the board's own fxids only. Historical slips are scanned when there are board ids; only
--     matching references enter the inventory. A reference issued in
--     an earlier build is found.
--   * Strict validation still fails closed. reconcile_or_fail() raises when an issued conflict exists,
--     so no edition is written. mm_fixture_delivery.payload_valid() remains the final gate unchanged
--     (the materialize call still executes `if not payload_valid(built) then raise`).
--   * Authoritative reference checks are against public.fixtures (and the projected card), never against
--     the board itself for canonical identity.
--   * Counters stay meaningful and consistent: entries, quarantine, review, diagnostics and
--     summary{boardRows, ok, quarantined, issuedReview, nextBoardRows, blocked, inventory} are all
--     computed from the classified rows; nextBoard.n is set to the returned row count, and
--     payload_valid() also rejects any board whose n differs from its rows length.
--   * Concurrency safety: the owning materialize() already takes NO advisory lock and NO row lock (its
--     body contains no pg_advisory*/pg_try_advisory*/FOR UPDATE). This release adds none. The
--     reconciliation is read-only over immutable reference tables; the board is read once as a single
--     jsonb value; nextBoard is a local value; editions are immutable inserts that are pruned whole.
--     Concurrent publishers therefore each write a self-consistent edition and cannot lose a board
--     update, exactly as before. Exercised in work/p0-integration/pg-reconcile-integration.mjs.
--
-- One permission is required by the existing contract and added here, narrowly: the materializer role
-- could already read predictions, lean_picks and daily_slips, but not predictions_retired. Without the
-- retired inventory a mismatch that is only evidenced by a retired prediction would be quarantined as
-- stale, which would violate "issued records kept". This file adds SELECT (fxid only) on
-- public.predictions_retired to mm_display_materializer plus one read policy, and nothing else. It
-- creates no table and runs no destructive statement. Least privilege is asserted after the grant
-- (fxid only, no table-level SELECT, every other column still denied) and RECONCILE-down.sql removes
-- the grant and the policy again, restoring the exact prior privilege state.
--
-- Precondition refuses to run if that exact access or a reconciliation call already exists, so a
-- re-run cannot silently double-apply and the down file restores precisely this file's changes.
-- One transaction.

begin;
do $$begin
 if to_regclass('public.fixtures') is null or to_regclass('public.predictions_retired') is null then
  raise exception 'RECONCILE-up.sql requires the fixture-delivery source tables';
 end if;
 if to_regclass('public.lean_picks') is null then
  raise exception 'RECONCILE-up.sql requires public.lean_picks (LEAN-TIERS-up.sql)';
 end if;
 if to_regprocedure('mm_fixture_delivery.materialize()') is null then
  raise exception 'RECONCILE-up.sql requires mm_fixture_delivery.materialize()';
 end if;
 if to_regprocedure('mm_fixture_delivery.reconcile_board(jsonb,jsonb,jsonb)') is not null then
  raise exception 'RECONCILE-up.sql is already installed';
 end if;
 if position('reconcile_or_fail' in pg_get_functiondef('mm_fixture_delivery.materialize()'::regprocedure)) > 0 then
  raise exception 'materialize() already calls reconciliation';
 end if;
 if has_column_privilege('mm_display_materializer','public.predictions_retired','fxid','SELECT') then
  raise exception 'mm_display_materializer already reads predictions_retired; review before installing';
 end if;
 if has_table_privilege('mm_display_materializer','public.predictions_retired','SELECT') then
  raise exception 'mm_display_materializer already has table-level SELECT on predictions_retired; review before installing';
 end if;
 if exists(select 1 from pg_policies where schemaname='public' and tablename='predictions_retired'
           and policyname='mm_reconcile_retired_read') then
  raise exception 'mm_reconcile_retired_read already exists; review before installing';
 end if;
end$$;

-- ---------------------------------------------------------------------------------------------
-- The classifier. Unchanged in intent from the verified p0 candidate: one classify per board row,
-- exact (0-day) identity tolerance, mandatory and validated issued inventory, invoker rights so a
-- caller without the required SELECT fails closed.
-- ---------------------------------------------------------------------------------------------
create function mm_fixture_delivery.reconcile_board(board jsonb, cards jsonb, issued jsonb)
returns jsonb language plpgsql stable security invoker set search_path=pg_catalog as $reconcile$
declare
  r record;
  fixture record;
  has_fixture boolean;
  card jsonb;
  fxid text;
  reasons jsonb;
  diag text;
  entry jsonb;
  entries jsonb := '[]'::jsonb;
  quarantine jsonb := '[]'::jsonb;
  review jsonb := '[]'::jsonb;
  diagnostics jsonb := '[]'::jsonb;
  next_rows jsonb := '[]'::jsonb;
  seen text[] := '{}'::text[];
  canonical_lid text;
  canonical_home text;
  canonical_away text;
  canonical_date text;
  canonical_time text;
  board_lid text;
  board_home text;
  board_away text;
  board_date text;
  board_time text;
  same_sides boolean;
  swapped boolean;
  card_agrees boolean;
  n_pred integer;
  n_retired integer;
  n_leans integer;
  n_slips integer;
  refs_total integer;
  duplicate boolean;
  cls text;
  action text;
  n_ok integer := 0;
  n_quarantine integer := 0;
  n_review integer := 0;
  board_rows integer;
  next_board jsonb;
  blocked text;
  fixture_json jsonb;
  inv jsonb;
  ent jsonb;
  n_inv_pred integer;
  n_inv_retired integer;
  n_inv_leans integer;
  n_inv_slips integer;
  n_inv_legs integer;
  authority_role text;
begin
  -- A published jsonb null board is a legitimate state ("no board yet"). Preserve it exactly.
  if board is not null and jsonb_typeof(board) = 'null' then
    return jsonb_build_object(
      'protocol', 'matchmind-fixture-reconciliation/1',
      'dateToleranceDays', 0,
      'entries', '[]'::jsonb,
      'quarantine', '[]'::jsonb,
      'review', '[]'::jsonb,
      'nextBoard', 'null'::jsonb,
      'diagnostics', '[]'::jsonb,
      'summary', jsonb_build_object(
        'boardRows', 0, 'ok', 0, 'quarantined', 0, 'issuedReview', 0,
        'nextBoardRows', 0, 'blocked', null, 'skipped', 'BOARD-NULL',
        'inventory', jsonb_build_object('predictions', 0, 'predictionsRetired', 0,
          'leans', 0, 'slips', 0, 'slipLegs', 0)));
  end if;
  if board is null then
    raise exception 'reconcile_board refuses a SQL NULL board; a missing board is not an empty board' using errcode = '22023';
  end if;
  if jsonb_typeof(board) <> 'object' or jsonb_typeof(board -> 'rows') <> 'array' then
    raise exception 'reconcile_board requires a board object with a rows array' using errcode = '22023';
  end if;
  if cards is null or jsonb_typeof(cards) <> 'array' then
    raise exception 'reconcile_board requires a cards array' using errcode = '22023';
  end if;

  -- Issuance authority. An absent, undeclared or malformed inventory must never be read as zero
  -- references; that is the only way an issued row could be silently reassigned or quarantined.
  if issued is null or jsonb_typeof(issued) <> 'object' then
    raise exception 'Issuance authority missing: reconciliation refuses to assume zero references' using errcode = '22023';
  end if;
  if jsonb_typeof(issued -> 'authority') is distinct from 'object' then
    raise exception 'Issuance authority missing or malformed: no authority object' using errcode = '22023';
  end if;
  if coalesce(issued -> 'authority' ->> 'format', '') <> 'matchmind-issued-inventory/1' then
    raise exception 'Issuance authority malformed: unexpected inventory format %',
      coalesce(issued -> 'authority' ->> 'format', '(none)') using errcode = '22023';
  end if;
  authority_role := coalesce(issued -> 'authority' ->> 'role', '');
  if btrim(authority_role) = '' then
    raise exception 'Issuance authority malformed: empty role' using errcode = '22023';
  end if;
  if jsonb_typeof(issued -> 'authority' -> 'role') is distinct from 'string' then
    raise exception 'Issuance authority malformed: role must be a string' using errcode = '22023';
  end if;
  if jsonb_typeof(issued -> 'predictions') is distinct from 'array'
     or jsonb_typeof(issued -> 'predictionsRetired') is distinct from 'array'
     or jsonb_typeof(issued -> 'leans') is distinct from 'array'
     or jsonb_typeof(issued -> 'slips') is distinct from 'array' then
    raise exception 'Issuance authority unavailable: reconciliation refuses to assume zero references' using errcode = '22023';
  end if;
  for ent in select value from jsonb_array_elements(issued -> 'predictions')
          union all select value from jsonb_array_elements(issued -> 'predictionsRetired')
          union all select value from jsonb_array_elements(issued -> 'leans') loop
    if jsonb_typeof(ent) <> 'object' or coalesce(ent ->> 'fxid', '') !~ '^[0-9]+$' then
      raise exception 'Issuance authority malformed: issued entry without a numeric fxid' using errcode = '22023';
    end if;
  end loop;
  for r in select value as slip from jsonb_array_elements(issued -> 'slips') loop
    if jsonb_typeof(r.slip) <> 'object' then
      raise exception 'Issuance authority malformed: slip is not an object' using errcode = '22023';
    end if;
    if jsonb_typeof(r.slip -> 'legs') is distinct from 'array' then
      raise exception 'Issuance authority malformed: slip legs is not an array' using errcode = '22023';
    end if;
    for ent in select value from jsonb_array_elements(r.slip -> 'legs') loop
      if jsonb_typeof(ent) <> 'object'
         or coalesce(ent ->> 'fxid', '') collate "C" !~ '^[0-9]+$'
         or not pg_input_is_valid(ent ->> 'fxid', 'bigint') then
        raise exception 'Issuance authority malformed: slip leg without a numeric fxid in bigint range' using errcode = '22023';
      end if;
    end loop;
  end loop;

  n_inv_pred := jsonb_array_length(issued -> 'predictions');
  n_inv_retired := jsonb_array_length(issued -> 'predictionsRetired');
  n_inv_leans := jsonb_array_length(issued -> 'leans');
  n_inv_slips := jsonb_array_length(issued -> 'slips');
  select coalesce(sum(jsonb_array_length(coalesce(s.value -> 'legs', '[]'::jsonb))), 0)
    into n_inv_legs from jsonb_array_elements(issued -> 'slips') s(value);

  board_rows := jsonb_array_length(board -> 'rows');

  for r in select value as row from jsonb_array_elements(board -> 'rows') loop
    reasons := '[]'::jsonb;
    fxid := r.row ->> 'f';

    select * into fixture from public.fixtures f where f.fxid = (r.row ->> 'f')::bigint;
    has_fixture := found;

    card := null;
    select c.value into card from jsonb_array_elements(cards) c(value) where c.value ->> 'fxid' = fxid limit 1;
    if card = 'null'::jsonb then card := null; end if;

    if not has_fixture and card is null then
      reasons := reasons || jsonb_build_array(jsonb_build_object(
        'reason', 'FXID-MISSING', 'detail', 'no fixture and no card for fxid'));
    else
      if not has_fixture then
        reasons := reasons || jsonb_build_array(jsonb_build_object(
          'reason', 'FIXTURE-MISSING', 'detail', 'fixture absent from public.fixtures'));
      end if;
      if card is null then
        reasons := reasons || jsonb_build_array(jsonb_build_object(
          'reason', 'CARD-MISSING', 'detail', 'no card carries this fxid'));
      end if;

      if has_fixture then
        canonical_lid := fixture.lid::text;
        canonical_home := fixture.home;
        canonical_away := fixture.away;
        canonical_date := fixture.date::text;
        canonical_time := fixture.time::text;
      else
        canonical_lid := card ->> 'lid';
        canonical_home := card ->> 'home';
        canonical_away := card ->> 'away';
        canonical_date := card ->> 'date';
        canonical_time := card ->> 'time';
      end if;

      board_lid := r.row ->> 'l';
      board_home := r.row ->> 'h';
      board_away := r.row ->> 'a';
      board_date := r.row ->> 'd';
      board_time := r.row ->> 't';

      if board_lid is distinct from canonical_lid then
        reasons := reasons || jsonb_build_array(jsonb_build_object(
          'reason', 'LID-CHANGED',
          'detail', 'board lid ' || coalesce(board_lid, '(null)') || ' != fixture lid ' || coalesce(canonical_lid, '(null)')));
      end if;

      same_sides := board_home is not distinct from canonical_home and board_away is not distinct from canonical_away;
      swapped := board_home is not distinct from canonical_away
        and board_away is not distinct from canonical_home
        and canonical_home is distinct from canonical_away;
      if swapped then
        reasons := reasons || jsonb_build_array(jsonb_build_object(
          'reason', 'HOME-AWAY-SWAPPED',
          'detail', 'board ' || coalesce(board_home, '(null)') || '/' || coalesce(board_away, '(null)')
            || ' vs fixture ' || coalesce(canonical_home, '(null)') || '/' || coalesce(canonical_away, '(null)')));
      elsif not same_sides then
        reasons := reasons || jsonb_build_array(jsonb_build_object(
          'reason', 'HOME-AWAY-CHANGED',
          'detail', 'board ' || coalesce(board_home, '(null)') || '/' || coalesce(board_away, '(null)')
            || ' vs fixture ' || coalesce(canonical_home, '(null)') || '/' || coalesce(canonical_away, '(null)')));
      end if;

      -- Exact calendar agreement; tolerance 0 mirrors payload_valid().
      if board_date is distinct from canonical_date then
        reasons := reasons || jsonb_build_array(jsonb_build_object(
          'reason', 'DATE-CHANGED',
          'detail', 'board ' || coalesce(board_date, '(null)') || ' vs fixture ' || coalesce(canonical_date, '(null)') || ' (0 day tolerance)'));
      end if;

      if board_time is distinct from canonical_time then
        reasons := reasons || jsonb_build_array(jsonb_build_object(
          'reason', 'TIME-CHANGED',
          'detail', 'board ' || coalesce(board_time, '(null)') || ' vs fixture ' || coalesce(canonical_time, '(null)')));
      end if;

      -- A present card that disagrees with the row also fails payload_valid(); never treat it as
      -- stale-unissued when the fixture itself agrees.
      if card is not null then
        card_agrees := board_lid is not distinct from (card ->> 'lid')
          and board_home is not distinct from (card ->> 'home')
          and board_away is not distinct from (card ->> 'away')
          and board_date is not distinct from (card ->> 'date')
          and board_time is not distinct from (card ->> 'time');
        if not card_agrees and jsonb_array_length(reasons) = 0 then
          reasons := reasons || jsonb_build_array(jsonb_build_object(
            'reason', 'CARD-IDENTITY-MISMATCH', 'detail', 'card disagrees with board row identity'));
        end if;
      end if;
    end if;

    duplicate := fxid = any(seen);
    if duplicate then
      reasons := reasons || jsonb_build_array(jsonb_build_object(
        'reason', 'DUPLICATE-BOARD-FXID', 'detail', 'fxid appears more than once on the board'));
    end if;
    seen := array_append(seen, fxid);

    select count(*) into n_pred
      from jsonb_array_elements(issued -> 'predictions') e where e ->> 'fxid' = fxid;
    select count(*) into n_retired
      from jsonb_array_elements(issued -> 'predictionsRetired') e where e ->> 'fxid' = fxid;
    select count(*) into n_leans
      from jsonb_array_elements(issued -> 'leans') e where e ->> 'fxid' = fxid;
    select count(*) into n_slips
      from jsonb_array_elements(issued -> 'slips') s
      cross join lateral jsonb_array_elements(coalesce(s -> 'legs', '[]'::jsonb)) leg
      -- Both inputs were validated as decimal identifiers. Preserve padded historical references.
      where ltrim(leg ->> 'fxid', '0') collate "C" = ltrim(fxid, '0');
    refs_total := n_pred + n_retired + n_leans + n_slips;

    if jsonb_array_length(reasons) = 0 then
      cls := 'OK';
      action := 'keep';
      n_ok := n_ok + 1;
    elsif refs_total > 0 or duplicate then
      cls := 'ISSUED-NEEDS-REVIEW';
      action := 'keep-and-review-issued';
      n_review := n_review + 1;
    else
      cls := 'STALE-UNISSUED-QUARANTINE';
      action := 'quarantine-stale-unissued';
      n_quarantine := n_quarantine + 1;
    end if;

    fixture_json := case when has_fixture then jsonb_build_object(
      'lid', fixture.lid, 'home', fixture.home, 'away', fixture.away,
      'date', fixture.date, 'time', fixture.time) else 'null'::jsonb end;

    entry := jsonb_build_object(
      'fxid', (r.row -> 'f'),
      'cls', cls,
      'action', action,
      'reasons', reasons,
      'refs', jsonb_build_object(
        'predictions', n_pred, 'predictionsRetired', n_retired, 'leans', n_leans,
        'slipRefs', n_slips, 'total', refs_total),
      'board', jsonb_build_object(
        'lid', (r.row -> 'l'), 'home', (r.row -> 'h'), 'away', (r.row -> 'a'),
        'date', (r.row -> 'd'), 'time', coalesce((r.row -> 't'), 'null'::jsonb)),
      'fixture', fixture_json);
    entries := entries || jsonb_build_array(entry);

    if cls = 'STALE-UNISSUED-QUARANTINE' then
      quarantine := quarantine || jsonb_build_array(entry);
    elsif cls = 'ISSUED-NEEDS-REVIEW' then
      review := review || jsonb_build_array(entry);
    end if;

    if cls <> 'OK' then
      diag := cls || ' fxid=' || coalesce(fxid, '(null)')
        || ' reasons=' || coalesce((
             select string_agg(x.value ->> 'reason', ',' order by x.ord)
             from jsonb_array_elements(reasons) with ordinality x(value, ord)), 'none')
        || ' refs=predictions:' || n_pred || ' retired:' || n_retired
        || ' leans:' || n_leans || ' slips:' || n_slips
        || ' action=' || action;
      diagnostics := diagnostics || jsonb_build_array(to_jsonb(diag));
    end if;

    -- Only stale-unissued rows leave the board. Cards and every issued row are untouched.
    if cls <> 'STALE-UNISSUED-QUARANTINE' then
      next_rows := next_rows || jsonb_build_array(r.row);
    end if;
  end loop;

  next_board := jsonb_set(board, '{rows}', next_rows, true);
  next_board := jsonb_set(next_board, '{n}', to_jsonb(jsonb_array_length(next_rows)), true);

  if n_review > 0 then
    blocked := 'ISSUED-REVIEW-REQUIRED';
  else
    blocked := null;
  end if;

  return jsonb_build_object(
    'protocol', 'matchmind-fixture-reconciliation/1',
    'dateToleranceDays', 0,
    'authority', jsonb_build_object('format', 'matchmind-issued-inventory/1', 'role', authority_role),
    'entries', entries,
    'quarantine', quarantine,
    'review', review,
    'nextBoard', next_board,
    'diagnostics', diagnostics,
    'summary', jsonb_build_object(
      'boardRows', board_rows,
      'ok', n_ok,
      'quarantined', n_quarantine,
      'issuedReview', n_review,
      'nextBoardRows', jsonb_array_length(next_rows),
      'blocked', blocked,
      'skipped', null,
      'inventory', jsonb_build_object(
        'predictions', n_inv_pred,
        'predictionsRetired', n_inv_retired,
        'leans', n_inv_leans,
        'slips', n_inv_slips,
        'slipLegs', n_inv_legs)));
end $reconcile$;

revoke all on function mm_fixture_delivery.reconcile_board(jsonb, jsonb, jsonb) from public;
grant execute on function mm_fixture_delivery.reconcile_board(jsonb, jsonb, jsonb) to mm_display_materializer;

-- Fail-closed gate for the materializer. Returns the pruned board result when clear, raises with
-- the ISSUED-NEEDS-REVIEW diagnostics when an issued conflict exists. It never suppresses the
-- conflict to obtain a green presentation, and it never turns a missing inventory into a green one.
create function mm_fixture_delivery.reconcile_or_fail(board jsonb, cards jsonb, issued jsonb)
returns jsonb language plpgsql stable security invoker set search_path=pg_catalog as $gate$
declare res jsonb; diag_text text;
begin
  res := mm_fixture_delivery.reconcile_board(board, cards, issued);
  if res -> 'summary' ->> 'blocked' is not null then
    select string_agg(d.value, ' | ') into diag_text
      from jsonb_array_elements_text(res -> 'diagnostics') d(value);
    raise exception 'ISSUED-NEEDS-REVIEW: %', coalesce(diag_text, '(no diagnostic)') using errcode = '23514';
  end if;
  return res;
end $gate$;

revoke all on function mm_fixture_delivery.reconcile_or_fail(jsonb, jsonb, jsonb) from public;
grant execute on function mm_fixture_delivery.reconcile_or_fail(jsonb, jsonb, jsonb) to mm_display_materializer;

-- Minimal read the contract already needs: the materializer can read predictions, lean_picks and
-- daily_slips, but not predictions_retired. Scope to fxid only, and one read policy.
grant select(fxid) on public.predictions_retired to mm_display_materializer;
create policy mm_reconcile_retired_read on public.predictions_retired
 for select to mm_display_materializer using (true);

-- Least privilege, asserted rather than assumed: one column, no table-level SELECT, every other
-- column still denied, one SELECT-only policy for exactly this role.
do $lp$
declare c record;
begin
  if not has_column_privilege('mm_display_materializer','public.predictions_retired','fxid','SELECT') then
    raise exception 'predictions_retired fxid read was not granted';
  end if;
  if has_table_privilege('mm_display_materializer','public.predictions_retired','SELECT') then
    raise exception 'predictions_retired read is wider than one column';
  end if;
  for c in select a.attname from pg_attribute a
            where a.attrelid = 'public.predictions_retired'::regclass
              and a.attnum > 0 and not a.attisdropped and a.attname <> 'fxid' loop
    if has_column_privilege('mm_display_materializer','public.predictions_retired',c.attname,'SELECT') then
      raise exception 'predictions_retired column % is readable but must not be', c.attname;
    end if;
  end loop;
  if not exists(select 1 from pg_policies
                 where schemaname='public' and tablename='predictions_retired'
                   and policyname='mm_reconcile_retired_read' and cmd='SELECT'
                   and roles = array['mm_display_materializer']::name[]) then
    raise exception 'mm_reconcile_retired_read is not one SELECT policy for mm_display_materializer';
  end if;
end $lp$;

-- ---------------------------------------------------------------------------------------------
-- Insert the gate into mm_fixture_delivery.materialize() by one exact-once replacement of the
-- verbatim prior projection line (copied from backend/fixture-delivery/PROPOSAL-up.sql). The call
-- runs after the card projection, the prediction inventory check and the 1500-card bound, and before
-- the shared records are read and the edition is assembled, so the pruned board is what payload_valid
-- sees and what the edition stores. The Lean and odds releases edit the edition-assembly line and the
-- payload schema, not this anchor, so their projections are preserved in place.
--
-- Reference collection is bounded by this board: issued rows are read only for the board's own fxids.
-- Slip-leg collection is deliberately NOT bounded by the seven-day presentation window. It reads
-- public.daily_slips for every day, keeps only the legs that name one of this board's fxids, and
-- skips the historical scan when there are no board fxids. The presentation window and the
-- issuance-reference window are two different things and must not be conflated: a slip issued eight
-- days ago still issued that fixture, and letting the presentation window decide whether an issuance
-- reference exists quarantines an issued row. The seven-day `slips` projection inside materialize()
-- is untouched — it still builds the published payload and the card member set exactly as before.
-- Every historical reference that could make a board row "issued" is found, because the lookup is by
-- fxid across the whole table, including predictions_retired and slips of any age.
--
-- Strict validation is preserved, not loosened: each collected slip object carries only the legs that
-- matched a board fxid, and every one of those legs has a numeric fxid by construction, so the
-- reconcile_board() inventory validator still sees well-formed legs and still fails closed on a
-- malformed inventory. No leg is synthesised, no leg is dropped from a published payload, and no
-- table is written.
-- ---------------------------------------------------------------------------------------------
do $do$
declare def text; cnt int;
 anchor constant text=$a$select jsonb_build_object('key',key,'payload',payload,'build',build,'computed_at',computed_at) into rec_engine from public.shared_records where key='engine';$a$;
 inserted constant text=$i$
 declare issued jsonb;fxids bigint[];reconciled jsonb;
 begin
  select coalesce(array_agg(distinct (br->>'f')::bigint),'{}'::bigint[]) into fxids
    from jsonb_array_elements(case when jsonb_typeof(b)='object' then coalesce(b->'rows','[]'::jsonb) else '[]'::jsonb end) br;
  select jsonb_build_object(
   'authority',jsonb_build_object('format','matchmind-issued-inventory/1','role','mm_display_materializer'),
   'predictions',coalesce((select jsonb_agg(jsonb_build_object('fxid',p.fxid)) from public.predictions p where p.fxid=any(fxids)),'[]'::jsonb),
   'predictionsRetired',coalesce((select jsonb_agg(jsonb_build_object('fxid',p.fxid)) from public.predictions_retired p where p.fxid=any(fxids)),'[]'::jsonb),
   'leans',coalesce((select jsonb_agg(jsonb_build_object('fxid',l.fxid)) from public.lean_picks l where l.fxid=any(fxids)),'[]'::jsonb),
   'slips',case when cardinality(fxids)=0 then '[]'::jsonb else coalesce((
      select jsonb_agg(jsonb_build_object('legs',s.legs) order by s.c)
      from (
       select d.ctid as c,jsonb_agg(m.leg order by m.ord) as legs
       from public.daily_slips d
       cross join lateral jsonb_array_elements(
        case when jsonb_typeof(d.legs)='array' then d.legs else '[]'::jsonb end
       ) with ordinality as m(leg,ord)
       where case when jsonb_typeof(m.leg)='object'
                    and (m.leg->>'fxid') collate "C" ~ '^[0-9]+$'
                    and pg_input_is_valid(m.leg->>'fxid','bigint')
                  then (m.leg->>'fxid')::bigint=any(fxids)
                  else false end
       group by d.ctid
      ) s
     ),'[]'::jsonb) end) into issued;
  reconciled=mm_fixture_delivery.reconcile_or_fail(b,cards,issued);
  b=reconciled->'nextBoard';
 end;
 $i$;
begin
 def=pg_get_functiondef('mm_fixture_delivery.materialize()'::regprocedure);
 cnt=(length(def)-length(replace(def,anchor,'')))/length(anchor);
 if cnt<>1 then raise exception 'Expected exactly one board-to-edition projection, found %',cnt; end if;
 execute replace(def,anchor,inserted||anchor);
 if position('mm_fixture_delivery.reconcile_or_fail(b,cards,issued)' in pg_get_functiondef('mm_fixture_delivery.materialize()'::regprocedure))=0 then
  raise exception 'materialize() integration was not applied';
 end if;
 if (select proowner::regrole::text from pg_proc where oid='mm_fixture_delivery.materialize()'::regprocedure)<>'mm_display_materializer' then
  raise exception 'materialize owner changed';
 end if;
 if not (select prosecdef and provolatile='v' and coalesce(proconfig::text,'')='{search_path=pg_catalog}'
         from pg_proc where oid='mm_fixture_delivery.materialize()'::regprocedure) then
  raise exception 'materialize attributes changed';
 end if;
 if not mm_fixture_delivery.payload_valid('{"cards":[],"board":null,"records":{"engine":null,"clv":null},"slips":[]}'::jsonb) then
  raise exception 'payload_valid no longer admits an empty edition';
 end if;
end $do$;

commit;
