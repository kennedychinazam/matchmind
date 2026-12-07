-- LOCAL/STAGING CANDIDATE. NOT APPLIED ANYWHERE BY THIS REPOSITORY. Not a hosted or production change.
--
-- Publication-attempt journal and boot-recovery semantics for the DISPLAY EDITION path.
--
-- SCOPE. This journal covers presentation materialisation only: mm_fixture_delivery.materialize(),
-- reached through public.matchmind_publish_display_v1(), which builds the display edition every
-- device reads. It does NOT cover prediction issuance, which is a separate path (the app's own
-- signed-in write to public.predictions). Do not conflate the two.
--
-- THE GAP. When materialize() raises, the whole transaction rolls back: no edition is written AND
-- no record of the attempt survives. The MM-08 review states the constraint exactly: "A failing
-- materialize transaction cannot durably journal itself." The app's boot read then raises P0002
-- 'Current presentation unavailable' with no way to tell "never published" from "the last
-- publication failed" from "the edition expired". The publisher robot's boot wait
-- (robot/publish.mjs:146-174) has no retry/backoff and reports a generic state dump.
--
-- WHAT THIS FILE ADDS, AND WHAT IT DOES NOT TOUCH.
--   * A new, isolated schema mm_publication_ops with one bounded journal table and three functions.
--   * The owning RPC uses an inner exception subtransaction for materialize(). A caught failure
--     rolls back the inner work; the outer transaction records the outcome and returns a safe code.
--   * run_display()    - holds the journal lock across actual materialisation and completion.
--   * begin_attempt()  - records a start, abandons a stale 'started' attempt (idempotent re-entry
--                        after a crash), refuses a concurrent start, and enforces retry backoff.
--   * finish_attempt() - records the outcome in a separate transaction. Idempotent. A 'succeeded'
--                        outcome must reference an edition that actually exists.
--   * status()         - private operator diagnostics: the edition state, the reason, and the last
--                        attempt's SQLSTATE and message. Granted to service_role only.
--   * public.matchmind_publication_status_v1() - the anon-readable bounded projection: state and
--                        reason only, never SQLSTATE, message, table names or stack detail.
--   * public.matchmind_publication_begin_attempt() / _finish_attempt() - the PostgREST boundary the
--                        outer caller uses.
--
-- The existing display RPC uses the runner. Schedulers must call that RPC and inspect its result.
-- This installation neither changes schedules nor runs prediction issuance.
--
-- NOT CHANGED, DELIBERATELY: no existing GRANT, RLS policy, index, or the accepted reconciliation
-- contract. The only grants below are on the new schema, table and functions.
--
-- LEASE. Split journal calls may leave isolated reservations. After 30 minutes they may be
-- reclaimed under the advisory lock. The actual display RPC holds that same lock through
-- materialisation and transaction completion, regardless of reservation age or statement timeout.
--
-- The journal is bounded: begin_attempt() deletes finished attempts older than 30 days. It stores
-- no payload, no provider row and no user data.
--
-- One transaction. Re-running is refused by the preflight; RECOVERY-down.sql drops the known
-- objects explicitly and refuses if anything unexpected is present.

begin;

do $preflight$
begin
  if to_regclass('mm_fixture_delivery.editions') is null then
    raise exception 'RECOVERY-up.sql requires mm_fixture_delivery.editions (PROPOSAL-up.sql)';
  end if;
  if to_regprocedure('mm_fixture_delivery.materialize()') is null then
    raise exception 'RECOVERY-up.sql requires mm_fixture_delivery.materialize()';
  end if;
  if to_regprocedure('mm_fixture_delivery.publisher_allowed()') is null then
    raise exception 'RECOVERY-up.sql requires mm_fixture_delivery.publisher_allowed()';
  end if;
  if to_regrole('mm_display_materializer') is null then
    raise exception 'RECOVERY-up.sql requires role mm_display_materializer';
  end if;
  if not exists (select 1 from pg_proc
      where oid = to_regprocedure('public.matchmind_publish_display_v1()')
        and prosrc = 'select mm_fixture_delivery.materialize()'
        and prolang = (select oid from pg_language where lanname = 'sql')
        and not prosecdef and provolatile = 'v'
        and proconfig = array['search_path=pg_catalog']
        and prorettype = 'jsonb'::regtype) then
    raise exception 'RECOVERY-up.sql: unexpected display RPC definition';
  end if;
  if to_regnamespace('mm_publication_ops') is not null then
    raise exception 'RECOVERY-up.sql is already installed';
  end if;
  if to_regprocedure('public.matchmind_publication_status_v1()') is not null
     or to_regprocedure('public.matchmind_publication_begin_attempt(text)') is not null
     or to_regprocedure('public.matchmind_publication_finish_attempt(uuid,text,text,text,uuid)') is not null then
    raise exception 'RECOVERY-up.sql: a public publication wrapper already exists';
  end if;
