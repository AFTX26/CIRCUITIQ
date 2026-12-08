-- 0052: service and warranty work, with a price book. A service call is a small job of its own (so the time clock,
-- photos and job costs all work on it), or, for warranty work on a house already built, it rides on that house's job.
-- The price book is the flat-rate list: what the company charges for common tasks.

alter table public.jobs add column is_service boolean not null default false;
create or replace view public.job_directory as
  select j.id, j.company_id, j.number, j.name, j.address, j.city, j.subdivision, j.lot, j.plan_name, j.sqft_under_roof, j.status, j.pm_id, j.customer_id,
         c.name as customer_name, j.is_service
  from public.jobs j left join public.customers c on c.id = j.customer_id
  where j.company_id = public.my_company() and public.my_role() in ('owner','estimator','pm','scheduler','accounting','employee');

create table public.price_items (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null default public.my_company() references public.companies(id) on delete cascade,
  name text not null check (length(trim(name)) > 0), category text not null default '', unit text not null default 'ea',
  price numeric(12,2) not null default 0 check (price >= 0),      -- what the customer pays
  cost numeric(12,2) not null default 0 check (cost >= 0),        -- what it costs the company, for the margin
  active boolean not null default true, created_at timestamptz not null default now()
);
create index price_items_company on public.price_items (company_id, category, name);
alter table public.price_items enable row level security;
create policy read on public.price_items for select to authenticated using (company_id = (select my_company()) and (select my_role()) in ('owner','estimator','pm','scheduler','accounting','employee'));
create policy ins on public.price_items for insert to authenticated with check (company_id = (select my_company()) and (select my_role()) in ('owner','estimator','pm'));
create policy upd on public.price_items for update to authenticated using (company_id = (select my_company()) and (select my_role()) in ('owner','estimator','pm')) with check (company_id = (select my_company()));
create policy del on public.price_items for delete to authenticated using (company_id = (select my_company()) and (select my_role()) in ('owner','estimator','pm'));
revoke all on public.price_items from anon;

create table public.service_calls (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies(id) on delete cascade,
  number int not null,
  kind text not null default 'service' check (kind in ('service','warranty')),
  status text not null default 'new' check (status in ('new','scheduled','in_progress','done','invoiced','canceled')),
  urgent boolean not null default false,
  customer_id uuid references public.customers(id) on delete set null,
  job_id uuid not null references public.jobs(id) on delete restrict,
  own_job boolean not null default true,                  -- false: warranty work riding on a house's own job
  problem text not null check (length(trim(problem)) > 0),
  address text not null default '', city text not null default '', contact_name text not null default '', contact_phone text not null default '',
  scheduled_for date, time_window text not null default '',
  assigned_to uuid references public.profiles(id) on delete set null,
  resolution text not null default '', completed_at timestamptz, completed_name text,
  invoice_id uuid references public.invoices(id) on delete set null,
  created_by uuid default auth.uid(), created_name text not null default '', created_at timestamptz not null default now(),
  unique (company_id, number)
);
create index service_calls_company on public.service_calls (company_id, status);
create index service_calls_job on public.service_calls (job_id);
create index service_calls_customer on public.service_calls (customer_id);
create index service_calls_assigned on public.service_calls (assigned_to);
create index service_calls_invoice on public.service_calls (invoice_id);
create table public.service_lines (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies(id) on delete cascade,
  call_id uuid not null references public.service_calls(id) on delete cascade,
  position int not null default 0,
  price_item_id uuid references public.price_items(id) on delete set null,
  description text not null check (length(trim(description)) > 0), unit text not null default 'ea',
  qty numeric(10,2) not null default 1 check (qty > 0), price numeric(12,2) not null default 0 check (price >= 0),
  amount numeric(14,2) generated always as (round(qty * price, 2)) stored
);
create index service_lines_call on public.service_lines (call_id, position);
create index service_lines_company on public.service_lines (company_id);
create index service_lines_item on public.service_lines (price_item_id);
-- read and written only through the functions below
alter table public.service_calls enable row level security;
alter table public.service_lines enable row level security;
revoke all on public.service_calls, public.service_lines from anon;

