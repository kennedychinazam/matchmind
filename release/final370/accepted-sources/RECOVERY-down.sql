-- LOCAL/STAGING ROLLBACK for RECOVERY-up.sql. NOT APPLIED ANYWHERE BY THIS REPOSITORY.
--
-- Drops exactly what RECOVERY-up.sql created and nothing else: the three public wrappers, the three
-- journal functions, the journal table and the schema. It does not touch mm_fixture_delivery,
-- public.fixtures, any existing grant, RLS policy, index or the reconciliation contract.
--
-- NO CASCADE. The preflight refuses if the schema holds any relation or function the up file did
-- not create, so an unexpected dependency is a blocker rather than something a cascade would
-- silently remove. The journal rows are dropped with the table; they are operational evidence, not
-- source data, and the up file's own retention already bounds them.
--
-- One transaction. Refuses if the schema is absent, so a double-run cannot silently succeed.

begin;

do $preflight$
declare unexpected text;
begin
  if to_regnamespace('mm_publication_ops') is null then
    raise exception 'RECOVERY-down.sql: mm_publication_ops is not installed';
  end if;
  if not exists (select 1 from pg_proc
      where oid = to_regprocedure('public.matchmind_publish_display_v1()')
        and prosrc = 'select mm_publication_ops.run_display()'
        and not prosecdef and provolatile = 'v'
        and proconfig = array['search_path=pg_catalog']) then
    raise exception 'RECOVERY-down.sql: unexpected display RPC definition';
  end if;
  select string_agg(c.relname, ', ' order by c.relname) into unexpected
    from pg_class c join pg_namespace n on n.oid = c.relnamespace
   where n.nspname = 'mm_publication_ops' and c.relkind in ('r','p','v','m','S','f')
     and c.relname <> 'attempts';
  if unexpected is not null then
    raise exception 'RECOVERY-down.sql: unexpected relation(s) in mm_publication_ops: %', unexpected;
  end if;
  select string_agg(p.proname, ', ' order by p.proname) into unexpected
    from pg_proc p join pg_namespace n on n.oid = p.pronamespace
   where n.nspname = 'mm_publication_ops'
     and p.proname not in ('begin_attempt','finish_attempt','run_display','status');
  if unexpected is not null then
    raise exception 'RECOVERY-down.sql: unexpected function(s) in mm_publication_ops: %', unexpected;
  end if;
end
$preflight$;

create or replace function public.matchmind_publish_display_v1()
returns jsonb language sql volatile security invoker set search_path = pg_catalog
as $fn$select mm_fixture_delivery.materialize()$fn$;

drop function mm_publication_ops.run_display();
drop function public.matchmind_publication_status_v1();
drop function public.matchmind_publication_begin_attempt(text);
drop function public.matchmind_publication_finish_attempt(uuid,text,text,text,uuid);
drop function mm_publication_ops.status();
drop function mm_publication_ops.begin_attempt(text);
drop function mm_publication_ops.finish_attempt(uuid,text,text,text,uuid);
drop table mm_publication_ops.attempts;
drop schema mm_publication_ops;

commit;