end
$preflight$;

create schema mm_publication_ops;
revoke all on schema mm_publication_ops from public, anon, authenticated;

-- The journal. One row per publication attempt. 'started' is the only non-terminal outcome; a
-- 'started' row older than the lease is abandoned by the next begin_attempt(), which is what makes
-- re-entry after a crash idempotent rather than a second concurrent attempt.
create table mm_publication_ops.attempts (
  attempt_id   uuid primary key default gen_random_uuid(),
  attempt_no   integer not null check (attempt_no > 0),
  kind         text not null check (kind in ('boot','display')),
  started_at   timestamptz not null default statement_timestamp(),
  finished_at  timestamptz,
  outcome      text not null default 'started'
               check (outcome in ('started','succeeded','failed','abandoned')),
  sqlstate     text check (sqlstate is null or sqlstate ~ '^[0-9A-Z]{5}$'),
  message      text check (message is null or length(message) <= 500),
  edition_id   uuid,
  next_retry_at timestamptz,
  check (outcome = 'started' or finished_at is not null),
  check (outcome <> 'failed' or sqlstate is not null),
  check (outcome <> 'succeeded' or edition_id is not null)
);
revoke all on table mm_publication_ops.attempts from public, anon, authenticated, service_role;
create index attempts_kind_no_idx on mm_publication_ops.attempts (kind, attempt_no desc);
-- At most one live attempt per kind. This is the hard single-flight guarantee; the advisory lock in
-- begin_attempt() serialises the check-then-insert so the unique violation is not the normal path.
create unique index attempts_one_started_idx on mm_publication_ops.attempts (kind) where outcome = 'started';

-- The materializer role owns the journal and the functions, so a SECURITY DEFINER function runs
-- with exactly the privileges the publication path already has. It is not a superuser and does not
-- bypass RLS.
grant create on schema mm_publication_ops to mm_display_materializer;
grant usage on schema mm_publication_ops to mm_display_materializer;
grant select, insert, update, delete on mm_publication_ops.attempts to mm_display_materializer;
-- The outer caller (the service role, or the enrolled publisher principal) needs USAGE on the
-- schema to reach begin_attempt()/finish_attempt(). It gets no table privilege: the functions are
-- SECURITY DEFINER and are the only way in.
grant usage on schema mm_publication_ops to authenticated, service_role;

-- begin_attempt: record a start, abandon a stale start, and decide whether a retry is allowed now.
-- The backoff schedule is 1, 2, 4, 8, 16, 30 minutes (capped). A refused retry writes no row, so a
-- caller that polls cannot inflate the attempt count.
create function mm_publication_ops.begin_attempt(p_kind text default 'display')
returns jsonb
language plpgsql volatile security definer set search_path = pg_catalog
as $fn$
declare
  v_now    timestamptz;
  v_lease  interval    := interval '30 minutes';
  v_last   mm_publication_ops.attempts%rowtype;
  v_no     integer;
  v_id     uuid;
  v_backoff interval;
