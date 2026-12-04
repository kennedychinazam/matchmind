-- CANDIDATE ONLY — NOT APPLIED. Isolated implementation deliverable (v2).
-- STAGING ONLY: owner-confirmed project reference rdcbnvfnxenrpnnwxszs.
--
-- Corrections over A-staging-edition-retention-up.sql:
--   1. Staging identity now requires an explicit, out-of-band binding row in
--      mm_preview_mirror.identity_binding. That row is a verification artifact recorded by an
--      independently authorized remote verification. It is NOT created by, and cannot be proven
--      by, a session GUC: mm.staging_project_ref is only an optional consistency check. A caller
--      that sets the GUC to the expected value proves nothing about where this database lives.
--   2. NULL fail-closed: configuration.enabled is tested with "is not true", so a NULL
--      configuration is rejected instead of silently passing a boolean test.
--   3. Exactly five verified QA backup rows are required. Six verified rows are rejected.
--
-- Retained from the prior accepted candidate:
--   * The insert anchor survives a second application, so the ALREADY_INSTALLED check runs
--     before the anchor count.
--   * The staging guard does not rely on current_database(), which two environments can share.
--   * Rule applied (identical to production mm_fixture_delivery.materialize(),
--     backend/fixture-delivery/PROPOSAL-up.sql:446-452): keep the newest three editions plus
--     anything published in the last 30 minutes; delete the rest. Rows are deleted whole.
--
-- Prerequisites:
--   * Independent remote verification of the hosted identity has ALREADY happened. Its evidence
--     SHA-256 was recorded by A-staging-identity-bind.sql. Running that script is not verification.
--   * PREFLIGHT section H confirms mm_preview_mirror.editions rows/bytes, and an exported,
--     hash-verified copy exists for any row that is not regenerable from production.
--   * Explicit reviewer authorization for a hosted staging mutation.
--   * Run inside one transaction; the function change and its post-condition commit together.

begin;

-- Create the binding store if the schema exists; the guard below requires its row.
do $pre$
begin
  if to_regnamespace('mm_preview_mirror') is not null then
    execute $ddl$create table if not exists mm_preview_mirror.identity_binding(
      project_ref text primary key,
      verification_method text not null,
      evidence_sha256 text not null check(length(evidence_sha256)=64),
      verified_by text not null,
      verified_at timestamptz not null)$ddl$;
    -- The binding is an administrative record, never an application surface.
    execute 'revoke all on mm_preview_mirror.identity_binding from public,anon,authenticated,service_role';
  end if;
end
$pre$;

-- Fail-closed identity guard. No current_database() shortcut and no GUC-as-proof.
do $guard$
declare
  cfg_rows int;
  verified_rows int;
  bind_rows int;
  bind_ok boolean;
  bind_cols int;
  ref text := current_setting('mm.staging_project_ref', true);
