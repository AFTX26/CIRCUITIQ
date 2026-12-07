-- Financials, part 3: profit and loss, and reconciling an account to its statement. The profit and loss is worked out
-- from the documents themselves, on the accrual method, so it can never drift from them:
--   income      a customer invoice, on its issue date
--   job costs   a crew or individual's invoice when the work is approved; an inspection fee when the walk is signed
--               off; a bill or receipt line, on the bill's date; a cost typed on a job; in-house hours from the time
--               clock at the employee's cost per hour
--   overhead    bill and receipt lines with no job, and statement lines put straight to an expense account
-- Reconciling: with an opening balance set, the opening balance plus every statement line through a date has to equal
-- the ending balance printed on the bank's statement, and no line through that date may still be waiting for review.
alter table public.fin_accounts drop constraint fin_accounts_sys_check;
alter table public.fin_accounts add constraint fin_accounts_sys_check check (sys in ('ar','ap','income','materials','crews','labor','job_other'));
alter table public.fin_accounts add column opening_balance numeric(14,2) not null default 0;
alter table public.fin_accounts add column opening_date date;

create table public.bank_recons (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies(id) on delete cascade,
  account_id uuid not null references public.fin_accounts(id) on delete restrict,
  statement_date date not null, statement_balance numeric(14,2) not null, lines int not null default 0,
  created_by uuid default auth.uid(), created_name text not null default '', created_at timestamptz not null default now(),
  unique (account_id, statement_date)
);
create index bank_recons_company on public.bank_recons (company_id);
alter table public.bank_recons enable row level security;    -- no policies: read and written through the functions below

-- The accounts the system posts to by itself are there for every company: in-house labor and other job costs join the
-- ones from part 1. A company whose chart was made before this gets them the next time its books are opened.
create or replace function public._fin_starter(p_company uuid) returns void language plpgsql security definer set search_path = public as $$
begin
  insert into fin_accounts (company_id, code, name, type, sys)
  select p_company, x.code, x.name, x.type, x.sys from (values
    ('1000', 'Operating checking', 'bank', null), ('1010', 'Savings', 'bank', null), ('1200', 'Accounts receivable', 'asset', 'ar'), ('1500', 'Vehicles and equipment', 'asset', null),
    ('2000', 'Accounts payable', 'liability', 'ap'), ('2100', 'Credit card', 'credit_card', null), ('2500', 'Loans payable', 'liability', null),
    ('3000', 'Owner''s equity', 'equity', null), ('3100', 'Owner draws', 'equity', null),
    ('4000', 'Contract income', 'income', 'income'), ('4900', 'Other income', 'income', null),
    ('5000', 'Materials', 'cogs', 'materials'), ('5100', 'Crews and subcontractors', 'cogs', 'crews'), ('5200', 'Permits and inspection fees', 'cogs', null), ('5300', 'Equipment rental', 'cogs', null), ('5400', 'Job labor', 'cogs', 'labor'),
    ('5900', 'Other job costs', 'cogs', 'job_other'),
    ('6000', 'Vehicle and fuel', 'expense', null), ('6100', 'Tools and small equipment', 'expense', null), ('6200', 'Insurance', 'expense', null), ('6300', 'Office and software', 'expense', null),
    ('6400', 'Rent and utilities', 'expense', null), ('6500', 'Professional fees', 'expense', null), ('6600', 'Meals', 'expense', null), ('6700', 'Bank fees and interest', 'expense', null), ('6900', 'Other expense', 'expense', null)
  ) x(code, name, type, sys) where not exists (select 1 from fin_accounts where company_id = p_company);
  if not exists (select 1 from fin_accounts where company_id = p_company and sys = 'labor') then
    update fin_accounts set sys = 'labor' where id = (select id from fin_accounts where company_id = p_company and type = 'cogs' and sys is null and (code = '5400' or name ilike '%labor%') order by (code = '5400') desc, code limit 1);
    if not found then insert into fin_accounts (company_id, code, name, type, sys) values (p_company, 'JOB-LABOR', 'Job labor', 'cogs', 'labor') on conflict do nothing; end if;
  end if;
  if not exists (select 1 from fin_accounts where company_id = p_company and sys = 'job_other') then
    insert into fin_accounts (company_id, code, name, type, sys) values (p_company, case when exists (select 1 from fin_accounts where company_id = p_company and code = '5900') then 'JOB-OTHER' else '5900' end, 'Other job costs', 'cogs', 'job_other') on conflict do nothing;
  end if;
end $$;

