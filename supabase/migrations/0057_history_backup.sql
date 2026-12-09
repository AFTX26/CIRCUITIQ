-- 0057: who changed what, and a copy of everything. Each add, change and removal on the records that matter is kept
-- with the person, the time, and the before and after of every field that changed. The owner can also download all
-- of the company's data, table by table.

create table public.change_log (
  id bigint generated always as identity primary key,
  company_id uuid not null references public.companies(id) on delete cascade,
  tbl text not null, row_id uuid, op text not null check (op in ('added','changed','removed','export')),
  label text not null default '', changes jsonb not null default '{}',
  actor_id uuid, actor_name text not null default '', at timestamptz not null default now()
);
create index change_log_company_at on public.change_log (company_id, id desc);
create index change_log_row on public.change_log (company_id, tbl, row_id);
alter table public.change_log enable row level security;
revoke all on public.change_log from anon, authenticated;
grant select on public.change_log to authenticated;
create policy owner_read on public.change_log for select to authenticated using (company_id = (select my_company()) and (select my_role()) in ('owner','accounting'));

create function public._audit_val(v jsonb) returns jsonb language sql immutable as $$
  select case when v is null or jsonb_typeof(v) = 'null' then 'null'::jsonb
    when jsonb_typeof(v) in ('object','array') then '"(details)"'::jsonb
    when jsonb_typeof(v) = 'string' and length(v #>> '{}') > 160 then to_jsonb(left(v #>> '{}', 157) || '…') else v end
$$;

create function public._audit() returns trigger language plpgsql security definer set search_path = public as $$
declare o jsonb; n jsonb; r jsonb; d jsonb := '{}'; k text; co uuid; who text; v_label text;
  skip constant text[] := array['id','company_id','created_at','updated_at','created_by','created_name','signature','countersignature','snapshot','user_agent','signer_ip','lat_in','lng_in','lat_out','lng_out'];
  pre constant jsonb := '{"invoices":"INV-","work_orders":"WO-","purchase_orders":"PO-","service_calls":"SC-","jobs":"J-","change_orders":"CO-","estimates":"E-","bills":"Bill ","pay_apps":"Pay app "}';
begin
  if current_setting('ciq.no_audit', true) = '1' then return null; end if;
  if tg_op <> 'INSERT' then o := to_jsonb(old); end if;
  if tg_op <> 'DELETE' then n := to_jsonb(new); end if;
  r := coalesce(n, o);
  co := case when tg_table_name = 'companies' then (r->>'id')::uuid else (r->>'company_id')::uuid end;
  if co is null or not exists (select 1 from companies where id = co) then return null; end if;
  if tg_table_name = 'time_entries' and (r->>'employee_id')::uuid is not distinct from auth.uid() then return null; end if;   -- a person's own clock in and out isn't an edit
  if tg_op = 'UPDATE' then
    for k in select key from jsonb_each(n) loop
      if k = any(skip) then continue; end if;
      if (o->k) is distinct from (n->k) then d := d || jsonb_build_object(k, jsonb_build_array(_audit_val(o->k), _audit_val(n->k))); end if;
    end loop;
    if d = '{}' then return null; end if;
  end if;
  v_label := left(trim(coalesce((pre->>tg_table_name) || nullif(r->>'number', ''), '') || ' ' ||
    coalesce(nullif(r->>'name', ''), nullif(r->>'title', ''), nullif(r->>'full_name', ''), nullif(r->>'email', ''), nullif(r->>'what', ''), nullif(r->>'problem', ''), nullif(r->>'description', ''), nullif(r->>'kind', ''), '')), 120);
  select coalesce(nullif(p.full_name, ''), p.email) into who from profiles p where p.id = auth.uid();
  insert into change_log (company_id, tbl, row_id, op, label, changes, actor_id, actor_name)
  values (co, tg_table_name, case when r->>'id' ~ '^[0-9a-f-]{36}$' then (r->>'id')::uuid end, case tg_op when 'INSERT' then 'added' when 'UPDATE' then 'changed' else 'removed' end, v_label, d, auth.uid(), coalesce(who, 'System'));
  return null;
end $$;
revoke execute on function public._audit(), public._audit_val(jsonb) from public, anon, authenticated;

do $$
declare t text;
begin
  foreach t in array array['customers','contacts','jobs','leads','estimates','invoices','bills','bill_payments','vendors','crews','crew_rates','crew_rate_tiers','work_orders','change_orders','contracts','purchase_orders',
    'service_calls','price_items','materials','assemblies','company_renewals','permits','inspections','fin_accounts','pay_apps','billing_milestones','cost_codes','site_records'] loop
    execute format('create trigger audit_log after insert or update or delete on public.%I for each row execute function public._audit()', t);
  end loop;
  foreach t in array array['companies','profiles','time_entries'] loop   -- settings, roles and hours: changes and removals only
    execute format('create trigger audit_log after update or delete on public.%I for each row execute function public._audit()', t);
  end loop;
end $$;

-- Sample data comes and goes in bulk; it isn't anybody's edit.
create or replace function public.demo_load() returns jsonb language plpgsql security definer set search_path = public as $$
begin
  perform set_config('ciq.no_audit', '1', true);
  perform _demo_load_base();
  perform _demo_extras();
  perform _demo_billing(my_company());
  perform _demo_renewals(my_company());
  perform _demo_purchasing(my_company());
  perform _demo_service(my_company());
  delete from notifications where company_id = my_company() and created_at = now();
  perform set_config('ciq.no_audit', '', true);
  return demo_status();
end $$;
create or replace function public.demo_clear() returns jsonb language plpgsql security definer set search_path = public as $$
declare co uuid := my_company(); j jsonb;
begin
  perform _need('owner');
  perform set_config('ciq.no_audit', '1', true);
  delete from service_calls c where c.company_id = co and c.id in (select id from demo_rows where company_id = co and tbl = 'service_calls') and c.invoice_id is null;
  delete from price_items i where i.company_id = co and i.id in (select id from demo_rows where company_id = co and tbl = 'price_items');
  delete from purchase_orders o where o.company_id = co and o.id in (select id from demo_rows where company_id = co and tbl = 'purchase_orders') and not exists (select 1 from bills b where b.po_id = o.id);
  delete from company_renewals where company_id = co and id in (select id from demo_rows where company_id = co and tbl = 'company_renewals');
  delete from bank_txns where company_id = co and id in (select id from demo_rows where company_id = co and tbl = 'bank_txns');
  update fin_accounts a set opening_balance = 0, opening_date = null where a.company_id = co and a.id in (select id from demo_rows where company_id = co and tbl = 'fin_opening')
    and not exists (select 1 from bank_txns t where t.account_id = a.id) and not exists (select 1 from bank_recons r where r.account_id = a.id);
  delete from bills where company_id = co and id in (select id from demo_rows where company_id = co and tbl = 'bills') and not exists (select 1 from bank_txns t where t.match_kind = 'bill' and t.match_id = bills.id);
  delete from vendors v where v.company_id = co and v.id in (select id from demo_rows where company_id = co and tbl = 'vendors') and not exists (select 1 from bills b where b.vendor_id = v.id) and not exists (select 1 from purchase_orders o where o.vendor_id = v.id);
  j := _demo_clear_base();
  perform set_config('ciq.no_audit', '', true);
  return j;
end $$;

-- ---------- backup: every table that holds this company's records ----------
create function public._backup_tables() returns setof text language sql stable security definer set search_path = public as $$
  select 'companies' union all
  select c.table_name::text from information_schema.columns c join pg_class k on k.relname = c.table_name and k.relkind = 'r' and k.relnamespace = 'public'::regnamespace
  where c.table_schema = 'public' and c.column_name = 'company_id' and c.table_name not in ('demo_rows','outbox','notifications','ai_usage','counters','invites')
$$;
create function public.backup_list() returns jsonb language plpgsql security definer set search_path = public as $$
declare co uuid := my_company(); t text; n bigint; j jsonb := '[]';
begin
  perform _need('owner');
  for t in select x from _backup_tables() x order by (x <> 'companies'), x loop
    execute format('select count(*) from public.%I where %I = $1', t, case when t = 'companies' then 'id' else 'company_id' end) into n using co;
    j := j || jsonb_build_object('table', t, 'rows', n);
  end loop;
  insert into change_log (company_id, tbl, op, label, actor_id, actor_name) values (co, 'backup', 'export', 'All company data', auth.uid(), my_name());
  return j;
end $$;
-- One table's rows, 5,000 at a time. Link tokens are left out: a backup shouldn't hold working keys.
create function public.backup_table(p_table text, p_offset int default 0) returns jsonb language plpgsql stable security definer set search_path = public as $$
declare co uuid := my_company(); j jsonb;
begin
  perform _need('owner');
  if p_table not in (select _backup_tables()) then raise exception 'That table isn''t part of the backup.'; end if;
  execute format('select coalesce(jsonb_agg(to_jsonb(_r) - ''token''), ''[]'') from (select * from public.%I where %I = $1 order by 1 limit 5000 offset $2) _r', p_table, case when p_table = 'companies' then 'id' else 'company_id' end)
    into j using co, greatest(coalesce(p_offset, 0), 0);
  return j;
end $$;
revoke execute on function public._backup_tables(), public.backup_list(), public.backup_table(text, int) from public, anon, authenticated;
grant execute on function public.backup_list(), public.backup_table(text, int) to authenticated, service_role;