begin
  if to_regclass('mm_preview_mirror.configuration') is null
     or to_regclass('mm_preview_mirror.qa_backup') is null
     or to_regclass('mm_preview_mirror.editions') is null
     or to_regclass('mm_preview_mirror.identity_binding') is null
     or to_regclass('mm_fixture_delivery.editions') is null then
    raise exception 'STAGING_IDENTITY_REFUSED: isolated preview markers absent';
  end if;

  select count(*) into bind_cols
  from information_schema.columns
  where table_schema = 'mm_preview_mirror' and table_name = 'identity_binding'
    and column_name in ('project_ref','verification_method','evidence_sha256','verified_by','verified_at');
  if bind_cols <> 5 then
    raise exception 'STAGING_IDENTITY_REFUSED: identity_binding table is malformed (found % columns)', bind_cols;
  end if;

  select count(*) into cfg_rows from mm_preview_mirror.configuration;
  if cfg_rows <> 1 then
    raise exception 'STAGING_IDENTITY_REFUSED: configuration must hold exactly one row, found %', cfg_rows;
  end if;
  -- is not true: NULL configuration is rejected, never treated as enabled.
  if (select enabled from mm_preview_mirror.configuration) is not true then
    raise exception 'STAGING_IDENTITY_REFUSED: mirror is disabled or configuration is NULL';
  end if;

  select count(*) into verified_rows from mm_preview_mirror.qa_backup where verified;
  if verified_rows <> 5 then
    raise exception 'STAGING_IDENTITY_REFUSED: verified QA backup set is not five, found %', verified_rows;
  end if;

  -- The binding row is the enforced identity artifact. It must be exactly one row and must be the
  -- independent-remote verification of the owner-confirmed staging project. bool_and over zero
  -- rows is NULL; the explicit "is not true" keeps that fail-closed.
  select count(*),
         bool_and(project_ref = 'rdcbnvfnxenrpnnwxszs' and verification_method = 'independent-remote')
    into bind_rows, bind_ok
  from mm_preview_mirror.identity_binding;
  if bind_rows <> 1 then
    raise exception 'STAGING_IDENTITY_REFUSED: identity binding must hold exactly one row, found %', bind_rows;
  end if;
  if bind_ok is not true then
    raise exception 'STAGING_IDENTITY_REFUSED: identity binding is not independent-remote rdcbnvfnxenrpnnwxszs';
  end if;

  -- Optional, narrowing consistency check only. Absence is allowed. This GUC is caller-supplied
  -- text; it cannot prove hosted identity and is not evidence. The binding row above is the guard.
  if ref is not null and ref <> 'rdcbnvfnxenrpnnwxszs' then
    raise exception 'STAGING_IDENTITY_REFUSED: project reference % is not staging', ref;
  end if;
end
$guard$;

do $do$
declare
  def text;
  anchor text;
  replacement text;
  cnt int;
  owner_before text;
  cfg_before text;
begin
  def := pg_get_functiondef('mm_preview_mirror.publish(jsonb)'::regprocedure);
  owner_before := (select proowner::regrole::text from pg_proc
                   where oid = 'mm_preview_mirror.publish(jsonb)'::regprocedure);
  cfg_before := (select proconfig::text from pg_proc
                 where oid = 'mm_preview_mirror.publish(jsonb)'::regprocedure);

  -- REFUSE A SECOND APPLICATION. The insert line survives inside the replacement, so this check
  -- must come first; the anchor count alone would pass and append another prune.
  if position('delete from mm_preview_mirror.editions' in lower(def)) > 0 then
    raise exception 'ALREADY_INSTALLED: retention prune already present; refusing second application';
  end if;

  anchor := $a$insert into mm_preview_mirror.editions(payload,manifest) values(p,document-'payload_text') returning edition_id,as_of into eid,stamp;$a$;
  replacement := $r$insert into mm_preview_mirror.editions(payload,manifest) values(p,document-'payload_text') returning edition_id,as_of into eid,stamp;
 delete from mm_preview_mirror.editions e where e.edition_id<>eid and e.as_of<stamp-interval '30 minutes'
  and e.edition_id not in(select x.edition_id from mm_preview_mirror.editions x order by x.as_of desc,x.edition_id desc limit 3);$r$;

  cnt := (length(def) - length(replace(def, anchor, ''))) / length(anchor);
  if cnt <> 1 then
    raise exception 'ANCHOR_MISMATCH: expected exactly one publish insert, found %. Aborting without change.', cnt;
  end if;

  execute replace(def, anchor, replacement);

  -- Post-condition: same owner and configuration, SECURITY DEFINER intact, prune installed once.
  if (select proowner::regrole::text from pg_proc
      where oid = 'mm_preview_mirror.publish(jsonb)'::regprocedure) is distinct from owner_before then
    raise exception 'POST_CONDITION_FAILED: publish() owner changed';
  end if;
  if (select proconfig::text from pg_proc
      where oid = 'mm_preview_mirror.publish(jsonb)'::regprocedure) is distinct from cfg_before then
    raise exception 'POST_CONDITION_FAILED: publish() configuration changed';
  end if;
  if (select count(*) from pg_proc
      where oid = 'mm_preview_mirror.publish(jsonb)'::regprocedure
        and prosecdef
        and position('delete from mm_preview_mirror.editions' in lower(prosrc)) > 0) <> 1 then
    raise exception 'POST_CONDITION_FAILED: publish() missing, not SECURITY DEFINER, or prune not installed';
  end if;
end
$do$;

commit;
