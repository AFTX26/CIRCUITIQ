-- 0050: purchasing. A purchase order says what was ordered from whom and at what price; receiving says what showed
-- up; the vendor's bill is entered against the order, so an order can be compared three ways: ordered, received, billed.

create table public.purchase_orders (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies(id) on delete cascade,
  number int not null,
  vendor_id uuid not null references public.vendors(id) on delete restrict,
  job_id uuid references public.jobs(id) on delete set null,
  phase text not null default 'other' check (phase in ('rough','trim','service','other')),
  status text not null default 'draft' check (status in ('draft','ordered','partial','received','closed','canceled')),
  order_date date, needed_by date,
  deliver_to text not null default '', notes text not null default '',
  total numeric(14,2) not null default 0,
  request_id uuid references public.material_requests(id) on delete set null,
  created_by uuid default auth.uid(), created_name text not null default '', created_at timestamptz not null default now(),
  unique (company_id, number)
);
create index purchase_orders_company on public.purchase_orders (company_id, status);
create index purchase_orders_vendor on public.purchase_orders (vendor_id);
create index purchase_orders_job on public.purchase_orders (job_id);
create index purchase_orders_request on public.purchase_orders (request_id);
create table public.po_lines (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies(id) on delete cascade,
  po_id uuid not null references public.purchase_orders(id) on delete cascade,
  position int not null default 0,
  description text not null check (length(trim(description)) > 0), unit text not null default 'ea',
  qty numeric(12,2) not null check (qty > 0), unit_cost numeric(12,4) not null default 0 check (unit_cost >= 0),
  amount numeric(14,2) generated always as (round(qty * unit_cost, 2)) stored,
  received_qty numeric(12,2) not null default 0 check (received_qty >= 0), billed_qty numeric(12,2) not null default 0 check (billed_qty >= 0)
);
create index po_lines_po on public.po_lines (po_id, position);
create index po_lines_company on public.po_lines (company_id);
create table public.po_receipts (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies(id) on delete cascade,
  po_id uuid not null references public.purchase_orders(id) on delete cascade,
  line_id uuid not null references public.po_lines(id) on delete cascade,
  qty numeric(12,2) not null check (qty > 0), received_on date not null,
  note text not null default '', received_name text not null default '', created_at timestamptz not null default now()
);
create index po_receipts_po on public.po_receipts (po_id);
create index po_receipts_line on public.po_receipts (line_id);
create index po_receipts_company on public.po_receipts (company_id);
alter table public.bills add column po_id uuid references public.purchase_orders(id) on delete set null;
create index bills_po on public.bills (po_id);
create table public.po_billed (   -- which quantities each bill covered, so voiding a bill gives exactly those back
  bill_id uuid not null references public.bills(id) on delete cascade,
  line_id uuid not null references public.po_lines(id) on delete cascade,
  company_id uuid not null references public.companies(id) on delete cascade,
  qty numeric(12,2) not null check (qty > 0),
  primary key (bill_id, line_id)
);
create index po_billed_line on public.po_billed (line_id);
create index po_billed_company on public.po_billed (company_id);

-- read and written only through the functions below
alter table public.purchase_orders enable row level security;
alter table public.po_lines enable row level security;
alter table public.po_receipts enable row level security;
alter table public.po_billed enable row level security;
revoke all on public.purchase_orders, public.po_lines, public.po_receipts, public.po_billed from anon;

create function public._po_json(o public.purchase_orders) returns jsonb language sql stable security definer set search_path = public as $$
  select to_jsonb(o) - 'company_id' || jsonb_build_object(
    'vendor', (select v.name from vendors v where v.id = o.vendor_id),
    'job', (select 'J-' || j.number || ' ' || j.name from jobs j where j.id = o.job_id),
    'received_value', (select coalesce(sum(round(l.received_qty * l.unit_cost, 2)), 0) from po_lines l where l.po_id = o.id),
    'billed', (select coalesce(sum(b.total), 0) from bills b where b.po_id = o.id and b.status <> 'void'),
    'line_count', (select count(*) from po_lines l where l.po_id = o.id))
$$;