begin
  if p_kind is null or p_kind not in ('boot','display') then
    raise exception 'Unsupported publication kind' using errcode = '22023';
  end if;
  if not (current_setting('role', true) = 'service_role' or mm_fixture_delivery.publisher_allowed()) then
    raise exception 'Scoped publisher required' using errcode = '42501';
  end if;

  -- Serialise the check-then-insert for this kind. Released when the caller's transaction ends.
  perform pg_advisory_xact_lock(hashtext('mm_publication_ops'), hashtext(p_kind));

  v_now := clock_timestamp();
  -- Reclaim expired reservations only while holding the same lock as run_display().
  update mm_publication_ops.attempts a
     set outcome = 'abandoned', finished_at = v_now
   where a.kind = p_kind and a.outcome = 'started' and a.started_at < v_now - v_lease;

  -- Bounded retention: finished attempts older than 30 days are deleted. A 'started' row is never
  -- deleted here; it is abandoned above.
  delete from mm_publication_ops.attempts a
   where a.kind = p_kind and a.outcome <> 'started' and a.started_at < v_now - interval '30 days';

  -- Single-flight: a non-stale 'started' attempt means another caller is publishing right now.
  if exists (select 1 from mm_publication_ops.attempts a
              where a.kind = p_kind and a.outcome = 'started') then
    return jsonb_build_object(
      'version', 'matchmind-publication-attempt/1',
      'attempt_id', null,
      'attempt_no', (select coalesce(max(a.attempt_no), 0) + 1 from mm_publication_ops.attempts a where a.kind = p_kind),
      'kind', p_kind,
      'allowed', false,
      'reason', 'IN_PROGRESS',
      'next_retry_at', null,
      'backoff_seconds', 0);
  end if;

  select * into v_last from mm_publication_ops.attempts
   where kind = p_kind order by attempt_no desc limit 1;
  v_no := coalesce(v_last.attempt_no, 0) + 1;

  -- Retry/backoff: the last attempt failed and its backoff has not elapsed. Refuse without writing.
  if v_last.outcome = 'failed' and v_last.next_retry_at is not null and v_now < v_last.next_retry_at then
    return jsonb_build_object(
      'version', 'matchmind-publication-attempt/1',
      'attempt_id', null,
      'attempt_no', v_no,
      'kind', p_kind,
      'allowed', false,
      'reason', 'BACKOFF',
      'next_retry_at', v_last.next_retry_at,
      'backoff_seconds', extract(epoch from (v_last.next_retry_at - v_now))::integer);
  end if;

  v_backoff := least(interval '30 minutes', (interval '1 minute') * power(2, least(v_no - 1, 5)));

  -- The unique partial index is the hard guarantee. The advisory lock above makes this the rare
  -- path, but a concurrent insert that slipped past the lock still cannot create a second live row.
  begin
    insert into mm_publication_ops.attempts (attempt_id, attempt_no, kind, started_at, outcome)
    values (gen_random_uuid(), v_no, p_kind, v_now, 'started')
    returning attempt_id into v_id;
  exception when unique_violation then
    return jsonb_build_object(
      'version', 'matchmind-publication-attempt/1',
      'attempt_id', null,
      'attempt_no', v_no,
      'kind', p_kind,
      'allowed', false,
      'reason', 'IN_PROGRESS',
      'next_retry_at', null,
      'backoff_seconds', 0);
  end;

  return jsonb_build_object(
    'version', 'matchmind-publication-attempt/1',
    'attempt_id', v_id,
    'attempt_no', v_no,
    'kind', p_kind,
    'allowed', true,
    'reason', null,
    'next_retry_at', null,
    'backoff_seconds', extract(epoch from v_backoff)::integer);
end
$fn$;
alter function mm_publication_ops.begin_attempt(text) owner to mm_display_materializer;
revoke all on function mm_publication_ops.begin_attempt(text) from public, anon, authenticated;
grant execute on function mm_publication_ops.begin_attempt(text) to authenticated, service_role;

-- finish_attempt: record the outcome in the caller's own transaction, after the failed materialize
-- statement has rolled back. Idempotent: a second finish of the same attempt is a no-op. A
-- 'succeeded' outcome must reference an edition that actually exists, so a caller cannot fabricate
-- one.
create function mm_publication_ops.finish_attempt(
  p_attempt_id uuid,
  p_outcome    text,
  p_sqlstate   text default null,
  p_message    text default null,
  p_edition_id uuid default null)
returns jsonb
language plpgsql volatile security definer set search_path = pg_catalog
as $fn$
declare
  v_now     timestamptz := clock_timestamp();
  v_row     mm_publication_ops.attempts%rowtype;
  v_backoff interval;