-- Every line of income, job cost and overhead, from the documents. amount is in the account's own direction: income
-- earned, or cost incurred (a credit memo or refund is negative).
create function public._pnl_lines(p_company uuid) returns table (d date, account_id uuid, job_id uuid, amount numeric, source text, label text, ref uuid) language sql stable security definer set search_path = public as $$
  with sys as (select a.sys, a.id from fin_accounts a where a.company_id = p_company and a.sys is not null)
  select n.issue_date, (select id from sys where sys = 'income'), n.job_id, n.total, 'invoice', 'Invoice INV-' || n.number, n.id from invoices n where n.company_id = p_company and n.status in ('sent','paid') and n.total <> 0
  union all
  select (i.created_at at time zone 'America/Chicago')::date, (select id from sys where sys = 'crews'), w.job_id, i.amount, 'crew_invoice', 'Crew invoice ' || i.number || ': ' || c.name, i.id
  from crew_invoices i join work_orders w on w.id = i.work_order_id join crews c on c.id = i.crew_id where i.company_id = p_company and i.status <> 'void' and i.amount <> 0
  union all
  select (w.signed_at at time zone 'America/Chicago')::date, (select id from sys where sys = 'crews'), w.job_id, w.fee, 'fee', 'Inspection fee: ' || coalesce(nullif(p.full_name, ''), p.email), w.id
  from work_inspections w join profiles p on p.id = w.assigned_to where w.company_id = p_company and w.status = 'done' and w.fee > 0
  union all
  select b.bill_date, l.account_id, l.job_id, l.amount, 'bill', (case b.kind when 'receipt' then 'Receipt: ' else 'Bill: ' end) || v.name || case when b.number <> '' then ' ' || b.number else '' end || case when l.description <> '' then ' · ' || l.description else '' end, b.id
  from bill_lines l join bills b on b.id = l.bill_id join vendors v on v.id = b.vendor_id join fin_accounts a on a.id = l.account_id where b.company_id = p_company and b.status <> 'void' and a.type in ('income','cogs','expense')
  union all
  select k.cost_date, (select id from sys where sys = case k.kind when 'material' then 'materials' else 'job_other' end), k.job_id, k.amount, 'job_cost', 'Job cost: ' || coalesce(nullif(k.vendor, ''), 'entered on the job') || case when k.description <> '' then ' · ' || k.description else '' end, k.id
  from job_costs k where k.company_id = p_company and k.bill_line_id is null
  union all
  select (e.clock_in at time zone 'America/Chicago')::date, (select id from sys where sys = 'labor'), e.job_id, round(e.hours * e.hourly_cost, 2), 'time', 'Time clock: ' || coalesce(nullif(p.full_name, ''), p.email) || ' · ' || e.hours || ' h', e.id
  from time_entries e join profiles p on p.id = e.employee_id where e.company_id = p_company and e.clock_out is not null and e.hours * e.hourly_cost <> 0
  union all
  select t.txn_date, t.category_account_id, null::uuid, case a.type when 'income' then t.amount else -t.amount end, 'bank', 'Bank: ' || t.description, t.id
  from bank_txns t join fin_accounts a on a.id = t.category_account_id where t.company_id = p_company and t.match_kind = 'category' and a.type in ('income','cogs','expense')
$$;

-- The profit and loss for a period, for the whole company or one job, with a line per job when it is the company's.
create function public.fin_pnl(p_from date, p_to date, p_job uuid default null) returns jsonb language plpgsql security definer set search_path = public as $$
declare co uuid := my_company(); v jsonb; v_jobs jsonb;
begin
  perform _need('owner','pm','accounting');
  if p_from is null or p_to is null or p_to < p_from then raise exception 'Choose the period.'; end if;
  perform _fin_starter(co);
  select coalesce(jsonb_agg(jsonb_build_object('id', a.id, 'code', a.code, 'name', a.name, 'type', a.type, 'amount', x.amount) order by a.type = 'income' desc, a.type = 'cogs' desc, a.code), '[]') into v
  from (select l.account_id, sum(l.amount) as amount from _pnl_lines(co) l where l.d between p_from and p_to and l.account_id is not null and (p_job is null or l.job_id = p_job) group by 1 having sum(l.amount) <> 0) x join fin_accounts a on a.id = x.account_id;
  if p_job is null then
    select coalesce(jsonb_agg(jsonb_build_object('job_id', j.id, 'number', j.number, 'name', j.name, 'customer', (select name from customers c where c.id = j.customer_id), 'income', x.income, 'cost', x.cost) order by j.number desc), '[]') into v_jobs
    from (select l.job_id, sum(l.amount) filter (where a.type = 'income') as income, sum(l.amount) filter (where a.type <> 'income') as cost
          from _pnl_lines(co) l join fin_accounts a on a.id = l.account_id where l.d between p_from and p_to and l.job_id is not null group by 1) x join jobs j on j.id = x.job_id;
  end if;
  return jsonb_build_object('from', p_from, 'to', p_to, 'job_id', p_job, 'accounts', v, 'jobs', coalesce(v_jobs, '[]'),
    'job_list', (select coalesce(jsonb_agg(jsonb_build_object('id', j.id, 'number', j.number, 'name', j.name) order by j.number desc), '[]') from jobs j where j.company_id = co));
end $$;

