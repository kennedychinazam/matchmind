-- Temporary, narrowly scoped privileges for RECOVERY-up/down. Run by the non-superuser installer in the
-- SAME session immediately before RECOVERY, then RECOVERY-privileges-revoke.sql immediately after.
-- 1. SET+INHERIT membership of the installer in mm_display_materializer only (not mm_display_reader).
-- 2. CREATE on schema public for mm_display_materializer only (needed by ALTER FUNCTION public.* OWNER).
grant mm_display_materializer to current_user with inherit true, set true;
grant create on schema public to mm_display_materializer;
