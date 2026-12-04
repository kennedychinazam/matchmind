-- CANDIDATE ONLY — NOT APPLIED. Rollback for A-staging-edition-retention-up-v2.sql.
-- STAGING ONLY: rdcbnvfnxenrpnnwxszs.
--
-- Removes the prune block and restores the exact original insert statement. It does NOT recreate
-- deleted editions; data rollback requires the archive, not this script. That limitation is tested.
--
-- The identity binding is intentionally preserved: it is an out-of-band verification record, not
-- part of the publish() mutation. Rolling back the retention behaviour must not erase the record
-- that says which hosted project was verified. The guard still requires it, fail-closed, with the
-- same NULL-safe configuration test as the up script.

begin;

do $guard$
declare
  cfg_rows int;
  verified_rows int;
  bind_rows int;
  bind_ok boolean;
  ref text := current_setting('mm.staging_project_ref', true);
begin
  if to_regclass('mm_preview_mirror.configuration') is null
     or to_regclass('mm_preview_mirror.qa_backup') is null
     or to_regclass('mm_preview_mirror.editions') is null
     or to_regclass('mm_preview_mirror.identity_binding') is null
     or to_regclass('mm_fixture_delivery.editions') is null then
    raise exception 'STAGING_IDENTITY_REFUSED: isolated preview markers absent';
  end if;

  select count(*) into cfg_rows from mm_preview_mirror.configuration;
  if cfg_rows <> 1 then
    raise exception 'STAGING_IDENTITY_REFUSED: configuration must hold exactly one row, found %', cfg_rows;
  end if;
  if (select enabled from mm_preview_mirror.configuration) is not true then
    raise exception 'STAGING_IDENTITY_REFUSED: mirror is disabled or configuration is NULL';
  end if;

  select count(*) into verified_rows from mm_preview_mirror.qa_backup where verified;
  if verified_rows <> 5 then
    raise exception 'STAGING_IDENTITY_REFUSED: verified QA backup set is not five, found %', verified_rows;
  end if;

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

  if ref is not null and ref <> 'rdcbnvfnxenrpnnwxszs' then
    raise exception 'STAGING_IDENTITY_REFUSED: project reference % is not staging', ref;
  end if;
end
$guard$;

do $do$
declare
  def text;
  installed text;
  original text;
  cnt int;
  cfg_before text;
  owner_before text;
begin
  def := pg_get_functiondef('mm_preview_mirror.publish(jsonb)'::regprocedure);
  owner_before := (select proowner::regrole::text from pg_proc
                   where oid = 'mm_preview_mirror.publish(jsonb)'::regprocedure);
  cfg_before := (select proconfig::text from pg_proc
                 where oid = 'mm_preview_mirror.publish(jsonb)'::regprocedure);

  if position('delete from mm_preview_mirror.editions' in lower(def)) = 0 then
    raise exception 'NOT_INSTALLED: retention prune absent; nothing to roll back';
  end if;

  installed := $a$insert into mm_preview_mirror.editions(payload,manifest) values(p,document-'payload_text') returning edition_id,as_of into eid,stamp;
 delete from mm_preview_mirror.editions e where e.edition_id<>eid and e.as_of<stamp-interval '30 minutes'
  and e.edition_id not in(select x.edition_id from mm_preview_mirror.editions x order by x.as_of desc,x.edition_id desc limit 3);$a$;
  original := $b$insert into mm_preview_mirror.editions(payload,manifest) values(p,document-'payload_text') returning edition_id,as_of into eid,stamp;$b$;

  cnt := (length(def) - length(replace(def, installed, ''))) / length(installed);
  if cnt <> 1 then
    raise exception 'ANCHOR_MISMATCH: expected exactly one installed prune block, found %. Aborting without change.', cnt;
  end if;

  execute replace(def, installed, original);

  if (select proconfig::text from pg_proc
      where oid = 'mm_preview_mirror.publish(jsonb)'::regprocedure) is distinct from cfg_before then
    raise exception 'POST_CONDITION_FAILED: publish() configuration changed';
  end if;
  if (select proowner::regrole::text from pg_proc
      where oid = 'mm_preview_mirror.publish(jsonb)'::regprocedure) is distinct from owner_before then
    raise exception 'POST_CONDITION_FAILED: publish() owner changed';
  end if;
  if (select count(*) from pg_proc
      where oid = 'mm_preview_mirror.publish(jsonb)'::regprocedure
        and prosecdef
        and position('delete from mm_preview_mirror.editions' in lower(prosrc)) = 0) <> 1 then
    raise exception 'POST_CONDITION_FAILED: prune still present, function not SECURITY DEFINER, or function missing';
  end if;
end
$do$;

commit;
