-- Financials, part 1. This system is the company's book of record, kept on the accrual method (a cost counts on the
-- bill's date, not when it is paid); sales tax is not tracked. This part adds the chart of accounts, vendors, and
-- bills and receipts: each one uploaded, split across accounts and, where it belongs to one, a job. A line given to
-- a job shows up in that job's costs. Bank statements, reconciliation and the profit and loss reports build on this.
create table public.fin_accounts (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null default public.my_company() references public.companies(id) on delete cascade,
  code text not null check (code ~ '^[0-9A-Za-z.-]{1,12}$'), name text not null check (length(trim(name)) > 0),
  type text not null check (type in ('bank','credit_card','asset','liability','equity','income','cogs','expense')),
  sys text check (sys in ('ar','ap','income','materials','crews')),   -- accounts the system posts to by itself
  active boolean not null default true, created_at timestamptz not null default now(),
  unique (company_id, code)
);
create table public.vendors (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null default public.my_company() references public.companies(id) on delete cascade,
  name text not null check (length(trim(name)) > 0), contact text not null default '', phone text not null default '', email text not null default '', address text not null default '',
  terms_days int not null default 30 check (terms_days between 0 and 365),
  default_account_id uuid references public.fin_accounts(id) on delete set null,
  notes text not null default '', active boolean not null default true, created_at timestamptz not null default now()
);
create index vendors_company on public.vendors (company_id, name);
create index vendors_account on public.vendors (default_account_id);
create table public.bills (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies(id) on delete cascade,
  vendor_id uuid not null references public.vendors(id) on delete restrict,
  kind text not null default 'bill' check (kind in ('bill','receipt')),   -- a bill is paid later; a receipt was paid when it was bought
  number text not null default '', bill_date date not null, due_date date,
  total numeric(14,2) not null default 0,
  status text not null default 'open' check (status in ('open','paid','void')),
  paid_on date, paid_account_id uuid references public.fin_accounts(id) on delete restrict, paid_reference text not null default '',
  file_path text, file_name text, notes text not null default '',
  created_by uuid default auth.uid(), created_name text not null default '', created_at timestamptz not null default now(),
  check ((status = 'paid') = (paid_on is not null))
);
create index bills_company on public.bills (company_id, status, bill_date);
create index bills_vendor on public.bills (vendor_id);
create index bills_paid_account on public.bills (paid_account_id);
create table public.bill_lines (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies(id) on delete cascade,
  bill_id uuid not null references public.bills(id) on delete cascade,
  account_id uuid not null references public.fin_accounts(id) on delete restrict,
  job_id uuid references public.jobs(id) on delete restrict,
  phase text not null default 'other' check (phase in ('rough','trim','service','other')),
  description text not null default '', amount numeric(14,2) not null check (amount <> 0)
);
create index bill_lines_bill on public.bill_lines (bill_id);
create index bill_lines_job on public.bill_lines (job_id);
create index bill_lines_account on public.bill_lines (account_id);
create index bill_lines_company on public.bill_lines (company_id);
alter table public.job_costs add column bill_line_id uuid unique references public.bill_lines(id) on delete cascade;

alter table public.fin_accounts enable row level security;
create policy read on public.fin_accounts for select to authenticated using (company_id = (select my_company()) and (select my_role()) in ('owner','pm','accounting'));
create policy ins on public.fin_accounts for insert to authenticated with check (company_id = (select my_company()) and (select my_role()) in ('owner','accounting'));
create policy upd on public.fin_accounts for update to authenticated using (company_id = (select my_company()) and (select my_role()) in ('owner','accounting')) with check (company_id = (select my_company()));
alter table public.vendors enable row level security;
create policy read on public.vendors for select to authenticated using (company_id = (select my_company()) and (select my_role()) in ('owner','pm','accounting'));
create policy ins on public.vendors for insert to authenticated with check (company_id = (select my_company()) and (select my_role()) in ('owner','accounting'));
create policy upd on public.vendors for update to authenticated using (company_id = (select my_company()) and (select my_role()) in ('owner','accounting')) with check (company_id = (select my_company()));
alter table public.bills enable row level security;        -- read through fin_bills(); written through bill_save and bill_pay
alter table public.bill_lines enable row level security;