-- What makes up one account's figure: the documents behind it.
create function public.fin_ledger(p_from date, p_to date, p_account uuid, p_job uuid default null) returns jsonb language plpgsql security definer set search_path = public as $$
declare co uuid := my_company();
begin
  perform _need('owner','pm','accounting');
  return (select coalesce(jsonb_agg(jsonb_build_object('date', x.d, 'amount', x.amount, 'source', x.source, 'label', x.label, 'ref', x.ref, 'job_id', x.job_id, 'job', (select 'J-' || j.number || ' ' || j.name from jobs j where j.id = x.job_id)) order by x.d, x.label), '[]')
    from (select * from _pnl_lines(co) l where l.d between p_from and p_to and l.account_id = p_account and (p_job is null or l.job_id = p_job) order by l.d, l.label limit 2000) x);
end $$;

-- Reconciling. Balances are entered the way the statement prints them: money in the bank for a bank account, the
-- amount owed for a card.
create function public.bank_recon_get(p_account uuid) returns jsonb language plpgsql stable security definer set search_path = public as $$
declare a fin_accounts; s int;
begin
  perform _need('owner','pm','accounting');
  select * into a from fin_accounts where id = p_account and company_id = my_company() and type in ('bank','credit_card');
  if not found then raise exception 'Choose a bank account or card.'; end if;
  s := case a.type when 'credit_card' then -1 else 1 end;
  return jsonb_build_object('type', a.type, 'opening_balance', a.opening_balance, 'opening_date', a.opening_date,
    'balance', a.opening_balance + s * coalesce((select sum(amount) from bank_txns where account_id = a.id and (a.opening_date is null or txn_date > a.opening_date)), 0),
    'through', (select max(txn_date) from bank_txns where account_id = a.id),
    'history', (select coalesce(jsonb_agg(jsonb_build_object('date', r.statement_date, 'balance', r.statement_balance, 'lines', r.lines, 'by', r.created_name, 'at', r.created_at) order by r.statement_date desc), '[]') from bank_recons r where r.account_id = a.id));
end $$;

create function public.bank_opening_set(p_account uuid, p_date date, p_balance numeric) returns void language plpgsql security definer set search_path = public as $$
begin
  perform _need('owner','accounting');
  if p_date is null or p_balance is null then raise exception 'Enter the date and the balance on that date.'; end if;
  if exists (select 1 from bank_recons where account_id = p_account) then raise exception 'This account has been reconciled from its opening balance, so the opening balance can''t change now.'; end if;
  update fin_accounts set opening_balance = round(p_balance, 2), opening_date = p_date where id = p_account and company_id = my_company() and type in ('bank','credit_card');
  if not found then raise exception 'Choose a bank account or card.'; end if;
end $$;

create function public.bank_reconcile(p_account uuid, p_date date, p_balance numeric) returns jsonb language plpgsql security definer set search_path = public as $$
declare a fin_accounts; s int; v_calc numeric; n int; v_lines int;
begin
  perform _need('owner','accounting');
  select * into a from fin_accounts where id = p_account and company_id = my_company() and type in ('bank','credit_card');
  if not found then raise exception 'Choose a bank account or card.'; end if;
  if p_date is null or p_balance is null then raise exception 'Enter the statement''s ending date and ending balance.'; end if;
  if a.opening_date is null then raise exception 'Set this account''s opening balance first.'; end if;
  if p_date <= a.opening_date then raise exception 'The statement has to end after the opening balance date.'; end if;
  s := case a.type when 'credit_card' then -1 else 1 end;
  select a.opening_balance + s * coalesce(sum(amount), 0), count(*) into v_calc, v_lines from bank_txns where account_id = a.id and txn_date > a.opening_date and txn_date <= p_date;
  select count(*) into n from bank_txns where account_id = a.id and status = 'review' and txn_date > a.opening_date and txn_date <= p_date;
  if v_calc <> round(p_balance, 2) then
    return jsonb_build_object('ok', false, 'computed', v_calc, 'difference', round(p_balance, 2) - v_calc, 'review', n, 'lines', v_lines);
  end if;
  if n > 0 then return jsonb_build_object('ok', false, 'computed', v_calc, 'difference', 0, 'review', n, 'lines', v_lines); end if;
  insert into bank_recons (company_id, account_id, statement_date, statement_balance, lines, created_name) values (a.company_id, a.id, p_date, round(p_balance, 2), v_lines, my_name())
  on conflict (account_id, statement_date) do update set statement_balance = excluded.statement_balance, lines = excluded.lines, created_name = excluded.created_name, created_at = now();
  return jsonb_build_object('ok', true, 'computed', v_calc, 'difference', 0, 'review', 0, 'lines', v_lines);
end $$;

revoke execute on function public._pnl_lines(uuid) from public, anon, authenticated;
revoke execute on function public.fin_pnl(date, date, uuid), public.fin_ledger(date, date, uuid, uuid), public.bank_recon_get(uuid), public.bank_opening_set(uuid, date, numeric), public.bank_reconcile(uuid, date, numeric) from public, anon;
grant execute on function public.fin_pnl(date, date, uuid), public.fin_ledger(date, date, uuid, uuid), public.bank_recon_get(uuid), public.bank_opening_set(uuid, date, numeric), public.bank_reconcile(uuid, date, numeric) to authenticated, service_role;
revoke all on public.bank_recons from anon, authenticated;