-- Office roles work every call; a field employee works the ones assigned to them.
create function public._service_access(c public.service_calls) returns text language sql stable security definer set search_path = public as $$
  select case when c.company_id is distinct from my_company() then null when my_role() in ('owner','pm','scheduler','accounting') then 'office'
    when my_role() = 'employee' and c.assigned_to = auth.uid() then 'tech' end
$$;

create function public._service_json(c public.service_calls, p_money boolean) returns jsonb language sql stable security definer set search_path = public as $$
  select to_jsonb(c) - 'company_id' || jsonb_build_object(
    'customer', (select cu.name from customers cu where cu.id = c.customer_id),
    'job', (select 'J-' || j.number || ' ' || j.name from jobs j where j.id = c.job_id),
    'assigned', (select coalesce(nullif(p.full_name, ''), p.email) from profiles p where p.id = c.assigned_to),
    'total', case when p_money then (select coalesce(sum(l.amount), 0) from service_lines l where l.call_id = c.id) end,
    'line_count', (select count(*) from service_lines l where l.call_id = c.id),
    'invoice_number', (select i.number from invoices i where i.id = c.invoice_id))
$$;

create function public.service_list() returns jsonb language plpgsql stable security definer set search_path = public as $$
declare co uuid := my_company(); r text := my_role();
begin
  if r not in ('owner','pm','scheduler','accounting','employee') then raise exception 'You don''t have permission to do that.' using errcode = '42501'; end if;
  return (select coalesce(jsonb_agg(_service_json(c, r <> 'employee') order by (c.status in ('done','invoiced','canceled')), c.urgent desc, c.scheduled_for nulls first, c.number desc), '[]')
    from service_calls c where c.company_id = co and (r <> 'employee' or (c.assigned_to = auth.uid() and c.status in ('scheduled','in_progress','done'))));
end $$;

create function public.service_get(p_id uuid) returns jsonb language plpgsql stable security definer set search_path = public as $$
declare c service_calls; a text;
begin
  select * into c from service_calls where id = p_id;
  a := _service_access(c);
  if a is null then raise exception 'That service call wasn''t found.'; end if;
  return _service_json(c, true) || jsonb_build_object('access', a,
    'lines', (select coalesce(jsonb_agg(jsonb_build_object('id', l.id, 'price_item_id', l.price_item_id, 'description', l.description, 'unit', l.unit, 'qty', l.qty, 'price', l.price, 'amount', l.amount) order by l.position, l.description), '[]') from service_lines l where l.call_id = c.id));
end $$;

-- Create or change a call. With no job given, the call gets a small job of its own; with a customer name and no
-- customer chosen, that customer is added.
create function public.service_save(p jsonb) returns uuid language plpgsql security definer set search_path = public as $$
declare co uuid := my_company(); v_id uuid := nullif(p->>'id', '')::uuid; c service_calls; v_cust uuid := nullif(p->>'customer_id', '')::uuid; v_job uuid := nullif(p->>'job_id', '')::uuid;
  v_tech uuid := nullif(p->>'assigned_to', '')::uuid; v_day date := nullif(p->>'scheduled_for', '')::date; v_kind text := coalesce(nullif(p->>'kind', ''), 'service'); v_problem text := left(trim(coalesce(p->>'problem', '')), 2000);
  v_no int; v_status text; j jobs;