-- A standard contractor's chart of accounts, added the first time the books are opened. Rename and add from there.
create function public._fin_starter(p_company uuid) returns void language sql security definer set search_path = public as $$
  insert into fin_accounts (company_id, code, name, type, sys)
  select p_company, x.code, x.name, x.type, x.sys from (values
    ('1000', 'Operating checking', 'bank', null), ('1010', 'Savings', 'bank', null), ('1200', 'Accounts receivable', 'asset', 'ar'), ('1500', 'Vehicles and equipment', 'asset', null),
    ('2000', 'Accounts payable', 'liability', 'ap'), ('2100', 'Credit card', 'credit_card', null), ('2500', 'Loans payable', 'liability', null),
    ('3000', 'Owner''s equity', 'equity', null), ('3100', 'Owner draws', 'equity', null),
    ('4000', 'Contract income', 'income', 'income'), ('4900', 'Other income', 'income', null),
    ('5000', 'Materials', 'cogs', 'materials'), ('5100', 'Crews and subcontractors', 'cogs', 'crews'), ('5200', 'Permits and inspection fees', 'cogs', null), ('5300', 'Equipment rental', 'cogs', null), ('5400', 'Job labor', 'cogs', null),
    ('6000', 'Vehicle and fuel', 'expense', null), ('6100', 'Tools and small equipment', 'expense', null), ('6200', 'Insurance', 'expense', null), ('6300', 'Office and software', 'expense', null),
    ('6400', 'Rent and utilities', 'expense', null), ('6500', 'Professional fees', 'expense', null), ('6600', 'Meals', 'expense', null), ('6700', 'Bank fees and interest', 'expense', null), ('6900', 'Other expense', 'expense', null)
  ) x(code, name, type, sys) where not exists (select 1 from fin_accounts where company_id = p_company)
$$;

-- A bill line that belongs to a job is a cost on that job (Costs tab), kept in step with the bill.
create function public._bill_line_cost() returns trigger language plpgsql security definer set search_path = public as $$
declare b bills; a fin_accounts; v text;
begin
  if tg_op = 'DELETE' then return old; end if;
  select * into b from bills where id = new.bill_id; select * into a from fin_accounts where id = new.account_id; select name into v from vendors where id = b.vendor_id;
  if new.job_id is null or b.status = 'void' then delete from job_costs where bill_line_id = new.id; return new; end if;
  insert into job_costs (company_id, job_id, phase, kind, vendor, description, amount, cost_date, bill_line_id)
  values (new.company_id, new.job_id, new.phase, case when a.sys = 'materials' then 'material' else 'other' end, coalesce(v, ''), left(coalesce(nullif(new.description, ''), a.name) || case when b.number <> '' then ' (bill ' || b.number || ')' else '' end, 300), new.amount, b.bill_date, new.id)
  on conflict (bill_line_id) do update set job_id = excluded.job_id, phase = excluded.phase, kind = excluded.kind, vendor = excluded.vendor, description = excluded.description, amount = excluded.amount, cost_date = excluded.cost_date;
  return new;
end $$;
create trigger bill_line_cost after insert or update on public.bill_lines for each row execute function public._bill_line_cost();

-- Everything the books screen needs in one read: accounts, vendors, and the bills with their lines.
create function public.fin_bills() returns jsonb language plpgsql security definer set search_path = public as $$
declare co uuid := my_company();
begin
  perform _need('owner','pm','accounting');
  perform _fin_starter(co);
  return jsonb_build_object('can_write', has_role('owner','accounting'),
    'accounts', (select coalesce(jsonb_agg(to_jsonb(a) - 'company_id' order by a.code), '[]') from fin_accounts a where a.company_id = co),
    'vendors', (select coalesce(jsonb_agg(to_jsonb(v) - 'company_id' order by v.name), '[]') from vendors v where v.company_id = co),
    'jobs', (select coalesce(jsonb_agg(jsonb_build_object('id', j.id, 'number', j.number, 'name', j.name, 'status', j.status) order by j.number desc), '[]') from jobs j where j.company_id = co),
    'bills', (select coalesce(jsonb_agg(to_jsonb(b) - 'company_id' || jsonb_build_object('vendor', (select name from vendors v where v.id = b.vendor_id),
        'lines', (select coalesce(jsonb_agg(jsonb_build_object('id', l.id, 'account_id', l.account_id, 'job_id', l.job_id, 'phase', l.phase, 'description', l.description, 'amount', l.amount) order by l.id), '[]') from bill_lines l where l.bill_id = b.id))
        order by b.bill_date desc, b.created_at desc), '[]') from bills b where b.company_id = co));