begin
  if not (current_setting('role', true) = 'service_role' or mm_fixture_delivery.publisher_allowed()) then
    raise exception 'Scoped publisher required' using errcode = '42501';
  end if;

  -- Idempotent re-entry is checked BEFORE the new outcome is validated: a second finish of an
  -- already-finished attempt is a no-op that reports the stored outcome, whatever the caller passed.
  select * into v_row from mm_publication_ops.attempts where attempt_id = p_attempt_id for update;
  if not found then
    raise exception 'Unknown publication attempt' using errcode = 'P0002';
  end if;
  if v_row.outcome <> 'started' then
    return jsonb_build_object(
      'version', 'matchmind-publication-attempt/1',
      'attempt_id', p_attempt_id,
      'outcome', v_row.outcome,
      'idempotent', true,
      'next_retry_at', v_row.next_retry_at);
  end if;

  if p_outcome is null or p_outcome not in ('succeeded', 'failed') then
    raise exception 'Unsupported attempt outcome' using errcode = '22023';
  end if;
  if p_outcome = 'failed' and (p_sqlstate is null or p_sqlstate !~ '^[0-9A-Z]{5}$') then
    raise exception 'A failed attempt requires a five-character SQLSTATE' using errcode = '22023';
  end if;
  if p_outcome = 'succeeded' then
    if p_edition_id is null then
      raise exception 'A succeeded attempt requires an edition id' using errcode = '22023';
    end if;
    if not exists (select 1 from mm_fixture_delivery.editions where edition_id = p_edition_id) then
      raise exception 'A succeeded attempt must reference a published edition' using errcode = '22023';
    end if;
  end if;

  if p_outcome = 'failed' then
    v_backoff := least(interval '30 minutes', (interval '1 minute') * power(2, least(v_row.attempt_no - 1, 5)));
    update mm_publication_ops.attempts
       set outcome = 'failed', finished_at = v_now,
           sqlstate = p_sqlstate, message = left(p_message, 500),
           next_retry_at = v_now + v_backoff
     where attempt_id = p_attempt_id;
  else
    update mm_publication_ops.attempts
       set outcome = 'succeeded', finished_at = v_now, edition_id = p_edition_id
     where attempt_id = p_attempt_id;
  end if;

  return jsonb_build_object(
    'version', 'matchmind-publication-attempt/1',
    'attempt_id', p_attempt_id,
    'outcome', p_outcome,
    'idempotent', false,
    'next_retry_at', case when p_outcome = 'failed' then v_now + v_backoff else null end);
end
$fn$;
alter function mm_publication_ops.finish_attempt(uuid,text,text,text,uuid) owner to mm_display_materializer;
revoke all on function mm_publication_ops.finish_attempt(uuid,text,text,text,uuid) from public, anon, authenticated;
grant execute on function mm_publication_ops.finish_attempt(uuid,text,text,text,uuid) to authenticated, service_role;

-- status: private operator diagnostics. state is derived from the editions table; reason names the
-- most recent event that explains a boot that did not complete. It returns the last display
-- attempt's SQLSTATE and message, so it is granted to service_role only, never to anon.
create function mm_publication_ops.status()
returns jsonb
language plpgsql stable security definer set search_path = pg_catalog
as $fn$
declare
  v_now    timestamptz := statement_timestamp();
  v_ed     mm_fixture_delivery.editions%rowtype;
  v_has_ed boolean := false;
  v_last   mm_publication_ops.attempts%rowtype;
  v_state  text;
  v_reason text;
begin
  select * into v_ed from mm_fixture_delivery.editions
   where as_of <= v_now and expires_at > v_now
   order by as_of desc, edition_id desc limit 1;
  v_has_ed := found;

  select * into v_last from mm_publication_ops.attempts
   where kind = 'display' order by attempt_no desc limit 1;

  if v_has_ed then
    v_state := 'current';
    v_reason := 'CURRENT_EDITION';
  elsif exists (select 1 from mm_fixture_delivery.editions) then
    v_state := 'expired';
    v_reason := 'LAST_EDITION_EXPIRED';
  else
    v_state := 'none';
    v_reason := 'NO_EDITION_PUBLISHED';
  end if;

  -- A failed or abandoned attempt is the most recent event, so it explains the boot better than
  -- the edition state alone. A success does not override an expired edition: the success is stale.
  if v_last.attempt_id is not null then
    if v_last.outcome = 'failed' then
      v_reason := 'LAST_ATTEMPT_FAILED';
    elsif v_last.outcome = 'abandoned' then
      v_reason := 'LAST_ATTEMPT_ABANDONED';
    end if;
  end if;

  return jsonb_build_object(
    'version', 'matchmind-publication-status/1',
    'state', v_state,
    'reason', v_reason,
    'current_edition_id', case when v_has_ed then v_ed.edition_id else null end,
    'current_as_of', case when v_has_ed then v_ed.as_of else null end,
    'current_expires_at', case when v_has_ed then v_ed.expires_at else null end,
    'last_attempt', case when v_last.attempt_id is null then null else jsonb_build_object(
      'attempt_no', v_last.attempt_no,
      'outcome', v_last.outcome,
      'started_at', v_last.started_at,
      'finished_at', v_last.finished_at,
      'sqlstate', v_last.sqlstate,
      'message', v_last.message,
      'edition_id', v_last.edition_id,
      'next_retry_at', v_last.next_retry_at) end);