begin
  perform _need('owner','pm','scheduler','accounting');
  if v_kind not in ('service','warranty') then raise exception 'Choose service or warranty.'; end if;
  if length(v_problem) = 0 then raise exception 'Say what the problem is.'; end if;
  if v_tech is not null and not exists (select 1 from profiles where id = v_tech and company_id = co and active and role in ('employee','owner','pm')) then raise exception 'Choose someone on the team.'; end if;
  if v_cust is not null and not exists (select 1 from customers where id = v_cust and company_id = co) then raise exception 'That customer wasn''t found.'; end if;
  if v_id is not null then
    select * into c from service_calls where id = v_id and company_id = co for update;
    if not found then raise exception 'That service call wasn''t found.'; end if;
    if c.status in ('invoiced','canceled') then raise exception 'This call is closed. It can''t be changed.'; end if;
    v_status := case when c.status in ('new','scheduled') then case when v_day is not null and v_tech is not null then 'scheduled' else 'new' end else c.status end;
    update service_calls set kind = v_kind, urgent = coalesce((p->>'urgent')::boolean, false), problem = v_problem, address = left(trim(coalesce(p->>'address', '')), 200), city = left(trim(coalesce(p->>'city', '')), 80),
      contact_name = left(trim(coalesce(p->>'contact_name', '')), 120), contact_phone = left(trim(coalesce(p->>'contact_phone', '')), 40), scheduled_for = v_day, time_window = left(trim(coalesce(p->>'time_window', '')), 60),
      assigned_to = v_tech, status = v_status, customer_id = coalesce(v_cust, customer_id) where id = v_id;
    if c.own_job then update jobs set address = left(trim(coalesce(p->>'address', '')), 200), city = left(trim(coalesce(p->>'city', '')), 80) where id = c.job_id; end if;
    if v_tech is not null and (v_tech is distinct from c.assigned_to or v_day is distinct from c.scheduled_for) and v_tech is distinct from auth.uid() then
      perform _notify(v_tech, 'Service call SC-' || c.number || case when v_day is not null then ' on ' || to_char(v_day, 'Dy Mon FMDD') else '' end, left(v_problem, 140), '/field/service/' || v_id); end if;
    return v_id;
  end if;
  if v_cust is null and length(trim(coalesce(p->>'customer_name', ''))) > 0 then
    insert into customers (company_id, name, kind, phone, address) values (co, left(trim(p->>'customer_name'), 160), 'homeowner', left(trim(coalesce(p->>'contact_phone', '')), 40), left(trim(coalesce(p->>'address', '')), 200)) returning id into v_cust;
  end if;
  v_no := _next_no(co, 'service');
  if v_job is not null then
    select * into j from jobs where id = v_job and company_id = co;
    if not found then raise exception 'That job wasn''t found.'; end if;
    v_cust := coalesce(v_cust, j.customer_id);
  else
    if v_cust is null then raise exception 'Choose the customer, or type a new customer''s name.'; end if;
    insert into jobs (company_id, customer_id, name, address, city, is_service, status, billing_method)
    values (co, v_cust, left('Service SC-' || v_no || ': ' || v_problem, 120), left(trim(coalesce(p->>'address', '')), 200), left(trim(coalesce(p->>'city', '')), 80), true, 'final', 'invoice') returning * into j;
  end if;
  insert into service_calls (company_id, number, kind, status, urgent, customer_id, job_id, own_job, problem, address, city, contact_name, contact_phone, scheduled_for, time_window, assigned_to, created_name)
  values (co, v_no, v_kind, case when v_day is not null and v_tech is not null then 'scheduled' else 'new' end, coalesce((p->>'urgent')::boolean, false), v_cust, j.id, v_job is null, v_problem,
    left(trim(coalesce(nullif(p->>'address', ''), j.address, '')), 200), left(trim(coalesce(nullif(p->>'city', ''), j.city, '')), 80), left(trim(coalesce(p->>'contact_name', '')), 120), left(trim(coalesce(p->>'contact_phone', '')), 40),
    v_day, left(trim(coalesce(p->>'time_window', '')), 60), v_tech, my_name()) returning id into v_id;
  if v_tech is not null and v_tech is distinct from auth.uid() then
    perform _notify(v_tech, 'Service call SC-' || v_no || case when v_day is not null then ' on ' || to_char(v_day, 'Dy Mon FMDD') else '' end, left(v_problem, 140), '/field/service/' || v_id); end if;
  return v_id;