end $$;

-- Save a bill or receipt with its lines in one step. A receipt is paid on its own date from the account given.
create function public.bill_save(p jsonb) returns uuid language plpgsql security definer set search_path = public as $$
declare co uuid := my_company(); v_id uuid := nullif(p->>'id', '')::uuid; b bills; v vendors; v_kind text := coalesce(p->>'kind', 'bill'); v_date date := (p->>'bill_date')::date; v_pay uuid := nullif(p->>'paid_account_id', '')::uuid; l jsonb; v_total numeric := 0;
begin
  perform _need('owner','accounting');
  select * into v from vendors where id = nullif(p->>'vendor_id', '')::uuid and company_id = co;
  if not found then raise exception 'Choose the vendor.'; end if;
  if v_kind not in ('bill','receipt') then raise exception 'Choose a bill or a receipt.'; end if;
  if v_date is null then raise exception 'Enter the date on the bill.'; end if;
  if jsonb_typeof(p->'lines') is distinct from 'array' or jsonb_array_length(p->'lines') = 0 then raise exception 'Add at least one line: what it was for and the amount.'; end if;
  if v_kind = 'receipt' and not exists (select 1 from fin_accounts where id = v_pay and company_id = co and type in ('bank','credit_card')) then raise exception 'Say which bank account or card paid for it.'; end if;
  for l in select * from jsonb_array_elements(p->'lines') loop
    if not exists (select 1 from fin_accounts a where a.id = nullif(l->>'account_id', '')::uuid and a.company_id = co and a.type in ('cogs','expense','asset')) then raise exception 'Each line needs a cost or expense account.'; end if;
    if nullif(l->>'job_id', '') is not null and not exists (select 1 from jobs where id = (l->>'job_id')::uuid and company_id = co) then raise exception 'That job wasn''t found.'; end if;
    if coalesce((l->>'amount')::numeric, 0) = 0 then raise exception 'Each line needs an amount.'; end if;
    v_total := v_total + round((l->>'amount')::numeric, 2);
  end loop;
  if v_id is not null then
    select * into b from bills where id = v_id and company_id = co;
    if not found then raise exception 'That bill wasn''t found.'; end if;
    if b.status = 'void' then raise exception 'A void bill can''t be changed.'; end if;
    if b.status = 'paid' and b.kind = 'bill' and v_total <> b.total then raise exception 'This bill is paid. Its total can''t change; void it and enter it again if it was wrong.'; end if;
    update bills set vendor_id = v.id, number = left(trim(coalesce(p->>'number', '')), 60), bill_date = v_date, due_date = coalesce(nullif(p->>'due_date', '')::date, v_date + v.terms_days), total = v_total,
      file_path = case when p ? 'file_path' then nullif(p->>'file_path', '') else file_path end, file_name = case when p ? 'file_path' then nullif(p->>'file_name', '') else file_name end,
      notes = left(trim(coalesce(p->>'notes', '')), 2000),
      paid_on = case when kind = 'receipt' then v_date else paid_on end, paid_account_id = case when kind = 'receipt' then v_pay else paid_account_id end where id = v_id;
    delete from bill_lines where bill_id = v_id;
  else
    insert into bills (company_id, vendor_id, kind, number, bill_date, due_date, total, status, paid_on, paid_account_id, file_path, file_name, notes, created_name)
    values (co, v.id, v_kind, left(trim(coalesce(p->>'number', '')), 60), v_date, case when v_kind = 'bill' then coalesce(nullif(p->>'due_date', '')::date, v_date + v.terms_days) end, v_total,
      case when v_kind = 'receipt' then 'paid' else 'open' end, case when v_kind = 'receipt' then v_date end, case when v_kind = 'receipt' then v_pay end,
      nullif(p->>'file_path', ''), nullif(p->>'file_name', ''), left(trim(coalesce(p->>'notes', '')), 2000), my_name())
    returning id into v_id;
  end if;
  insert into bill_lines (company_id, bill_id, account_id, job_id, phase, description, amount)
  select co, v_id, (x->>'account_id')::uuid, nullif(x->>'job_id', '')::uuid, case when nullif(x->>'job_id', '') is null then 'other' else coalesce(nullif(x->>'phase', ''), 'other') end, left(trim(coalesce(x->>'description', '')), 300), round((x->>'amount')::numeric, 2)
  from jsonb_array_elements(p->'lines') x;
  return v_id;
