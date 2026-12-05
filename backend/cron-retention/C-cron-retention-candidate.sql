-- MatchMind storage implementation — C v2 candidate: bounded cron.job_run_details retention
-- Candidate only. Do not apply to any hosted project without explicit, stage-specific
-- reviewer authorization. This file is not an authorization to run hosted SQL.
--
-- Policy (unchanged from the reviewed C candidate):
--   * Only status = 'succeeded' rows whose start_time is older than 30 days.
--   * Rows named in mm_ops.cron_retention_hold are never eligible.
--   * command and return_message are never selected, returned or archived here.
--   * Deletion is by explicit primary-key batch, re-checked inside the transaction.
--   * Fail-closed: deletion is refused unless a verified archive-manifest row matches the
--     requested batch exactly. There is no token-only override.
--
-- v2 separation of duties (all roles NOLOGIN, NOINHERIT, NOSUPERUSER):
--   mm_ops_owner       owns the SECURITY DEFINER functions and is the only role holding
--                      the narrow SELECT/DELETE on cron.job_run_details. Not a login role.
--   mm_ops_archivist   INSERT archive manifests only. Cannot set verified/verified_at,
--                      cannot update, cannot delete.
--   mm_ops_verifier    UPDATE (verified, verified_at) on a manifest only. Cannot insert,
--                      cannot delete.
--   mm_ops_hold_admin  INSERT/DELETE incident holds only. No archive access.
--   mm_ops_operator    EXECUTE on the two functions only. No direct SELECT/DELETE on
--                      cron.job_run_details and no direct table access to mm_ops tables.
--
-- Archive verification is an OPERATOR ATTESTATION: mm_ops_verifier marks verified=true
-- after checking the exported archive's sha256 out of band. The database cannot prove the
-- archive content matches the manifest; it only enforces that a verified, correctly shaped
-- manifest exists for the exact batch. The hash must be computed and checked outside this
-- schema/function.
--
-- Expected table (production): cron.job_run_details(runid, start_time, end_time,
-- status, command, return_message). The function bodies touch only
-- runid/start_time/end_time/status.

begin;

-- Reserve the five package roles. Pre-existing roles must be inert, including
-- when upgrading from an earlier, fully removed installation.
do $preflight$
declare
  r record;
begin
  for r in select * from pg_catalog.pg_roles where rolname in
    ('mm_ops_owner','mm_ops_archivist','mm_ops_verifier','mm_ops_hold_admin','mm_ops_operator')
  loop
    if r.rolcanlogin or r.rolinherit or r.rolsuper or r.rolcreatedb or r.rolcreaterole
       or r.rolreplication or r.rolbypassrls or r.rolconfig is not null
       or exists(select from pg_catalog.pg_auth_members m where r.oid in (m.roleid,m.member))
       or exists(select from pg_catalog.pg_shdepend d where d.refclassid='pg_catalog.pg_authid'::regclass
                 and d.refobjid=r.oid)
    then raise exception 'Reserved retention role % already has privileges, settings or members',r.rolname; end if;
  end loop;
  if to_regprocedure('mm_ops.cron_retention_candidates(integer)') is not null
     or to_regprocedure('mm_ops.cron_retention_delete(bigint[])') is not null then
    raise exception 'Retention function already exists';
  end if;
end
$preflight$;

create schema if not exists mm_ops;

-- Named roles: least privilege, no login. Created only if absent.
do $roles$
begin
  if not exists (select 1 from pg_catalog.pg_roles where rolname = 'mm_ops_owner') then
    create role mm_ops_owner nologin noinherit nosuperuser nocreatedb nocreaterole noreplication nobypassrls;
  end if;
  if not exists (select 1 from pg_catalog.pg_roles where rolname = 'mm_ops_archivist') then
    create role mm_ops_archivist nologin noinherit nosuperuser nocreatedb nocreaterole noreplication nobypassrls;
  end if;
  if not exists (select 1 from pg_catalog.pg_roles where rolname = 'mm_ops_verifier') then
    create role mm_ops_verifier nologin noinherit nosuperuser nocreatedb nocreaterole noreplication nobypassrls;
  end if;
  if not exists (select 1 from pg_catalog.pg_roles where rolname = 'mm_ops_hold_admin') then
    create role mm_ops_hold_admin nologin noinherit nosuperuser nocreatedb nocreaterole noreplication nobypassrls;
  end if;
  if not exists (select 1 from pg_catalog.pg_roles where rolname = 'mm_ops_operator') then
    create role mm_ops_operator nologin noinherit nosuperuser nocreatedb nocreaterole noreplication nobypassrls;
  end if;
