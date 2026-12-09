-- =====================================================================================================
-- Bloomgard CMA: what each agent may see (run once in Supabase → SQL Editor, after lockdown.sql).
-- Safe to re-run.
--
-- An admin sets, per agent (Settings → User Access):
--   quotes:  'own' (default) | 'view_all' | 'edit_all'
--   company: 'none' | 'read' (default) | 'write'
-- Managers and admins always see and change everything in their workspace.
--
-- The quote rule is enforced here, in the database, so no screen, API or AI can get round it.
-- The company data rule is enforced by the server (that data never reaches the browser directly).
-- Only the server writes `access`: the browser has no update right on that column.
-- =====================================================================================================

begin;

alter table public.profiles add column if not exists access jsonb not null default '{}'::jsonb;

create or replace function public.app_email() returns text
language sql stable security definer set search_path = '' as $$
  select lower(p.email) from public.profiles p where p.id = auth.uid() and p.tenant_id is not null
$$;

create or replace function public.app_quote_scope() returns text
language sql stable security definer set search_path = '' as $$
  select case
    when lower(coalesce(p.role, '')) in ('manager', 'admin', 'super_admin') then 'edit_all'
    when p.access ->> 'quotes' in ('view_all', 'edit_all') then p.access ->> 'quotes'
    else 'own' end
  from public.profiles p where p.id = auth.uid() and p.tenant_id is not null
$$;

revoke execute on function public.app_email() from public, anon;
revoke execute on function public.app_quote_scope() from public, anon;
grant execute on function public.app_email() to authenticated, service_role;
grant execute on function public.app_quote_scope() to authenticated, service_role;

-- quotes: your own; all of them to read when allowed; all of them to change when allowed
drop policy if exists quotations_own on public.quotations;
drop policy if exists quotations_read on public.quotations;
drop policy if exists quotations_insert on public.quotations;
drop policy if exists quotations_update on public.quotations;
drop policy if exists quotations_delete on public.quotations;

create policy quotations_read on public.quotations for select to authenticated
  using (tenant_id = (select public.app_tenant_id())
         and ((select public.app_quote_scope()) in ('view_all', 'edit_all') or lower(created_by_email) = (select public.app_email())));

create policy quotations_insert on public.quotations for insert to authenticated
  with check (tenant_id = (select public.app_tenant_id())
              and ((select public.app_quote_scope()) = 'edit_all' or lower(created_by_email) = (select public.app_email())));

create policy quotations_update on public.quotations for update to authenticated
  using (tenant_id = (select public.app_tenant_id())
         and ((select public.app_quote_scope()) = 'edit_all' or lower(created_by_email) = (select public.app_email())))
  with check (tenant_id = (select public.app_tenant_id())
              and ((select public.app_quote_scope()) = 'edit_all' or lower(created_by_email) = (select public.app_email())));

create policy quotations_delete on public.quotations for delete to authenticated
  using (tenant_id = (select public.app_tenant_id())
         and ((select public.app_quote_scope()) = 'edit_all' or lower(created_by_email) = (select public.app_email())));

-- a quote's lines, files and history follow the quote: readable when the quote is, changeable when it is
drop policy if exists items_via_quote on public.quotation_items;
drop policy if exists items_read on public.quotation_items;
drop policy if exists items_write on public.quotation_items;
create policy items_read on public.quotation_items for select to authenticated
  using (exists (select 1 from public.quotations q where (q.id = quotation_items.quotation_id or q.id::text = quotation_items.quote_id)));
create policy items_write on public.quotation_items for all to authenticated
  using (exists (select 1 from public.quotations q where (q.id = quotation_items.quotation_id or q.id::text = quotation_items.quote_id)
                 and q.tenant_id = (select public.app_tenant_id())
                 and ((select public.app_quote_scope()) = 'edit_all' or lower(q.created_by_email) = (select public.app_email()))))
  with check (exists (select 1 from public.quotations q where (q.id = quotation_items.quotation_id or q.id::text = quotation_items.quote_id)
                 and q.tenant_id = (select public.app_tenant_id())
                 and ((select public.app_quote_scope()) = 'edit_all' or lower(q.created_by_email) = (select public.app_email()))));

drop policy if exists attachments_via_quote on public.quotation_attachments;
drop policy if exists attachments_read on public.quotation_attachments;
drop policy if exists attachments_write on public.quotation_attachments;
create policy attachments_read on public.quotation_attachments for select to authenticated
  using (exists (select 1 from public.quotations q where q.id = quotation_attachments.quotation_id));
create policy attachments_write on public.quotation_attachments for all to authenticated
  using (exists (select 1 from public.quotations q where q.id = quotation_attachments.quotation_id
                 and q.tenant_id = (select public.app_tenant_id())
                 and ((select public.app_quote_scope()) = 'edit_all' or lower(q.created_by_email) = (select public.app_email()))))
  with check (exists (select 1 from public.quotations q where q.id = quotation_attachments.quotation_id
                 and q.tenant_id = (select public.app_tenant_id())
                 and ((select public.app_quote_scope()) = 'edit_all' or lower(q.created_by_email) = (select public.app_email()))));

-- history: anyone who can read the quote sees it; anyone who can change the quote adds to it
drop policy if exists logs_via_quote on public.status_logs;
drop policy if exists logs_read on public.status_logs;
drop policy if exists logs_insert on public.status_logs;
create policy logs_read on public.status_logs for select to authenticated
  using (exists (select 1 from public.quotations q where q.id = status_logs.quotation_id));
create policy logs_insert on public.status_logs for insert to authenticated
  with check (exists (select 1 from public.quotations q where q.id = status_logs.quotation_id
                      and q.tenant_id = (select public.app_tenant_id())
                      and ((select public.app_quote_scope()) = 'edit_all' or lower(q.created_by_email) = (select public.app_email()))));

commit;

select tablename, policyname, cmd from pg_policies where schemaname = 'public' and tablename in ('quotations', 'quotation_items', 'quotation_attachments', 'status_logs') order by 1, 2;