create function public.po_list() returns jsonb language plpgsql stable security definer set search_path = public as $$
begin
  perform _need('owner','pm','scheduler','accounting');
  return (select coalesce(jsonb_agg(_po_json(o) order by o.number desc), '[]') from purchase_orders o where o.company_id = my_company());
end $$;

-- Vendor names for the order form: the scheduler writes orders but has no other view of vendors.
create function public.po_vendors() returns jsonb language plpgsql stable security definer set search_path = public as $$
begin
  perform _need('owner','pm','scheduler','accounting');
  return (select coalesce(jsonb_agg(jsonb_build_object('id', v.id, 'name', v.name, 'active', v.active) order by v.name), '[]') from vendors v where v.company_id = my_company());
end $$;

create function public.po_get(p_id uuid) returns jsonb language plpgsql stable security definer set search_path = public as $$
declare o purchase_orders;
begin
  perform _need('owner','pm','scheduler','accounting');
  select * into o from purchase_orders where id = p_id and company_id = my_company();
  if not found then raise exception 'That purchase order wasn''t found.'; end if;
  return _po_json(o) || jsonb_build_object(
    'vendor_email', (select v.email from vendors v where v.id = o.vendor_id),
    'lines', (select coalesce(jsonb_agg(jsonb_build_object('id', l.id, 'description', l.description, 'unit', l.unit, 'qty', l.qty, 'unit_cost', l.unit_cost, 'amount', l.amount, 'received_qty', l.received_qty, 'billed_qty', l.billed_qty) order by l.position, l.description), '[]') from po_lines l where l.po_id = o.id),
    'receipts', (select coalesce(jsonb_agg(jsonb_build_object('id', r.id, 'line', (select l.description from po_lines l where l.id = r.line_id), 'qty', r.qty, 'received_on', r.received_on, 'note', r.note, 'by', r.received_name) order by r.received_on desc, r.created_at desc), '[]') from po_receipts r where r.po_id = o.id),
    'bills', (select coalesce(jsonb_agg(jsonb_build_object('id', b.id, 'number', b.number, 'bill_date', b.bill_date, 'total', b.total, 'status', b.status) order by b.bill_date), '[]') from bills b where b.po_id = o.id and b.status <> 'void'));
end $$;

-- Save an order and its lines. Lines can change until something has been received or billed against it.
create function public.po_save(p jsonb) returns uuid language plpgsql security definer set search_path = public as $$
declare co uuid := my_company(); v_id uuid := nullif(p->>'id', '')::uuid; o purchase_orders; v_vendor uuid := nullif(p->>'vendor_id', '')::uuid; v_job uuid := nullif(p->>'job_id', '')::uuid; v_req uuid := nullif(p->>'request_id', '')::uuid; l jsonb;
begin
  perform _need('owner','pm','scheduler','accounting');
  if not exists (select 1 from vendors where id = v_vendor and company_id = co) then raise exception 'Choose the vendor.'; end if;
  if v_job is not null and not exists (select 1 from jobs where id = v_job and company_id = co) then raise exception 'That job wasn''t found.'; end if;
  if v_req is not null and not exists (select 1 from material_requests where id = v_req and company_id = co) then v_req := null; end if;
  if jsonb_typeof(p->'lines') is distinct from 'array' or jsonb_array_length(p->'lines') = 0 then raise exception 'Add at least one line: what is being ordered and how many.'; end if;
  for l in select * from jsonb_array_elements(p->'lines') loop
    if length(trim(coalesce(l->>'description', ''))) = 0 then raise exception 'Each line needs a description.'; end if;
    if coalesce((l->>'qty')::numeric, 0) <= 0 then raise exception 'Each line needs a quantity.'; end if;
    if coalesce((l->>'unit_cost')::numeric, 0) < 0 then raise exception 'A price can''t be less than zero.'; end if;
  end loop;
  if v_id is not null then
    select * into o from purchase_orders where id = v_id and company_id = co for update;
    if not found then raise exception 'That purchase order wasn''t found.'; end if;
    if o.status not in ('draft','ordered') or exists (select 1 from po_lines where po_id = v_id and (received_qty > 0 or billed_qty > 0)) or exists (select 1 from bills where po_id = v_id and status <> 'void') then
      raise exception 'This order has been received or billed against, so its lines can''t change. Close it and start a new one for anything more.'; end if;
    update purchase_orders set vendor_id = v_vendor, job_id = v_job, phase = case when v_job is null then 'other' else coalesce(nullif(p->>'phase', ''), 'other') end, needed_by = nullif(p->>'needed_by', '')::date,
      deliver_to = left(trim(coalesce(p->>'deliver_to', '')), 200), notes = left(trim(coalesce(p->>'notes', '')), 2000) where id = v_id;
    delete from po_lines where po_id = v_id;
  else
    insert into purchase_orders (company_id, number, vendor_id, job_id, phase, needed_by, deliver_to, notes, request_id, created_name)
    values (co, _next_no(co, 'po'), v_vendor, v_job, case when v_job is null then 'other' else coalesce(nullif(p->>'phase', ''), 'other') end, nullif(p->>'needed_by', '')::date,
      left(trim(coalesce(p->>'deliver_to', '')), 200), left(trim(coalesce(p->>'notes', '')), 2000), v_req, my_name()) returning id into v_id;
  end if;
  insert into po_lines (company_id, po_id, position, description, unit, qty, unit_cost)
  select co, v_id, x.n, left(trim(x.v->>'description'), 300), coalesce(nullif(left(trim(coalesce(x.v->>'unit', '')), 12), ''), 'ea'), round((x.v->>'qty')::numeric, 2), round(coalesce((x.v->>'unit_cost')::numeric, 0), 4)
  from jsonb_array_elements(p->'lines') with ordinality x(v, n);
  update purchase_orders set total = (select coalesce(sum(amount), 0) from po_lines where po_id = v_id) where id = v_id;
  return v_id;
