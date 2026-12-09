-- =====================================================================================================
-- Bloomgard CMA: database lockdown (run once in Supabase → SQL Editor, as a whole). Safe to re-run.
--
-- What was open before this (found 2026-12-09 with the public browser key only):
--   * anyone, not signed in, could read every workspace's clients, quote lines, quote attachments,
--     status history and catalogue, and call decommission_employee to DELETE ANY USER by email;
--   * any signed-in user could make themselves admin, move themselves into another workspace,
--     read colleagues' private mail and write the AI's internal records.
--
-- After it: default deny. The public (anon) key reaches nothing. A signed-in person reaches only their
-- own workspace, and only the tables and columns the app's screens use; everything else goes through
-- the server, which checks the person and their workspace on every call (service role, never in the
-- browser). Works with the code on both production and prototype.
-- =====================================================================================================

begin;

-- ---------------------------------------------------------------- 1. who is asking (no RLS recursion)
create or replace function public.app_tenant_id() returns uuid
language sql stable security definer set search_path = '' as $$
  select p.tenant_id from public.profiles p
  where p.id = auth.uid() and lower(coalesce(p.role, '')) in ('agent', 'manager', 'admin', 'super_admin')
$$;

create or replace function public.app_role() returns text
language sql stable security definer set search_path = '' as $$
  select lower(p.role) from public.profiles p where p.id = auth.uid() and p.tenant_id is not null
$$;

-- ---------------------------------------------------------------- 2. row level security on EVERY table
do $$
declare t record;
begin
  for t in select tablename from pg_tables where schemaname = 'public' loop
    execute format('alter table public.%I enable row level security', t.tablename);
  end loop;
end $$;

-- every old policy goes (including the cross-workspace "super admin" ones); the new ones follow
do $$
declare p record;
begin
  for p in select policyname, tablename from pg_policies where schemaname = 'public' loop
    execute format('drop policy if exists %I on public.%I', p.policyname, p.tablename);
  end loop;
end $$;

-- ---------------------------------------------------------------- 3. privileges: deny everything, then allow-list
revoke all on all tables in schema public from anon, authenticated;
revoke all on all sequences in schema public from anon, authenticated;
grant usage, select on all sequences in schema public to authenticated;

-- tables made later start closed too
alter default privileges in schema public revoke all on tables from anon, authenticated;
alter default privileges in schema public revoke all on sequences from anon;
alter default privileges in schema public revoke execute on functions from public;

-- functions: nobody outside the server calls them, except the two the policies use
do $$
declare f record;
begin
  for f in
    select p.oid::regprocedure as sig, p.proname
    from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public'
      and not exists (select 1 from pg_depend d where d.objid = p.oid and d.deptype = 'e')   -- not an extension's
  loop
    execute format('revoke execute on function %s from public, anon, authenticated', f.sig);
    execute format('grant execute on function %s to service_role', f.sig);
  end loop;
end $$;
grant execute on function public.app_tenant_id() to authenticated;
grant execute on function public.app_role() to authenticated;

-- ---------------------------------------------------------------- 4. what the signed-in app may do
-- tenants: read your own workspace's public settings; never its keys or billing ids; changes via the server
grant select (id, company_name, industry_type, has_manufacturing_specs, has_freight_module, created_at,
              subscription_status, allowed_seats, ai_enabled, custom_email_sender, routing_slug, inbound_routing_id)
  on public.tenants to authenticated;
create policy tenants_own on public.tenants for select to authenticated
  using (id = (select public.app_tenant_id()));

-- profiles: see your colleagues; change your own details; an admin changes others' roles (trigger below)
grant select on public.profiles to authenticated;
grant update (full_name, job_title, phone, signature, role, inbound_email, updated_at) on public.profiles to authenticated;
create policy profiles_read on public.profiles for select to authenticated
  using (id = auth.uid() or tenant_id = (select public.app_tenant_id()));
create policy profiles_update on public.profiles for update to authenticated
  using (id = auth.uid() or (tenant_id = (select public.app_tenant_id()) and (select public.app_role()) = 'admin'))
  with check (tenant_id = (select public.app_tenant_id()));

-- the form, AI settings and branding: everyone reads, managers and admins change
grant select, update on public.tenant_schemas to authenticated;
create policy schemas_read on public.tenant_schemas for select to authenticated
  using (tenant_id = (select public.app_tenant_id()));
create policy schemas_update on public.tenant_schemas for update to authenticated
  using (tenant_id = (select public.app_tenant_id()) and (select public.app_role()) in ('manager', 'admin', 'super_admin'))
  with check (tenant_id = (select public.app_tenant_id()));

-- quotes and clients of your own workspace
grant select, insert, update, delete on public.quotations to authenticated;
create policy quotations_own on public.quotations for all to authenticated
  using (tenant_id = (select public.app_tenant_id()))
  with check (tenant_id = (select public.app_tenant_id()));