end $$;

create function public.bill_pay(p_id uuid, p_on date, p_account uuid, p_reference text default '') returns void language plpgsql security definer set search_path = public as $$
begin
  perform _need('owner','accounting');
  if p_on is null then raise exception 'Enter the date it was paid.'; end if;
  if not exists (select 1 from fin_accounts where id = p_account and company_id = my_company() and type in ('bank','credit_card')) then raise exception 'Say which bank account or card paid it.'; end if;
  update bills set status = 'paid', paid_on = p_on, paid_account_id = p_account, paid_reference = left(trim(coalesce(p_reference, '')), 80) where id = p_id and company_id = my_company() and status = 'open';
  if not found then raise exception 'Only an open bill can be paid.'; end if;
end $$;

-- Undo a payment entered by mistake, or void a bill entered by mistake (its job costs come off with it).
create function public.bill_undo(p_id uuid, p_void boolean) returns void language plpgsql security definer set search_path = public as $$
declare b bills;
begin
  perform _need('owner','accounting');
  select * into b from bills where id = p_id and company_id = my_company();
  if not found then raise exception 'That bill wasn''t found.'; end if;
  if p_void then
    if b.status = 'void' then raise exception 'It is already void.'; end if;
    update bills set status = 'void', paid_on = null, paid_account_id = null where id = p_id;
    delete from job_costs where bill_line_id in (select id from bill_lines where bill_id = p_id);
  else
    if b.status <> 'paid' or b.kind = 'receipt' then raise exception 'Only a paid bill can go back to open.'; end if;
    update bills set status = 'open', paid_on = null, paid_account_id = null, paid_reference = '' where id = p_id;
  end if;
end $$;

create or replace function public._file_ok(p_name text, p_write boolean) returns boolean language plpgsql stable security definer set search_path = public as $$
declare f text[] := storage.foldername(p_name); v_role text := my_role();
begin
  if v_role is null or array_length(f, 1) < 3 or f[1] <> my_company()::text then return false; end if;
  if f[2] = 'jobs' then
    return (v_role in ('owner','estimator','pm','scheduler','accounting','employee') and exists (select 1 from jobs where id::text = f[3] and company_id = my_company()))
        or (v_role = 'crew_lead' and not p_write and exists (select 1 from work_orders w where w.job_id::text = f[3] and w.crew_id = my_crew() and w.status not in ('draft','void')));
  elsif f[2] = 'leads' then
    return (v_role in ('owner','estimator','pm') or (not p_write and v_role in ('scheduler','accounting'))) and exists (select 1 from leads where id::text = f[3] and company_id = my_company())
        or (not p_write and v_role in ('employee','crew_lead') and exists (select 1 from jobs j where j.lead_id::text = f[3] and j.company_id = my_company()
              and (v_role = 'employee' or exists (select 1 from work_orders w where w.job_id = j.id and w.crew_id = my_crew() and w.status not in ('draft','void')))));
  elsif f[2] = 'wo' then
    return exists (select 1 from work_orders w where w.id::text = f[3] and _can_see_wo(w.id));
  elsif f[2] = 'bills' then
    return v_role in ('owner','accounting') or (not p_write and v_role = 'pm');
  elsif f[2] = 'crews' then
    return (v_role in ('owner','pm','scheduler','accounting') and exists (select 1 from crews where id::text = f[3] and company_id = my_company()))
        or (v_role = 'crew_lead' and f[3] = my_crew()::text);
  end if;
  return false;
end $$;

revoke execute on function public._fin_starter(uuid), public._bill_line_cost() from public, anon, authenticated;
revoke execute on function public.fin_bills(), public.bill_save(jsonb), public.bill_pay(uuid, date, uuid, text), public.bill_undo(uuid, boolean) from public, anon;
grant execute on function public.fin_bills(), public.bill_save(jsonb), public.bill_pay(uuid, date, uuid, text), public.bill_undo(uuid, boolean) to authenticated, service_role;
revoke all on public.bills, public.bill_lines from anon, authenticated;
revoke all on public.fin_accounts, public.vendors from anon;