end $$;

-- What was done and what it costs the customer: [{ price_item_id, description, unit, qty, price }]. The office or the assigned tech.
create function public.service_lines_set(p_id uuid, p_lines jsonb) returns void language plpgsql security definer set search_path = public as $$
declare c service_calls; a text; l jsonb;
begin
  select * into c from service_calls where id = p_id for update;
  a := _service_access(c);
  if a is null then raise exception 'That service call wasn''t found.'; end if;
  if c.status in ('invoiced','canceled') then raise exception 'This call is closed. It can''t be changed.'; end if;
  if jsonb_typeof(p_lines) is distinct from 'array' then raise exception 'Send the lines.'; end if;
  for l in select * from jsonb_array_elements(p_lines) loop
    if length(trim(coalesce(l->>'description', ''))) = 0 then raise exception 'Each line needs a description.'; end if;
    if coalesce((l->>'qty')::numeric, 0) <= 0 then raise exception 'Each line needs a quantity.'; end if;
    if coalesce((l->>'price')::numeric, 0) < 0 then raise exception 'A price can''t be less than zero.'; end if;
  end loop;
  delete from service_lines where call_id = p_id;
  -- a tech adds from the price book at the book's price; only the office sets a price by hand
  insert into service_lines (company_id, call_id, position, price_item_id, description, unit, qty, price)
  select c.company_id, p_id, x.n, pi.id, left(trim(x.v->>'description'), 300), coalesce(nullif(left(trim(coalesce(x.v->>'unit', '')), 12), ''), pi.unit, 'ea'), round((x.v->>'qty')::numeric, 2),
    case when a = 'tech' then coalesce(pi.price, 0) else round(coalesce((x.v->>'price')::numeric, pi.price, 0), 2) end
  from jsonb_array_elements(p_lines) with ordinality x(v, n) left join price_items pi on pi.id = nullif(x.v->>'price_item_id', '')::uuid and pi.company_id = c.company_id;
end $$;

-- Move a call along. A tech starts and finishes their own calls; the office can do anything but un-invoice.
create function public.service_set_status(p_id uuid, p_status text, p_resolution text default null) returns void language plpgsql security definer set search_path = public as $$
declare c service_calls; a text;
begin
  select * into c from service_calls where id = p_id for update;
  a := _service_access(c);
  if a is null then raise exception 'That service call wasn''t found.'; end if;
  if c.status = 'invoiced' then raise exception 'This call has been invoiced. Void the invoice under Billing to change it.'; end if;
  if p_status = 'in_progress' and c.status in ('new','scheduled','done') then update service_calls set status = 'in_progress', completed_at = null, completed_name = null where id = p_id;
  elsif p_status = 'done' and c.status in ('new','scheduled','in_progress') then
    if length(trim(coalesce(p_resolution, c.resolution, ''))) = 0 then raise exception 'Say what was done.'; end if;
    update service_calls set status = 'done', resolution = left(trim(coalesce(p_resolution, resolution)), 2000), completed_at = now(), completed_name = my_name() where id = p_id;
    perform _notify_roles(c.company_id, array['owner','pm','scheduler','accounting'], 'Service call SC-' || c.number || ' is done', left(trim(coalesce(p_resolution, c.resolution)), 140), '/service/' || p_id);
  elsif a = 'office' and p_status = 'canceled' and c.status <> 'canceled' then update service_calls set status = 'canceled' where id = p_id;
    if c.own_job and not exists (select 1 from invoices where job_id = c.job_id and status in ('sent','paid')) then update jobs set status = 'canceled' where id = c.job_id; end if;
  elsif a = 'office' and p_status = 'new' and c.status = 'canceled' then update service_calls set status = case when scheduled_for is not null and assigned_to is not null then 'scheduled' else 'new' end where id = p_id;
    if c.own_job then update jobs set status = 'final' where id = c.job_id and status = 'canceled'; end if;
  else raise exception 'This call can''t be moved to that from where it is.'; end if;