end
$fn$;
alter function mm_publication_ops.status() owner to mm_display_materializer;
revoke all on function mm_publication_ops.status() from public, anon, authenticated;
grant execute on function mm_publication_ops.status() to service_role;

-- The anon-readable bounded projection. It strips last_attempt, so no SQLSTATE, message, table name
-- or stack detail can reach a public caller. Only the bounded reason vocabulary is exposed.
create function public.matchmind_publication_status_v1()
returns jsonb
language sql stable security definer set search_path = pg_catalog
as $fn$
  select jsonb_build_object(
    'version', s->>'version',
    'state', s->>'state',
    'reason', s->>'reason',
    'current_edition_id', s->'current_edition_id',
    'current_as_of', s->'current_as_of',
    'current_expires_at', s->'current_expires_at')
  from (select mm_publication_ops.status() as s) x
$fn$;
alter function public.matchmind_publication_status_v1() owner to mm_display_materializer;
revoke all on function public.matchmind_publication_status_v1() from public, anon, authenticated;
grant execute on function public.matchmind_publication_status_v1() to anon, authenticated, service_role;

-- The PostgREST boundary the outer caller uses. SECURITY DEFINER so the caller needs no USAGE on the
-- private schema. Not granted to anon: only the publisher principal or the service role may journal.
create function public.matchmind_publication_begin_attempt(p_kind text default 'display')
returns jsonb
language sql volatile security definer set search_path = pg_catalog
as $fn$select mm_publication_ops.begin_attempt(p_kind)$fn$;
alter function public.matchmind_publication_begin_attempt(text) owner to mm_display_materializer;
revoke all on function public.matchmind_publication_begin_attempt(text) from public, anon, authenticated;
grant execute on function public.matchmind_publication_begin_attempt(text) to authenticated, service_role;

create function public.matchmind_publication_finish_attempt(
  p_attempt_id uuid,
  p_outcome    text,
  p_sqlstate   text default null,
  p_message    text default null,
  p_edition_id uuid default null)
returns jsonb
language sql volatile security definer set search_path = pg_catalog
as $fn$select mm_publication_ops.finish_attempt(p_attempt_id, p_outcome, p_sqlstate, p_message, p_edition_id)$fn$;
alter function public.matchmind_publication_finish_attempt(uuid,text,text,text,uuid) owner to mm_display_materializer;
revoke all on function public.matchmind_publication_finish_attempt(uuid,text,text,text,uuid) from public, anon, authenticated;
grant execute on function public.matchmind_publication_finish_attempt(uuid,text,text,text,uuid) to authenticated, service_role;

-- Use the original RPC for both enrolled publishers and the scheduled display job.
-- The begin lock is acquired outside the exception block, so rollback of that block
-- cannot release it. Successful editions and their journal outcome commit together.
create function mm_publication_ops.run_display() returns jsonb
language plpgsql volatile security definer set search_path = pg_catalog
as $fn$
declare
  decision jsonb;
  edition jsonb;
  attempt uuid;
  failure_state text;
  failure_message text;
begin
  decision := mm_publication_ops.begin_attempt('display');
  if (decision->>'allowed')::boolean is distinct from true then
    return jsonb_build_object('status', 'deferred', 'reason', decision->>'reason');
  end if;
  attempt := (decision->>'attempt_id')::uuid;
  begin
    edition := mm_fixture_delivery.materialize();
    perform mm_publication_ops.finish_attempt(attempt, 'succeeded', null, null,
      (edition->>'edition_id')::uuid);
  exception when others then
    get stacked diagnostics failure_state = returned_sqlstate, failure_message = message_text;
    perform mm_publication_ops.finish_attempt(attempt, 'failed', failure_state, failure_message);
    return jsonb_build_object('status', 'failed', 'reason', 'LAST_ATTEMPT_FAILED');
  end;
  return edition;
end
$fn$;
alter function mm_publication_ops.run_display() owner to mm_display_materializer;
revoke all on function mm_publication_ops.run_display() from public, anon, authenticated;
grant execute on function mm_publication_ops.run_display() to authenticated, service_role;

create or replace function public.matchmind_publish_display_v1()
returns jsonb language sql volatile security invoker set search_path = pg_catalog
as $fn$select mm_publication_ops.run_display()$fn$;

commit;