end $$;

-- Move an order along: placed with the vendor, closed short, canceled, or put back.
create function public.po_set_status(p_id uuid, p_status text) returns void language plpgsql security definer set search_path = public as $$
declare o purchase_orders; v_recv numeric; v_left numeric;
begin
  perform _need('owner','pm','scheduler','accounting');
  select * into o from purchase_orders where id = p_id and company_id = my_company() for update;
  if not found then raise exception 'That purchase order wasn''t found.'; end if;
  select coalesce(sum(received_qty), 0), coalesce(sum(greatest(qty - received_qty, 0)), 0) into v_recv, v_left from po_lines where po_id = p_id;
  if p_status = 'ordered' and o.status = 'draft' then
    update purchase_orders set status = 'ordered', order_date = coalesce(order_date, (now() at time zone 'America/Chicago')::date) where id = p_id;
    if o.request_id is not null then update material_requests set status = 'ordered' where id = o.request_id and status = 'requested'; end if;
  elsif p_status = 'draft' and o.status = 'ordered' and v_recv = 0 then update purchase_orders set status = 'draft', order_date = null where id = p_id;
  elsif p_status = 'closed' and o.status in ('ordered','partial','received') then update purchase_orders set status = 'closed' where id = p_id;
  elsif p_status = 'open' and o.status = 'closed' then update purchase_orders set status = case when v_recv = 0 then 'ordered' when v_left > 0 then 'partial' else 'received' end where id = p_id;
  elsif p_status = 'canceled' and o.status in ('draft','ordered') and v_recv = 0 and not exists (select 1 from bills where po_id = p_id and status <> 'void') then update purchase_orders set status = 'canceled' where id = p_id;
  else raise exception 'This order can''t be moved to that from where it is.'; end if;
end $$;