end $$;

-- Bill a finished call: a draft invoice on its job with the call's lines. Warranty work with nothing to charge is just closed.
create function public.service_invoice(p_id uuid, p_due date default null) returns uuid language plpgsql security definer set search_path = public as $$
declare co uuid := my_company(); c service_calls; v uuid; v_total numeric;
begin
  perform _need('owner','pm','accounting');
  select * into c from service_calls where id = p_id and company_id = co for update;
  if not found then raise exception 'That service call wasn''t found.'; end if;
  if c.status <> 'done' then raise exception 'Finish the call before billing it.'; end if;
  select coalesce(sum(amount), 0) into v_total from service_lines where call_id = p_id;
  if v_total <= 0 then
    if c.kind = 'warranty' then update service_calls set status = 'invoiced' where id = p_id; if c.own_job then update jobs set status = 'closed' where id = c.job_id; end if; return null; end if;
    raise exception 'There is nothing to bill. Add what was done and its price.';
  end if;
  insert into invoices (company_id, job_id, title, due_date) values (co, c.job_id, 'Service call SC-' || c.number, p_due) returning id into v;
  insert into invoice_lines (company_id, invoice_id, description, amount)
  select co, v, l.description || case when l.qty <> 1 then ' · ' || trim(to_char(l.qty, 'FM999990.##'), '.') || ' ' || l.unit else '' end, l.amount from service_lines l where l.call_id = p_id and l.amount <> 0 order by l.position;
  if c.own_job then update jobs set contract_amount = v_total, status = 'closed' where id = c.job_id; end if;
  update service_calls set status = 'invoiced', invoice_id = v where id = p_id;
  return v;
end $$;

-- Sample data: a starter price book and two calls on the sample houses (a call for a new customer makes a job of
-- its own; the samples ride on houses so the sample house count stays what the tour says).
create function public._demo_service(p_co uuid) returns void language plpgsql security definer set search_path = public as $$
declare v uuid; cu uuid; j uuid; n int; x record;
begin
  if exists (select 1 from demo_rows where company_id = p_co and tbl = 'price_items') then return; end if;
  for x in select * from (values ('Service call, first hour', 'Labor', 'ea', 165, 60), ('Additional hour', 'Labor', 'hr', 110, 45), ('Replace receptacle', 'Devices', 'ea', 95, 22), ('Replace GFCI receptacle', 'Devices', 'ea', 165, 48),
      ('Replace switch', 'Devices', 'ea', 95, 20), ('Install ceiling fan, existing box', 'Fixtures', 'ea', 185, 55), ('Replace breaker, single pole', 'Panel', 'ea', 145, 40), ('Troubleshoot circuit', 'Labor', 'hr', 135, 45)) t(name, category, unit, price, cost) loop
    insert into price_items (company_id, name, category, unit, price, cost) values (p_co, x.name, x.category, x.unit, x.price, x.cost) returning id into v;
    insert into demo_rows (company_id, tbl, id) values (p_co, 'price_items', v);
  end loop;
  select id into cu from customers where company_id = p_co and id in (select id from demo_rows where company_id = p_co and tbl = 'customers') order by name limit 1;
  select id into j from jobs where company_id = p_co and id in (select id from demo_rows where company_id = p_co and tbl = 'jobs') order by number limit 1;
  if cu is null or j is null then return; end if;
  n := _next_no(p_co, 'service');
  insert into service_calls (company_id, number, kind, status, customer_id, job_id, own_job, problem, address, city, contact_name, contact_phone, created_name)
  select p_co, n, 'warranty', 'new', jb.customer_id, jb.id, false, 'Kitchen island receptacles dead since move-in', jb.address, jb.city, 'Homeowner', '(555) 010-0142', 'Sample data' from jobs jb where jb.id = j returning id into v;
  insert into demo_rows (company_id, tbl, id) values (p_co, 'service_calls', v);
  n := _next_no(p_co, 'service');
  select id into j from jobs where company_id = p_co and id in (select id from demo_rows where company_id = p_co and tbl = 'jobs') order by number offset 1 limit 1;
  insert into service_calls (company_id, number, kind, status, urgent, customer_id, job_id, own_job, problem, address, city, contact_name, contact_phone, scheduled_for, time_window, created_name)
  select p_co, n, 'service', 'new', true, jb.customer_id, jb.id, false, 'Add two patio receptacles; breaker trips when the grill is plugged in', jb.address, jb.city, 'Dana Whitfield', '(555) 010-0177', current_date + 1, '8 to 10 am', 'Sample data'
  from jobs jb where jb.id = j returning id into v;
  if v is null then return; end if;
  insert into demo_rows (company_id, tbl, id) values (p_co, 'service_calls', v);
  insert into service_lines (company_id, call_id, position, price_item_id, description, unit, qty, price)
  select p_co, v, row_number() over (), pi.id, pi.name, pi.unit, case when pi.name like 'Replace GFCI%' then 2 else 1 end, pi.price from price_items pi where pi.company_id = p_co and pi.name in ('Service call, first hour', 'Replace GFCI receptacle');
