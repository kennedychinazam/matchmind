-- CANDIDATE ONLY — NOT APPLIED. Separate, explicitly authorized staging identity binding.
-- STAGING ONLY: owner-confirmed project reference rdcbnvfnxenrpnnwxszs.
--
-- WHAT THIS SCRIPT IS NOT:
--   * It is NOT identity verification. Independent remote verification is a prerequisite that must
--     already be complete before this script runs. That verification must
--     establish, from outside this database, that the connected host is project
--     rdcbnvfnxenrpnnwxszs. This script cannot and does not do that.
--   * It is NOT proof by GUC. The evidence SHA-256 GUC is a caller-declared reference to an
--     out-of-band verification artifact. Setting it, like setting mm.staging_project_ref, proves
--     nothing about the server this session reached. It is recorded so the accepted retention
--     candidate can require a durable binding row.
--
-- WHAT IT DOES:
--   Records exactly one binding row: project_ref, verification_method='independent-remote', the
--   supplied evidence SHA-256 (64 lowercase hex), who verified, and when. It refuses unless the
--   structural staging markers exist, the configuration is present and enabled, exactly five QA
--   backup rows are verified, and no conflicting binding has already been recorded.
--
-- Required session GUCs:
--   mm.staging_identity_evidence_sha256  SHA-256 of the independent remote verification evidence.
--   mm.staging_identity_verified_by      Identity of the human or system that performed it.
--
-- Explicit reviewer authorization is required before running this against a hosted staging
-- database. Run inside one transaction.

begin;

do $bind$
declare
  sha text := current_setting('mm.staging_identity_evidence_sha256', true);
  verifier text := current_setting('mm.staging_identity_verified_by', true);
  cfg_rows int;
  verified_rows int;
  existing int;
begin
  if to_regclass('mm_preview_mirror.configuration') is null
     or to_regclass('mm_preview_mirror.qa_backup') is null
     or to_regclass('mm_preview_mirror.editions') is null
     or to_regclass('mm_fixture_delivery.editions') is null then
    raise exception 'BINDING_REFUSED: isolated preview markers absent';
  end if;

  if sha is null or sha !~ '^[0-9a-f]{64}$' then
    raise exception 'BINDING_REFUSED: evidence SHA-256 required via mm.staging_identity_evidence_sha256 (64 lowercase hex)';
  end if;
  if verifier is null or btrim(verifier) = '' then
    raise exception 'BINDING_REFUSED: verifier required via mm.staging_identity_verified_by';
  end if;

  if to_regnamespace('mm_preview_mirror') is null then
    raise exception 'BINDING_REFUSED: isolated preview schema absent';
  end if;
  execute $ddl$create table if not exists mm_preview_mirror.identity_binding(
    project_ref text primary key,
    verification_method text not null,
    evidence_sha256 text not null check(length(evidence_sha256)=64),
    verified_by text not null,
    verified_at timestamptz not null)$ddl$;
  -- The binding is an administrative record, not an application surface.
  execute 'revoke all on mm_preview_mirror.identity_binding from public,anon,authenticated,service_role';

  select count(*) into cfg_rows from mm_preview_mirror.configuration;
  if cfg_rows <> 1 then
    raise exception 'BINDING_REFUSED: configuration must hold exactly one row, found %', cfg_rows;
  end if;
  if (select enabled from mm_preview_mirror.configuration) is not true then
    raise exception 'BINDING_REFUSED: mirror is disabled or configuration is NULL';
  end if;

  select count(*) into verified_rows from mm_preview_mirror.qa_backup where verified;
  if verified_rows <> 5 then
    raise exception 'BINDING_REFUSED: verified QA backup set is not five, found %', verified_rows;
  end if;

  select count(*) into existing from mm_preview_mirror.identity_binding;
  if existing > 0 then
    if exists (select 1 from mm_preview_mirror.identity_binding
               where project_ref = 'rdcbnvfnxenrpnnwxszs'
                 and verification_method = 'independent-remote'
                 and evidence_sha256 = sha) then
      raise notice 'BINDING_NOOP: identical binding already recorded';
      return;
    end if;
    raise exception 'BINDING_REFUSED: a binding already exists with different evidence; explicit re-verification and separate authorization are required';
  end if;

  insert into mm_preview_mirror.identity_binding
    (project_ref, verification_method, evidence_sha256, verified_by, verified_at)
  values
    ('rdcbnvfnxenrpnnwxszs', 'independent-remote', sha, verifier, statement_timestamp());
end
$bind$;

commit;