-- Record what showed up: [{ line_id, qty }]. Never more than was ordered.
create function public.po_receive(p_id uuid, p_lines jsonb, p_on date default null, p_note text default '') returns void language plpgsql security definer set search_path = public as $$
declare o purchase_orders; l jsonb; ln po_lines; v_qty numeric; v_on date := coalesce(p_on, (now() at time zone 'America/Chicago')::date); n int := 0;
begin
  perform _need('owner','pm','scheduler','accounting');
  select * into o from purchase_orders where id = p_id and company_id = my_company() for update;
  if not found then raise exception 'That purchase order wasn''t found.'; end if;
  if o.status not in ('ordered','partial') then raise exception 'Only an order that has been placed and isn''t fully in can be received.'; end if;
  if jsonb_typeof(p_lines) is distinct from 'array' then raise exception 'Enter what was received.'; end if;
  for l in select * from jsonb_array_elements(p_lines) loop
    v_qty := round(coalesce((l->>'qty')::numeric, 0), 2);
    if v_qty = 0 then continue; end if;
    select * into ln from po_lines where id = (l->>'line_id')::uuid and po_id = p_id;
    if not found then raise exception 'That line isn''t on this order.'; end if;
    if v_qty < 0 or ln.received_qty + v_qty > ln.qty then raise exception '%: only % left to receive.', ln.description, ln.qty - ln.received_qty; end if;
    insert into po_receipts (company_id, po_id, line_id, qty, received_on, note, received_name) values (o.company_id, p_id, ln.id, v_qty, v_on, left(trim(coalesce(p_note, '')), 300), my_name());
    update po_lines set received_qty = received_qty + v_qty where id = ln.id;
    n := n + 1;
  end loop;
  if n = 0 then raise exception 'Enter a quantity on at least one line.'; end if;
  update purchase_orders set status = case when exists (select 1 from po_lines where po_id = p_id and received_qty < qty) then 'partial' else 'received' end where id = p_id;
  if o.request_id is not null and not exists (select 1 from po_lines where po_id = p_id and received_qty < qty) then update material_requests set status = 'delivered' where id = o.request_id and status in ('requested','ordered'); end if;
end $$;

-- Take back a receipt entered by mistake.
create function public.po_receipt_undo(p_receipt uuid) returns void language plpgsql security definer set search_path = public as $$
declare r po_receipts; ln po_lines;
begin
  perform _need('owner','pm','scheduler','accounting');
  select * into r from po_receipts where id = p_receipt and company_id = my_company();
  if not found then raise exception 'That receipt wasn''t found.'; end if;
  select * into ln from po_lines where id = r.line_id for update;
  if ln.received_qty - r.qty < ln.billed_qty then raise exception 'That quantity has already been billed. Void the bill first.'; end if;
  update po_lines set received_qty = received_qty - r.qty where id = ln.id;
  delete from po_receipts where id = r.id;
  update purchase_orders set status = case when not exists (select 1 from po_lines where po_id = r.po_id and received_qty > 0) then 'ordered' when exists (select 1 from po_lines where po_id = r.po_id and received_qty < qty) then 'partial' else 'received' end
    where id = r.po_id and status in ('ordered','partial','received');
end $$;

-- Enter the vendor's bill for what has been received and not yet billed, at the order's prices.
create function public.po_bill(p_id uuid, p jsonb) returns uuid language plpgsql security definer set search_path = public as $$
declare co uuid := my_company(); o purchase_orders; v_acct uuid; v_lines jsonb; v_bill uuid; v_freight numeric := round(coalesce(nullif(p->>'extra', '')::numeric, 0), 2);
begin
  perform _need('owner','accounting');
  select * into o from purchase_orders where id = p_id and company_id = co for update;
  if not found then raise exception 'That purchase order wasn''t found.'; end if;
  if o.status in ('draft','canceled') then raise exception 'Place the order before entering a bill for it.'; end if;
  perform _fin_starter(co);
  select coalesce((select default_account_id from vendors where id = o.vendor_id), (select id from fin_accounts where company_id = co and sys = 'materials')) into v_acct;
  select jsonb_agg(jsonb_build_object('account_id', v_acct, 'job_id', o.job_id, 'phase', o.phase, 'description', l.description || ' · ' || trim(to_char(l.received_qty - l.billed_qty, 'FM999999990.##'), '.') || ' ' || l.unit, 'amount', round((l.received_qty - l.billed_qty) * l.unit_cost, 2)) order by l.position)
    into v_lines from po_lines l where l.po_id = p_id and l.received_qty > l.billed_qty and round((l.received_qty - l.billed_qty) * l.unit_cost, 2) <> 0;
  if v_lines is null then raise exception 'Nothing has been received that isn''t already billed (or the lines have no prices).'; end if;
  if v_freight <> 0 then v_lines := v_lines || jsonb_build_array(jsonb_build_object('account_id', v_acct, 'job_id', o.job_id, 'phase', o.phase, 'description', coalesce(nullif(trim(p->>'extra_label'), ''), 'Tax and freight'), 'amount', v_freight)); end if;
  v_bill := bill_save(jsonb_build_object('vendor_id', o.vendor_id, 'kind', 'bill', 'number', coalesce(p->>'number', ''), 'bill_date', coalesce(nullif(p->>'bill_date', ''), ((now() at time zone 'America/Chicago')::date)::text),
    'due_date', coalesce(p->>'due_date', ''), 'notes', 'PO-' || o.number, 'lines', v_lines));
  update bills set po_id = p_id where id = v_bill;
  insert into po_billed (bill_id, line_id, company_id, qty) select v_bill, l.id, co, l.received_qty - l.billed_qty from po_lines l where l.po_id = p_id and l.received_qty > l.billed_qty;
  update po_lines set billed_qty = received_qty where po_id = p_id and received_qty > billed_qty;
  return v_bill;
