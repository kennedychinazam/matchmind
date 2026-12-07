-- Hands back exactly what RECOVERY-privileges-grant.sql gave. Aborts if anything is left.
revoke create on schema public from mm_display_materializer;
revoke mm_display_materializer from current_user granted by current_user;
do $$begin
 if has_schema_privilege('mm_display_materializer','public','CREATE') then raise exception 'CREATE on public still held by mm_display_materializer';end if;
 if exists(select 1 from pg_auth_members a join pg_roles r on r.oid=a.roleid join pg_roles m on m.oid=a.member where r.rolname='mm_display_materializer' and m.rolname=current_user and (a.inherit_option or a.set_option)) then raise exception 'installer still holds SET or INHERIT on mm_display_materializer';end if;
end $$;
