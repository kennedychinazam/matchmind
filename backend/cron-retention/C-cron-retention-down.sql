-- MatchMind storage implementation — C v2 candidate down script.
-- Candidate only. Removes the functions and role grants introduced by
-- C-cron-retention-candidate.sql WITHOUT dropping evidence tables.
--
-- Evidence survives rollback: mm_ops.cron_retention_hold and mm_ops.cron_retention_archive
-- are intentionally NOT dropped and their rows are preserved. Both evidence tables and their schema remain.
--
-- It does not restore deleted cron rows and does not drop cron.job_run_details: deletion
-- of application data is irreversible and is governed by the separate archive contract.

begin;

-- Revoke the grant set created by installation. Evidence stays in place.
revoke usage on schema mm_ops from mm_ops_owner,mm_ops_archivist,mm_ops_verifier,mm_ops_hold_admin,mm_ops_operator;
revoke usage on schema cron from mm_ops_owner;
revoke select (runid,start_time,end_time,status), delete on cron.job_run_details from mm_ops_owner;
revoke select, update on mm_ops.cron_retention_hold from mm_ops_owner;
revoke select, insert, delete on mm_ops.cron_retention_hold from mm_ops_hold_admin;
revoke select on mm_ops.cron_retention_archive from mm_ops_owner,mm_ops_verifier;
revoke insert (runids,run_count,archive_sha256,archived_at) on mm_ops.cron_retention_archive from mm_ops_archivist;
revoke update (verified,verified_at) on mm_ops.cron_retention_archive from mm_ops_verifier;
do $sequence$
begin
  execute format('revoke usage, select on sequence %s from mm_ops_archivist',
                 pg_get_serial_sequence('mm_ops.cron_retention_archive','batch_id')::regclass);
end
$sequence$;

-- 2. Drop the functions with explicit signatures (no CASCADE).
drop function if exists mm_ops.cron_retention_delete(bigint[]);
drop function if exists mm_ops.cron_retention_candidates(integer);

-- Retain the schema and both evidence tables across rollback.
commit;