end $$;

-- Tie a bill that was entered by hand to an order from the same vendor, or untie it.
create function public.bill_link_po(p_bill uuid, p_po uuid) returns void language plpgsql security definer set search_path = public as $$
declare co uuid := my_company(); b bills;
begin
  perform _need('owner','accounting');
  select * into b from bills where id = p_bill and company_id = co;
  if not found then raise exception 'That bill wasn''t found.'; end if;
  if p_po is not null and not exists (select 1 from purchase_orders where id = p_po and company_id = co and vendor_id = b.vendor_id and status not in ('draft','canceled')) then raise exception 'Choose a placed order from the same vendor.'; end if;
  update bills set po_id = p_po where id = p_bill;
end $$;

-- A voided or deleted bill gives its quantities back to the order so they can be billed again.
create function public._po_bill_void() returns trigger language plpgsql security definer set search_path = public as $$
begin
  if tg_op = 'UPDATE' and new.status = 'void' and old.status <> 'void' then
    delete from po_billed where bill_id = old.id;   -- the trigger below gives each quantity back
  end if;
  return new;
end $$;
create trigger po_bill_void after update of status on public.bills for each row execute function public._po_bill_void();
create function public._po_billed_gone() returns trigger language plpgsql security definer set search_path = public as $$
begin
  update po_lines set billed_qty = greatest(billed_qty - old.qty, 0) where id = old.line_id;
  return old;
end $$;
create trigger po_billed_gone after delete on public.po_billed for each row execute function public._po_billed_gone();

-- Sample data: two orders on the sample houses, one waiting on the supply house and one partly in.
create function public._demo_purchasing(p_co uuid) returns void language plpgsql security definer set search_path = public as $$
declare v uuid; j uuid[]; o uuid; l uuid;
begin
  if exists (select 1 from demo_rows where company_id = p_co and tbl = 'purchase_orders') then return; end if;
  select id into v from vendors where company_id = p_co and id in (select id from demo_rows where company_id = p_co and tbl = 'vendors') order by name limit 1;
  select array_agg(x.id) into j from (select jb.id from jobs jb where jb.company_id = p_co and jb.status not in ('closed','canceled') and jb.id in (select id from demo_rows where company_id = p_co and tbl = 'jobs') order by jb.number desc limit 2) x;
  if v is null or j is null then return; end if;
  insert into purchase_orders (company_id, number, vendor_id, job_id, phase, status, order_date, needed_by, deliver_to, created_name)
  values (p_co, _next_no(p_co, 'po'), v, j[1], 'rough', 'ordered', current_date - 2, current_date + 3, 'Jobsite, leave in garage', 'Sample data') returning id into o;
  insert into demo_rows (company_id, tbl, id) values (p_co, 'purchase_orders', o);
  insert into po_lines (company_id, po_id, position, description, unit, qty, unit_cost) values (p_co, o, 1, '12/2 NM-B cable, 250 ft', 'roll', 8, 92.50), (p_co, o, 2, '14/2 NM-B cable, 250 ft', 'roll', 6, 61.00), (p_co, o, 3, 'Single-gang nail-on box', 'ea', 140, 0.68), (p_co, o, 4, '200A main breaker panel, 40 space', 'ea', 1, 289.00);
  update purchase_orders set total = (select sum(amount) from po_lines where po_id = o) where id = o;
  insert into purchase_orders (company_id, number, vendor_id, job_id, phase, status, order_date, needed_by, deliver_to, created_name)
  values (p_co, _next_no(p_co, 'po'), v, j[array_length(j, 1)], 'trim', 'partial', current_date - 9, current_date - 2, 'Shop', 'Sample data') returning id into o;
  insert into demo_rows (company_id, tbl, id) values (p_co, 'purchase_orders', o);
  insert into po_lines (company_id, po_id, position, description, unit, qty, unit_cost, received_qty) values (p_co, o, 1, 'Decora duplex receptacle, white', 'ea', 90, 1.85, 90) returning id into l;
  insert into po_receipts (company_id, po_id, line_id, qty, received_on, received_name) values (p_co, o, l, 90, current_date - 4, 'Sample data');
  insert into po_lines (company_id, po_id, position, description, unit, qty, unit_cost, received_qty) values (p_co, o, 2, 'Decora switch, white', 'ea', 45, 2.10, 20) returning id into l;
  insert into po_receipts (company_id, po_id, line_id, qty, received_on, received_name) values (p_co, o, l, 20, current_date - 4, 'Sample data');
  insert into po_lines (company_id, po_id, position, description, unit, qty, unit_cost) values (p_co, o, 3, '6 in. LED recessed trim', 'ea', 32, 11.40);
  update purchase_orders set total = (select sum(amount) from po_lines where po_id = o) where id = o;