end
$roles$;

-- Incident holds: an operator adds a runid here to pin it out of every candidate set.
create table if not exists mm_ops.cron_retention_hold (
  runid   bigint primary key,
  reason  text not null,
  held_by text not null,
  held_at timestamptz not null default statement_timestamp()
);

-- Archive manifest: one row per exported batch. `runids` must equal the set requested by
-- cron_retention_delete; only a verified row authorizes deletion. Verification is an
-- operator attestation (see header); the archive_sha256 must be 64 lowercase hex chars.
-- `run_count` must equal the raw cardinality so a duplicate-laden manifest can be spotted
-- and rejected by the delete function.
create table if not exists mm_ops.cron_retention_archive (
  batch_id       bigint generated always as identity primary key,
  runids         bigint[] not null,
  run_count      integer  not null,
  archive_sha256 text     not null,
  verified       boolean  not null default false,
  verified_at    timestamptz,
  archived_at    timestamptz not null default statement_timestamp(),
  constraint cron_retention_archive_count_chk check (run_count = cardinality(runids)),
  constraint cron_retention_archive_sha_chk   check (length(archive_sha256) = 64)
);

-- Candidate list. Exactly four columns; ordered by runid; bounded by max_rows.
-- Never selects command or return_message. SECURITY DEFINER so the operator can list
-- candidates without any direct privilege on cron.job_run_details.
create or replace function mm_ops.cron_retention_candidates(max_rows integer default 1000)
returns table (runid bigint, start_time timestamptz, end_time timestamptz, status text)
language sql
stable
security definer
set search_path = pg_catalog
as $fn$
  select r.runid, r.start_time, r.end_time, r.status
  from cron.job_run_details r
  where r.status = 'succeeded'
    and r.start_time < statement_timestamp() - interval '30 days'
    and not exists (
      select 1 from mm_ops.cron_retention_hold h where h.runid = r.runid
    )
  order by r.runid
  limit least(greatest(coalesce(max_rows, 1000), 1), 1000)
$fn$;

-- Delete an explicit batch. SECURITY DEFINER, owned by mm_ops_owner (the only role with
-- SELECT/DELETE on cron.job_run_details). Recomputes eligibility and holds atomically,
-- deletes exactly the normalised batch, and raises (rolling the whole statement back) if
-- the affected row count differs from the de-duplicated batch cardinality.
--
-- Candidate listing and deletion are capped at 1,000 runids per operation.
-- The historical hard ceiling retains its original input-error diagnostic.
--
-- Input rules:
--   * NULL array or empty array   -> rejected.
--   * Any NULL element            -> rejected.
--   * Duplicate ids               -> de-duplicated; affected rows must equal the
--                                    de-duplicated cardinality.
-- Manifest rules (any failure -> reject, nothing deleted):
--   * must be verified = true;
--   * archive_sha256 must match ^[0-9a-f]{64}$;
--   * runid set must exactly equal the normalised batch (subset and superset rejected);
--   * manifest must contain no duplicate runids;
--   * run_count must equal the normalised cardinality.
--
-- Concurrency: an advisory transaction lock serialises concurrent deletes; a SHARE lock on
-- the hold table makes a concurrent hold insertion either commit first (so the row is seen
-- as held and the delete raises) or wait until the delete finishes. A held row is never
-- deleted.
create or replace function mm_ops.cron_retention_delete(p_runids bigint[])
returns integer
language plpgsql
security definer
set search_path = pg_catalog
as $fn$
declare
  v_ids      bigint[];
  v_bad      bigint[];
  v_deleted  integer;
  v_expected integer;