end $$;

create or replace function public.demo_load() returns jsonb language plpgsql security definer set search_path = public as $$
begin
  perform _demo_load_base();
  perform _demo_extras();
  perform _demo_billing(my_company());
  perform _demo_renewals(my_company());
  perform _demo_purchasing(my_company());
  perform _demo_service(my_company());
  delete from notifications where company_id = my_company() and created_at = now();
  return demo_status();
end $$;

create or replace function public.demo_clear() returns jsonb language plpgsql security definer set search_path = public as $$
declare co uuid := my_company();
begin
  perform _need('owner');
  delete from service_calls c where c.company_id = co and c.id in (select id from demo_rows where company_id = co and tbl = 'service_calls') and c.invoice_id is null;
  delete from price_items i where i.company_id = co and i.id in (select id from demo_rows where company_id = co and tbl = 'price_items');
  delete from purchase_orders o where o.company_id = co and o.id in (select id from demo_rows where company_id = co and tbl = 'purchase_orders') and not exists (select 1 from bills b where b.po_id = o.id);
  delete from company_renewals where company_id = co and id in (select id from demo_rows where company_id = co and tbl = 'company_renewals');
  delete from bank_txns where company_id = co and id in (select id from demo_rows where company_id = co and tbl = 'bank_txns');
  update fin_accounts a set opening_balance = 0, opening_date = null where a.company_id = co and a.id in (select id from demo_rows where company_id = co and tbl = 'fin_opening')
    and not exists (select 1 from bank_txns t where t.account_id = a.id) and not exists (select 1 from bank_recons r where r.account_id = a.id);
  delete from bills where company_id = co and id in (select id from demo_rows where company_id = co and tbl = 'bills') and not exists (select 1 from bank_txns t where t.match_kind = 'bill' and t.match_id = bills.id);
  delete from vendors v where v.company_id = co and v.id in (select id from demo_rows where company_id = co and tbl = 'vendors') and not exists (select 1 from bills b where b.vendor_id = v.id) and not exists (select 1 from purchase_orders o where o.vendor_id = v.id);
  return _demo_clear_base();
end $$;

select public._demo_service(c.company_id) from (select distinct company_id from public.demo_rows where tbl = 'jobs') c;

revoke execute on function public._service_access(public.service_calls), public._service_json(public.service_calls, boolean), public._demo_service(uuid) from public, anon, authenticated;
revoke execute on function public.service_list(), public.service_get(uuid), public.service_save(jsonb), public.service_lines_set(uuid, jsonb), public.service_set_status(uuid, text, text), public.service_invoice(uuid, date) from public, anon;
grant execute on function public.service_list(), public.service_get(uuid), public.service_save(jsonb), public.service_lines_set(uuid, jsonb), public.service_set_status(uuid, text, text), public.service_invoice(uuid, date) to authenticated, service_role;