end $$;

create or replace function public.demo_load() returns jsonb language plpgsql security definer set search_path = public as $$
begin
  perform _demo_load_base();
  perform _demo_extras();
  perform _demo_billing(my_company());
  perform _demo_renewals(my_company());
  perform _demo_purchasing(my_company());
  delete from notifications where company_id = my_company() and created_at = now();
  return demo_status();
end $$;

create or replace function public.demo_clear() returns jsonb language plpgsql security definer set search_path = public as $$
declare co uuid := my_company();
begin
  perform _need('owner');
  delete from purchase_orders o where o.company_id = co and o.id in (select id from demo_rows where company_id = co and tbl = 'purchase_orders') and not exists (select 1 from bills b where b.po_id = o.id);
  delete from company_renewals where company_id = co and id in (select id from demo_rows where company_id = co and tbl = 'company_renewals');
  delete from bank_txns where company_id = co and id in (select id from demo_rows where company_id = co and tbl = 'bank_txns');
  update fin_accounts a set opening_balance = 0, opening_date = null where a.company_id = co and a.id in (select id from demo_rows where company_id = co and tbl = 'fin_opening')
    and not exists (select 1 from bank_txns t where t.account_id = a.id) and not exists (select 1 from bank_recons r where r.account_id = a.id);
  delete from bills where company_id = co and id in (select id from demo_rows where company_id = co and tbl = 'bills') and not exists (select 1 from bank_txns t where t.match_kind = 'bill' and t.match_id = bills.id);
  delete from vendors v where v.company_id = co and v.id in (select id from demo_rows where company_id = co and tbl = 'vendors') and not exists (select 1 from bills b where b.vendor_id = v.id) and not exists (select 1 from purchase_orders o where o.vendor_id = v.id);
  return _demo_clear_base();
end $$;

select public._demo_purchasing(c.company_id) from (select distinct company_id from public.demo_rows where tbl = 'jobs') c;

revoke execute on function public._po_json(public.purchase_orders), public._po_bill_void(), public._po_billed_gone(), public._demo_purchasing(uuid) from public, anon, authenticated;
revoke execute on function public.po_list(), public.po_vendors(), public.po_get(uuid), public.po_save(jsonb), public.po_set_status(uuid, text), public.po_receive(uuid, jsonb, date, text), public.po_receipt_undo(uuid), public.po_bill(uuid, jsonb), public.bill_link_po(uuid, uuid) from public, anon;
grant execute on function public.po_list(), public.po_vendors(), public.po_get(uuid), public.po_save(jsonb), public.po_set_status(uuid, text), public.po_receive(uuid, jsonb, date, text), public.po_receipt_undo(uuid), public.po_bill(uuid, jsonb), public.bill_link_po(uuid, uuid) to authenticated, service_role;