begin
  if p_runids is null or cardinality(p_runids) = 0 then
    raise exception 'cron_retention_delete: no runids supplied' using errcode = '22023';
  end if;

  -- Bound the raw input before normalization, locking, or archive access.
  if cardinality(p_runids) > 100000 then
    raise exception 'cron_retention_delete: batch size exceeds maximum 100000' using errcode = '22023';
  end if;
  if cardinality(p_runids) > 1000 then
    raise exception 'cron_retention_delete: operational batch limit is 1000' using errcode = '22023';
  end if;

  if exists (select 1 from unnest(p_runids) as u(x) where u.x is null) then
    raise exception 'cron_retention_delete: NULL runid not permitted' using errcode = '22023';
  end if;

  select array_agg(distinct x order by x) into v_ids from unnest(p_runids) as u(x);
  v_expected := coalesce(cardinality(v_ids), 0);
  if v_expected = 0 then
    raise exception 'cron_retention_delete: no runids supplied' using errcode = '22023';
  end if;

  -- Serialise concurrent deletes so they cannot double-delete an overlapping batch.
  perform pg_catalog.pg_advisory_xact_lock(8102026120402::bigint);

  -- Coordinate with concurrent hold insertions: SHARE conflicts with ROW EXCLUSIVE.
  lock table mm_ops.cron_retention_hold in share mode;

  -- Fail-closed guard: a verified manifest whose runid set exactly equals the normalised
  -- batch, with a 64-hex sha and no duplicate runids.
  if not exists (
       select 1
       from mm_ops.cron_retention_archive a
       where a.verified and a.verified_at is not null
         and a.archive_sha256 ~ '^[0-9a-f]{64}$'
         and cardinality(a.runids) = v_expected
         and a.run_count = v_expected
         and a.runids @> v_ids
         and v_ids @> a.runids
         and cardinality(a.runids) = (select count(distinct e) from unnest(a.runids) as u2(e))
     )
  then
    raise exception 'cron_retention_delete: archive manifest prerequisite missing'
      using errcode = '42501';
  end if;

  -- Re-check every requested id against the live table and holds.
  select array_agg(x order by x) into v_bad
  from unnest(v_ids) as u(x)
  where not exists (
    select 1
    from cron.job_run_details r
    where r.runid = u.x
      and r.status = 'succeeded'
      and r.start_time < statement_timestamp() - interval '30 days'
      and not exists (
        select 1 from mm_ops.cron_retention_hold h where h.runid = u.x
      )
  );

  if v_bad is not null and cardinality(v_bad) > 0 then
    raise exception 'cron_retention_delete: % requested runid(s) not eligible or held: %',
      cardinality(v_bad), v_bad
      using errcode = '22023';
  end if;

  delete from cron.job_run_details r
  using unnest(v_ids) as e(runid)
  where r.runid = e.runid
    and r.status = 'succeeded'
    and r.start_time < statement_timestamp() - interval '30 days'
    and not exists (
      select 1 from mm_ops.cron_retention_hold h where h.runid = r.runid
    );

  get diagnostics v_deleted = row_count;

  -- Exact affected-row equality: a shortfall means a concurrent change slipped in; roll
  -- everything back rather than delete a partial batch.
  if v_deleted <> v_expected then
    raise exception 'cron_retention_delete: affected row count % does not equal batch cardinality %; rolling back',
      v_deleted, v_expected
      using errcode = '21000';
  end if;

  return v_deleted;
end
$fn$;

-- Dedicated owner for the SECURITY DEFINER functions.
alter function mm_ops.cron_retention_candidates(integer) owner to mm_ops_owner;
alter function mm_ops.cron_retention_delete(bigint[])       owner to mm_ops_owner;

-- Restrict the package objects even when the installer has permissive default
-- ACLs. Leave other objects and existing schema USAGE grants intact.
do $acl$
declare
  grantee text;
  archive_sequence regclass := pg_get_serial_sequence('mm_ops.cron_retention_archive','batch_id')::regclass;
begin
  for grantee in select 'PUBLIC' union all select quote_ident(rolname) from pg_catalog.pg_roles
    where rolname in ('anon','authenticated','service_role')
  loop
    execute format('revoke all on mm_ops.cron_retention_archive, mm_ops.cron_retention_hold from %s',grantee);
    execute format('revoke all (batch_id,runids,run_count,archive_sha256,verified,verified_at,archived_at) on mm_ops.cron_retention_archive from %s',grantee);
    execute format('revoke all (runid,reason,held_by,held_at) on mm_ops.cron_retention_hold from %s',grantee);
    execute format('revoke all on sequence %s from %s',archive_sequence,grantee);
    execute format('revoke all on function mm_ops.cron_retention_candidates(integer),mm_ops.cron_retention_delete(bigint[]) from %s',grantee);
  end loop;
  execute format('grant usage, select on sequence %s to mm_ops_archivist',archive_sequence);
end
$acl$;