grant select, insert, update on public.clients to authenticated;
create policy clients_own on public.clients for all to authenticated
  using (tenant_id = (select public.app_tenant_id()))
  with check (tenant_id = (select public.app_tenant_id()));

-- a quote's lines, files and history: through the quote they belong to (quote_id on lines is an older text copy)
grant select, insert, update, delete on public.quotation_items to authenticated;
create policy items_via_quote on public.quotation_items for all to authenticated
  using (exists (select 1 from public.quotations q where (q.id = quotation_items.quotation_id or q.id::text = quotation_items.quote_id) and q.tenant_id = (select public.app_tenant_id())))
  with check (exists (select 1 from public.quotations q where (q.id = quotation_items.quotation_id or q.id::text = quotation_items.quote_id) and q.tenant_id = (select public.app_tenant_id())));

grant select, insert, delete on public.quotation_attachments to authenticated;
create policy attachments_via_quote on public.quotation_attachments for all to authenticated
  using (exists (select 1 from public.quotations q where q.id = quotation_attachments.quotation_id and q.tenant_id = (select public.app_tenant_id())))
  with check (exists (select 1 from public.quotations q where q.id = quotation_attachments.quotation_id and q.tenant_id = (select public.app_tenant_id())));

grant select, insert on public.status_logs to authenticated;
create policy logs_via_quote on public.status_logs for all to authenticated
  using (exists (select 1 from public.quotations q where q.id = status_logs.quotation_id and q.tenant_id = (select public.app_tenant_id())))
  with check (exists (select 1 from public.quotations q where q.id = status_logs.quotation_id and q.tenant_id = (select public.app_tenant_id())));

grant select, insert, delete on public.ai_insights to authenticated;
create policy insights_own on public.ai_insights for all to authenticated
  using (tenant_id = (select public.app_tenant_id()))
  with check (tenant_id = (select public.app_tenant_id()));

grant select on public.email_threads to authenticated;
create policy threads_read on public.email_threads for select to authenticated
  using (tenant_id = (select public.app_tenant_id()));

-- Everything else has NO browser access at all (RLS on, no policy, no grant): inbound_emails (mail is
-- private to one person: only the server knows whose), master_data (the AI's and the platform's own
-- records), master_data_entries/values (company data goes through /api/master-data), sent_emails,
-- tenant_token_usage, usage_metrics, thread_states, tenant_statuses, webhook_logs, inventory,
-- bloomgard_stats, and any table added later.

-- ---------------------------------------------------------------- 5. profiles: no self-promotion, no workspace hopping
create or replace function public.guard_profile_change() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  caller text := coalesce(nullif(current_setting('request.jwt.claims', true), '')::json ->> 'role', '');
  me uuid := auth.uid();
  my_role text; my_tenant uuid;
begin
  -- the server (service role), the sign-in service and this SQL editor are trusted
  if caller not in ('anon', 'authenticated') then return coalesce(new, old); end if;
  if tg_op <> 'UPDATE' then
    raise exception 'Profiles are created and removed by the server only.' using errcode = '42501';
  end if;
  if new.id is distinct from old.id or new.tenant_id is distinct from old.tenant_id
     or new.email is distinct from old.email or new.created_at is distinct from old.created_at
     or new.is_demo is distinct from old.is_demo then
    raise exception 'That change is not allowed.' using errcode = '42501';
  end if;
  select lower(p.role), p.tenant_id into my_role, my_tenant from public.profiles p where p.id = me;
  if new.role is distinct from old.role then
    if coalesce(my_role, '') <> 'admin' or my_tenant is distinct from old.tenant_id or old.id = me
       or lower(coalesce(new.role, '')) not in ('agent', 'manager', 'admin')
       or lower(coalesce(old.role, '')) = 'super_admin' then
      raise exception 'Only an admin of this workspace can change someone else''s role.' using errcode = '42501';
    end if;
  end if;
  if old.id is distinct from me
     and (to_jsonb(new) - 'role' - 'updated_at') is distinct from (to_jsonb(old) - 'role' - 'updated_at') then
    raise exception 'You can only change your own profile.' using errcode = '42501';
  end if;
  if new.inbound_email is distinct from old.inbound_email and new.inbound_email is not null
     and new.inbound_email !~ '^[a-z0-9._-]+@inbound\.bloomgard\.co$' then
    raise exception 'A forwarding address must look like name@inbound.bloomgard.co.' using errcode = '42501';
  end if;
  return new;
end $$;
revoke execute on function public.guard_profile_change() from public, anon, authenticated;

drop trigger if exists guard_profile_change on public.profiles;
create trigger guard_profile_change before insert or update or delete on public.profiles
  for each row execute function public.guard_profile_change();

commit;

-- ---------------------------------------------------------------- check (should list only the policies above)
select tablename, policyname, cmd from pg_policies where schemaname = 'public' order by 1, 2;
