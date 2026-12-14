-- =====================================================================================================
-- Bloomgard CMA: sessions and two-step sign-in in the database (run once in Supabase → SQL Editor, as a
-- whole, after lockdown.sql and agent-access.sql). Safe to re-run. Undo: the block at the end.
--
-- The server already refuses (lib/agent/core.ts authenticate):
--   * a session started before an admin reset the person's password, or before they signed out everywhere;
--   * a session that has not passed two-step sign-in when the person has it or their workspace requires it.
-- The app's screens also read some tables straight from the database with the person's own token, and the
-- database did not know these rules. After this file it does:
--   1. bg_revoke_user_sessions(uid): the server deletes a person's sessions, so their refresh tokens stop
--      working at once (password reset by an admin, removal from the team, reset of two-step sign-in).
--   2. app_tenant_id(), which every workspace rule uses, answers only for a session that still exists,
--      started after any revocation, and passed two-step sign-in where it is needed. Otherwise the
--      token sees no rows.
-- =====================================================================================================

begin;

-- ---------------------------------------------------------------- 1. end a person's sessions (server only)
create or replace function public.bg_revoke_user_sessions(uid uuid) returns integer
language plpgsql security definer set search_path = '' as $$
declare n integer;
begin
  delete from auth.sessions where user_id = uid;
  get diagnostics n = row_count;
  return n;
end $$;
revoke all on function public.bg_revoke_user_sessions(uuid) from public, anon, authenticated;
grant execute on function public.bg_revoke_user_sessions(uuid) to service_role;

-- ---------------------------------------------------------------- 2. is this session still good?
create or replace function public.app_session_ok() returns boolean
language sql stable security definer set search_path = '' as $$
  with j as (select coalesce(auth.jwt(), '{}'::jsonb) as c),
  started as (
    select to_timestamp(coalesce(
      (select min((a->>'timestamp')::bigint) from j, jsonb_array_elements(coalesce(j.c->'amr', '[]'::jsonb)) a),
      (select (c->>'iat')::bigint from j), 0)) as at
  )
  select
    -- the session was not signed out or deleted
    exists (select 1 from auth.sessions s, j
            where s.id = nullif(j.c->>'session_id', '')::uuid and s.user_id = auth.uid())
    -- it started after any "end all sessions" for this person
    and coalesce((select (u.raw_app_meta_data->>'bg_revoked_before')::timestamptz from auth.users u where u.id = auth.uid()), '-infinity'::timestamptz)
        <= (select at from started)
    -- it passed two-step sign-in, or the person needs none
    and (
      coalesce((select c->>'aal' from j), 'aal1') = 'aal2'
      or not (
        exists (select 1 from auth.mfa_factors f where f.user_id = auth.uid() and f.status = 'verified')
        or exists (
          select 1 from public.profiles p join public.tenants t on t.id = p.tenant_id
          where p.id = auth.uid() and (
            t.features_jsonb->'security'->>'require_mfa' = 'everyone'
            or (t.features_jsonb->'security'->>'require_mfa' = 'managers' and lower(coalesce(p.role, '')) in ('manager', 'admin', 'super_admin'))
          )
        )
      )
    )
$$;
revoke all on function public.app_session_ok() from public, anon;
grant execute on function public.app_session_ok() to authenticated, service_role;

-- ---------------------------------------------------------------- 3. every workspace rule goes through it
create or replace function public.app_tenant_id() returns uuid
language sql stable security definer set search_path = '' as $$
  select p.tenant_id from public.profiles p
  where p.id = auth.uid() and lower(coalesce(p.role, '')) in ('agent', 'manager', 'admin', 'super_admin')
    and public.app_session_ok()
$$;

create or replace function public.app_role() returns text
language sql stable security definer set search_path = '' as $$
  select lower(p.role) from public.profiles p where p.id = auth.uid() and p.tenant_id is not null and public.app_session_ok()
$$;

-- ---------------------------------------------------------------- 4. so the tests can tell this ran
create or replace function public.bg_security_sql_version() returns integer
language sql immutable as $$ select 1 $$;
revoke all on function public.bg_security_sql_version() from public, anon, authenticated;
grant execute on function public.bg_security_sql_version() to service_role;

commit;

-- =====================================================================================================
-- Undo (only if something above misbehaves): puts app_tenant_id and app_role back as lockdown.sql made them.
--
-- begin;
-- create or replace function public.app_tenant_id() returns uuid
-- language sql stable security definer set search_path = '' as $$
--   select p.tenant_id from public.profiles p
--   where p.id = auth.uid() and lower(coalesce(p.role, '')) in ('agent', 'manager', 'admin', 'super_admin')
-- $$;
-- create or replace function public.app_role() returns text
-- language sql stable security definer set search_path = '' as $$
--   select lower(p.role) from public.profiles p where p.id = auth.uid() and p.tenant_id is not null
-- $$;
-- drop function if exists public.bg_security_sql_version();
-- commit;
-- =====================================================================================================