-- Other default grants or a reused evidence table owned by another role
-- cannot be silently accepted. Refuse the installation without altering
-- unrelated objects or outside roles' ACLs.
do $authority$
declare
  rel regclass;
  fn regprocedure;
  who text;
begin
  foreach rel in array array['mm_ops.cron_retention_hold'::regclass,
                             'mm_ops.cron_retention_archive'::regclass,
                             pg_get_serial_sequence('mm_ops.cron_retention_archive','batch_id')::regclass]
  loop
    if exists(select from pg_catalog.pg_class c where c.oid=rel and c.relowner<>current_user::regrole)
       or exists(select from pg_catalog.pg_class c cross join lateral aclexplode(c.relacl) a
                 where c.oid=rel and a.grantee<>c.relowner and not
                   (c.relkind='S' and a.grantee='mm_ops_archivist'::regrole and a.privilege_type in ('USAGE','SELECT')))
       or exists(select from pg_catalog.pg_attribute t join pg_catalog.pg_class c on c.oid=t.attrelid
                 cross join lateral aclexplode(t.attacl) a where c.oid=rel and a.grantee<>c.relowner)
    then raise exception 'Unexpected retention evidence ownership or grant on %',rel; end if;
  end loop;
  foreach fn in array array['mm_ops.cron_retention_candidates(integer)'::regprocedure,
                            'mm_ops.cron_retention_delete(bigint[])'::regprocedure] loop
    if exists(select from pg_catalog.pg_proc p cross join lateral aclexplode(p.proacl) a
              where p.oid=fn and a.grantee<>p.proowner)
    then raise exception 'Unexpected retention execution grant on %',fn; end if;
  end loop;
  foreach who in array array['mm_ops_owner','mm_ops_archivist','mm_ops_verifier','mm_ops_hold_admin','mm_ops_operator'] loop
    if has_any_column_privilege(who,'cron.job_run_details','SELECT,INSERT,UPDATE,REFERENCES')
       or has_table_privilege(who,'cron.job_run_details','DELETE,TRUNCATE,TRIGGER')
       or has_schema_privilege(who,'mm_ops','CREATE')
    then raise exception 'Unexpected existing authority for retention role %',who; end if;
  end loop;
end
$authority$;

-- ---------------------------------------------------------------------------
-- Grants. The installer must itself hold the privileges it is granting; a
-- permission error here is a blocker, not a reason to weaken the model.
-- ---------------------------------------------------------------------------

-- Owner: the only role touching cron.job_run_details, and only SELECT/DELETE.
grant usage on schema mm_ops to mm_ops_owner;
grant usage on schema cron    to mm_ops_owner;
grant select (runid,start_time,end_time,status), delete on cron.job_run_details to mm_ops_owner;
grant select on mm_ops.cron_retention_hold    to mm_ops_owner;
-- UPDATE is granted ONLY so the SECURITY DEFINER function may take a SHARE lock on the
-- hold table (LOCK TABLE SHARE requires UPDATE/DELETE/TRUNCATE, not SELECT).
grant update on mm_ops.cron_retention_hold    to mm_ops_owner;
grant select on mm_ops.cron_retention_archive to mm_ops_owner;

-- Archivist: insert manifests only. Column-level INSERT excludes verified/verified_at so
-- an archivist cannot self-verify. No UPDATE, no DELETE.
grant usage on schema mm_ops to mm_ops_archivist;
grant insert (runids, run_count, archive_sha256, archived_at)
  on mm_ops.cron_retention_archive to mm_ops_archivist;

-- Verifier: mark a manifest verified. Column-level UPDATE excludes runids/run_count/hash.
-- No INSERT, no DELETE.
grant usage on schema mm_ops to mm_ops_verifier;
grant select on mm_ops.cron_retention_archive to mm_ops_verifier;
grant update (verified, verified_at)
  on mm_ops.cron_retention_archive to mm_ops_verifier;

-- Hold admin: incident holds only.
grant usage on schema mm_ops to mm_ops_hold_admin;
grant select, insert, delete on mm_ops.cron_retention_hold to mm_ops_hold_admin;

-- Operator: execute the two functions only. No table or cron privileges.
grant usage on schema mm_ops to mm_ops_operator;
grant execute on function mm_ops.cron_retention_candidates(integer) to mm_ops_operator;
grant execute on function mm_ops.cron_retention_delete(bigint[])    to mm_ops_operator;

commit;