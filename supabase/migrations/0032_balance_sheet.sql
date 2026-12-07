-- Financials, part 4: the balance sheet. Every document is posted both ways (a debit and a credit) into one general
-- ledger that is worked out, never stored, so it always balances and can't drift from the documents:
--   an invoice              receivables up, income up            its payment        receivables down, payments in transit up
--   a bill or receipt       its accounts up, payables up         its payment        payables down, payments in transit down
--   a crew invoice or fee   crew cost up, crew pay owed up       its payment        crew pay owed down, payments in transit down
--   time-clock hours        job labor up, payroll clearing up    (payroll paid from the bank is put to payroll clearing)
--   a statement line        the bank or card, against payments in transit when matched to a document, the account it
--                           was put to, or "not yet explained" while it waits or is set aside
--   a cost typed on a job   job cost up, against "not yet explained" (nothing says how it was paid)
-- "Payments in transit" is therefore what the books say was paid or received that no statement line shows yet.
alter table public.fin_accounts drop constraint fin_accounts_sys_check;
alter table public.fin_accounts add constraint fin_accounts_sys_check check (sys in ('ar','ap','income','materials','crews','labor','job_other','crew_pay','payroll','clearing','suspense','opening'));

create or replace function public._fin_starter(p_company uuid) returns void language plpgsql security definer set search_path = public as $$
declare r record;
begin
  insert into fin_accounts (company_id, code, name, type, sys)
  select p_company, x.code, x.name, x.type, x.sys from (values
    ('1000', 'Operating checking', 'bank', null), ('1010', 'Savings', 'bank', null), ('1200', 'Accounts receivable', 'asset', 'ar'), ('1500', 'Vehicles and equipment', 'asset', null),
    ('2000', 'Accounts payable', 'liability', 'ap'), ('2100', 'Credit card', 'credit_card', null), ('2500', 'Loans payable', 'liability', null),
    ('3000', 'Owner''s equity', 'equity', null), ('3100', 'Owner draws', 'equity', null),
    ('4000', 'Contract income', 'income', 'income'), ('4900', 'Other income', 'income', null),
    ('5000', 'Materials', 'cogs', 'materials'), ('5100', 'Crews and subcontractors', 'cogs', 'crews'), ('5200', 'Permits and inspection fees', 'cogs', null), ('5300', 'Equipment rental', 'cogs', null), ('5400', 'Job labor', 'cogs', 'labor'),
    ('6000', 'Vehicle and fuel', 'expense', null), ('6100', 'Tools and small equipment', 'expense', null), ('6200', 'Insurance', 'expense', null), ('6300', 'Office and software', 'expense', null),
    ('6400', 'Rent and utilities', 'expense', null), ('6500', 'Professional fees', 'expense', null), ('6600', 'Meals', 'expense', null), ('6700', 'Bank fees and interest', 'expense', null), ('6900', 'Other expense', 'expense', null)
  ) x(code, name, type, sys) where not exists (select 1 from fin_accounts where company_id = p_company);
  if not exists (select 1 from fin_accounts where company_id = p_company and sys = 'labor') then
    update fin_accounts set sys = 'labor' where id = (select id from fin_accounts where company_id = p_company and type = 'cogs' and sys is null and (code = '5400' or name ilike '%labor%') order by (code = '5400') desc, code limit 1);
  end if;
  -- the accounts the system posts to by itself; a chart made before one of them existed gets it here
  for r in select * from (values ('labor', '5400', 'Job labor', 'cogs'), ('job_other', '5900', 'Other job costs', 'cogs'), ('clearing', '1100', 'Payments in transit', 'asset'), ('suspense', '1900', 'Not yet explained', 'asset'),
      ('crew_pay', '2050', 'Crew pay owed', 'liability'), ('payroll', '2200', 'Payroll clearing', 'liability'), ('opening', '3900', 'Opening balances', 'equity')) v(sys, code, name, type) loop
    if not exists (select 1 from fin_accounts where company_id = p_company and sys = r.sys) then
      insert into fin_accounts (company_id, code, name, type, sys)
      values (p_company, case when exists (select 1 from fin_accounts where company_id = p_company and code = r.code) then 'SYS-' || upper(r.sys) else r.code end, r.name, r.type, r.sys) on conflict do nothing;
    end if;
  end loop;
end $$;

-- The general ledger. amount is a debit when positive and a credit when negative; every document's rows add to zero.
create function public._gl_lines(p_company uuid) returns table (d date, account_id uuid, job_id uuid, amount numeric, source text, label text, ref uuid) language sql stable security definer set search_path = public as $$
  with s as (select (select id from fin_accounts where company_id = p_company and sys = 'ar') ar, (select id from fin_accounts where company_id = p_company and sys = 'ap') ap,
      (select id from fin_accounts where company_id = p_company and sys = 'crew_pay') crew_pay, (select id from fin_accounts where company_id = p_company and sys = 'payroll') payroll,
      (select id from fin_accounts where company_id = p_company and sys = 'clearing') clearing, (select id from fin_accounts where company_id = p_company and sys = 'suspense') suspense,
      (select id from fin_accounts where company_id = p_company and sys = 'opening') opening),
  p as (select l.*, a.type from _pnl_lines(p_company) l join fin_accounts a on a.id = l.account_id where l.source not in ('bill','bank'))
  -- income and costs that come from the documents, and the other side of each
  select p.d, p.account_id, p.job_id, case p.type when 'income' then -p.amount else p.amount end, p.source, p.label, p.ref from p
  union all
  select p.d, case p.source when 'invoice' then s.ar when 'crew_invoice' then s.crew_pay when 'fee' then s.crew_pay when 'time' then s.payroll else s.suspense end, null::uuid, case p.type when 'income' then p.amount else -p.amount end, p.source, p.label, p.ref from p, s
  -- bills and receipts: every line to its account, the total to payables
  union all
  select b.bill_date, l.account_id, l.job_id, l.amount, 'bill', (case b.kind when 'receipt' then 'Receipt: ' else 'Bill: ' end) || v.name || case when b.number <> '' then ' ' || b.number else '' end || case when l.description <> '' then ' · ' || l.description else '' end, b.id
  from bill_lines l join bills b on b.id = l.bill_id join vendors v on v.id = b.vendor_id where b.company_id = p_company and b.status <> 'void'
  union all
  select b.bill_date, s.ap, null::uuid, -(select coalesce(sum(l.amount), 0) from bill_lines l where l.bill_id = b.id), 'bill', (case b.kind when 'receipt' then 'Receipt: ' else 'Bill: ' end) || v.name || case when b.number <> '' then ' ' || b.number else '' end, b.id
  from bills b join vendors v on v.id = b.vendor_id, s where b.company_id = p_company and b.status <> 'void'
  -- payments recorded in the books, against payments in transit
  union all
  select b.paid_on, x.acct, null::uuid, x.sgn * b.total, 'bill_paid', 'Paid: ' || v.name || case when b.number <> '' then ' ' || b.number else '' end, b.id
  from bills b join vendors v on v.id = b.vendor_id, s, lateral (values (s.ap, 1), (s.clearing, -1)) x(acct, sgn) where b.company_id = p_company and b.status = 'paid' and b.paid_on is not null
  union all
  select coalesce(n.paid_on, n.issue_date), x.acct, null::uuid, x.sgn * n.paid_amount, 'invoice_paid', 'Received: invoice INV-' || n.number, n.id
  from invoices n, s, lateral (values (s.clearing, 1), (s.ar, -1)) x(acct, sgn) where n.company_id = p_company and n.status in ('sent','paid') and n.paid_amount <> 0
  union all
  select (coalesce(i.paid_at, i.created_at) at time zone 'America/Chicago')::date, x.acct, null::uuid, x.sgn * i.amount, 'crew_paid', 'Paid: crew invoice ' || i.number || ': ' || c.name, i.id
  from crew_invoices i join crews c on c.id = i.crew_id, s, lateral (values (s.crew_pay, 1), (s.clearing, -1)) x(acct, sgn) where i.company_id = p_company and i.status = 'paid' and i.amount <> 0
  union all
  select (w.fee_paid_at at time zone 'America/Chicago')::date, x.acct, null::uuid, x.sgn * w.fee, 'fee_paid', 'Paid: inspection fee', w.id
  from work_inspections w, s, lateral (values (s.crew_pay, 1), (s.clearing, -1)) x(acct, sgn) where w.company_id = p_company and w.status = 'done' and w.fee > 0 and w.fee_paid_at is not null
  -- statement lines, from the opening balance on
  union all
  select t.txn_date, x.acct, null::uuid, x.sgn * t.amount, 'bank', 'Bank: ' || t.description, t.id
  from bank_txns t join fin_accounts a on a.id = t.account_id, s,
    lateral (values (t.account_id, 1), (case when t.status = 'matched' and t.match_kind = 'category' then t.category_account_id when t.status = 'matched' then s.clearing else s.suspense end, -1)) x(acct, sgn)
  where t.company_id = p_company and (a.opening_date is null or t.txn_date > a.opening_date)
  union all
  select a.opening_date, x.acct, null::uuid, x.sgn * a.opening_balance * case a.type when 'credit_card' then -1 else 1 end, 'opening', 'Opening balance: ' || a.name, a.id
  from fin_accounts a, s, lateral (values (a.id, 1), (s.opening, -1)) x(acct, sgn) where a.company_id = p_company and a.type in ('bank','credit_card') and a.opening_date is not null and a.opening_balance <> 0
$$;

-- The balance sheet as of a date, with what is owed to the company and by it, each still open on that date.
create function public.fin_balance(p_asof date) returns jsonb language plpgsql security definer set search_path = public as $$
declare co uuid := my_company(); v jsonb; v_ni numeric; v_prior numeric; y date;
begin
  perform _need('owner','pm','accounting');
  if p_asof is null then raise exception 'Choose the date.'; end if;
  perform _fin_starter(co);
  y := date_trunc('year', p_asof)::date;
  select coalesce(jsonb_agg(jsonb_build_object('id', a.id, 'code', a.code, 'name', a.name, 'type', a.type, 'sys', a.sys, 'balance', case when a.type in ('bank','asset') then coalesce(x.bal, 0) else -coalesce(x.bal, 0) end) order by a.code), '[]') into v
  from fin_accounts a left join (select l.account_id, sum(l.amount) bal from _gl_lines(co) l where l.d <= p_asof group by 1) x on x.account_id = a.id
  where a.company_id = co and a.type not in ('income','cogs','expense') and (coalesce(x.bal, 0) <> 0 or (a.active and a.type in ('bank','credit_card')));
  select coalesce(-sum(l.amount) filter (where l.d >= y), 0), coalesce(-sum(l.amount) filter (where l.d < y), 0) into v_ni, v_prior
  from _gl_lines(co) l join fin_accounts a on a.id = l.account_id where l.d <= p_asof and a.type in ('income','cogs','expense');
  return jsonb_build_object('asof', p_asof, 'accounts', v, 'net_income', v_ni, 'prior_earnings', v_prior, 'year', extract(year from p_asof)::int,
    'receivable', (select coalesce(jsonb_agg(jsonb_build_object('id', n.id, 'number', n.number, 'job_id', n.job_id, 'job', j.name, 'customer', (select name from customers c where c.id = j.customer_id), 'date', n.issue_date, 'due', n.due_date,
        'open', n.total - case when coalesce(n.paid_on, n.issue_date) <= p_asof then n.paid_amount else 0 end, 'days', greatest(p_asof - coalesce(n.due_date, n.issue_date), 0)) order by coalesce(n.due_date, n.issue_date)), '[]')
      from invoices n join jobs j on j.id = n.job_id where n.company_id = co and n.status in ('sent','paid') and n.issue_date <= p_asof and n.total - case when coalesce(n.paid_on, n.issue_date) <= p_asof then n.paid_amount else 0 end <> 0),
    'payable', (select coalesce(jsonb_agg(jsonb_build_object('id', b.id, 'vendor', v.name, 'number', b.number, 'date', b.bill_date, 'due', b.due_date, 'open', b.total, 'days', greatest(p_asof - coalesce(b.due_date, b.bill_date), 0)) order by coalesce(b.due_date, b.bill_date)), '[]')
      from bills b join vendors v on v.id = b.vendor_id where b.company_id = co and b.status <> 'void' and b.bill_date <= p_asof and (b.status = 'open' or b.paid_on > p_asof) and b.total <> 0));
end $$;

-- What is in one balance sheet account: its latest lines through the date.
create function public.fin_gl(p_asof date, p_account uuid) returns jsonb language plpgsql security definer set search_path = public as $$
declare co uuid := my_company(); s int;
begin
  perform _need('owner','pm','accounting');
  select case when type in ('bank','asset') then 1 else -1 end into s from fin_accounts where id = p_account and company_id = co;
  if not found then raise exception 'That account wasn''t found.'; end if;
  return jsonb_build_object('count', (select count(*) from _gl_lines(co) l where l.d <= p_asof and l.account_id = p_account),
    'lines', (select coalesce(jsonb_agg(jsonb_build_object('date', x.d, 'amount', s * x.amount, 'source', x.source, 'label', x.label, 'ref', x.ref) order by x.d desc, x.label), '[]')
      from (select * from _gl_lines(co) l where l.d <= p_asof and l.account_id = p_account order by l.d desc, l.label limit 500) x));
end $$;

-- A statement line can't be put straight to an account the system keeps by itself.
create or replace function public.bank_categorize(p_txn uuid, p jsonb) returns void language plpgsql security definer set search_path = public as $$
declare t bank_txns; a fin_accounts; co uuid := my_company(); v_vendor uuid := nullif(p->>'vendor_id', '')::uuid; v_name text := trim(coalesce(p->>'vendor_name', '')); v_job uuid := nullif(p->>'job_id', '')::uuid; v_bill uuid;
begin
  perform _need('owner','accounting');
  select * into t from bank_txns where id = p_txn and company_id = co for update;
  if not found then raise exception 'That line wasn''t found.'; end if;
  if t.status = 'matched' then raise exception 'This line is already matched. Undo that first.'; end if;
  select * into a from fin_accounts where id = nullif(p->>'account_id', '')::uuid and company_id = co and coalesce(sys, '') not in ('ap','ar','crew_pay','clearing','suspense','opening');
  if not found then raise exception 'Choose the account it belongs to.'; end if;
  if a.id = t.account_id then raise exception 'Choose a different account from the one the statement is for.'; end if;
  if t.amount < 0 and a.type in ('cogs','expense') then
    if v_vendor is null and v_name = '' then raise exception 'Say who it was paid to.'; end if;
    if v_vendor is null then
      select id into v_vendor from vendors where company_id = co and lower(name) = lower(v_name) limit 1;
      if v_vendor is null then insert into vendors (company_id, name, default_account_id) values (co, left(v_name, 120), a.id) returning id into v_vendor; end if;
    elsif not exists (select 1 from vendors where id = v_vendor and company_id = co) then raise exception 'That vendor wasn''t found.'; end if;
    if v_job is not null and not exists (select 1 from jobs where id = v_job and company_id = co) then raise exception 'That job wasn''t found.'; end if;
    insert into bills (company_id, vendor_id, kind, number, bill_date, total, status, paid_on, paid_account_id, paid_reference, notes, created_name)
    values (co, v_vendor, 'receipt', '', t.txn_date, -t.amount, 'paid', t.txn_date, t.account_id, case when t.check_no <> '' then 'Check ' || t.check_no else 'Bank' end, 'From the bank statement: ' || t.description, my_name()) returning id into v_bill;
    insert into bill_lines (company_id, bill_id, account_id, job_id, phase, description, amount)
    values (co, v_bill, a.id, v_job, case when v_job is null then 'other' else coalesce(nullif(p->>'phase', ''), 'other') end, left(trim(coalesce(p->>'note', '')), 300), -t.amount);
    update bank_txns set status = 'matched', match_kind = 'bill', match_id = v_bill, match_label = 'Receipt: ' || (select name from vendors where id = v_vendor) || ' · ' || a.name, made_doc = true, paid_doc = false, auto = false,
      note = left(trim(coalesce(p->>'note', '')), 300), matched_name = my_name(), matched_at = now() where id = p_txn;
  else
    update bank_txns set status = 'matched', match_kind = 'category', match_id = null, match_label = a.code || ' ' || a.name, category_account_id = a.id, made_doc = false, paid_doc = false, auto = false,
      note = left(trim(coalesce(p->>'note', '')), 300), matched_name = my_name(), matched_at = now() where id = p_txn;
  end if;
end $$;


create or replace function public.bank_get(p_account uuid default null) returns jsonb language plpgsql security definer set search_path = public as $$
declare co uuid := my_company(); v_acct uuid;
begin
  perform _need('owner','pm','accounting');
  perform _fin_starter(co);
  v_acct := coalesce((select id from fin_accounts where id = p_account and company_id = co and type in ('bank','credit_card')),
    (select a.id from fin_accounts a where a.company_id = co and a.active and a.type in ('bank','credit_card') order by (select count(*) from bank_txns t where t.account_id = a.id) desc, a.code limit 1));
  return jsonb_build_object('can_write', has_role('owner','accounting'), 'account_id', v_acct,
    'accounts', (select coalesce(jsonb_agg(jsonb_build_object('id', a.id, 'code', a.code, 'name', a.name, 'type', a.type, 'review', (select count(*) from bank_txns t where t.account_id = a.id and t.status = 'review'),
        'lines', (select count(*) from bank_txns t where t.account_id = a.id), 'last', (select max(txn_date) from bank_txns t where t.account_id = a.id)) order by a.code), '[]')
      from fin_accounts a where a.company_id = co and a.active and a.type in ('bank','credit_card')),
    'categories', (select coalesce(jsonb_agg(jsonb_build_object('id', a.id, 'code', a.code, 'name', a.name, 'type', a.type) order by a.code), '[]') from fin_accounts a where a.company_id = co and a.active and coalesce(a.sys, '') not in ('ap','ar','crew_pay','clearing','suspense','opening')),
    'jobs', (select coalesce(jsonb_agg(jsonb_build_object('id', j.id, 'number', j.number, 'name', j.name) order by j.number desc), '[]') from jobs j where j.company_id = co and j.status not in ('closed','canceled')),
    'vendors', (select coalesce(jsonb_agg(jsonb_build_object('id', v.id, 'name', v.name, 'default_account_id', v.default_account_id) order by v.name), '[]') from vendors v where v.company_id = co and v.active),
    'txns', (select coalesce(jsonb_agg(x.j order by x.d desc, x.c desc), '[]') from (
        select t.txn_date as d, t.created_at as c, to_jsonb(t) - 'company_id' - 'fit_id' || jsonb_build_object(
          'category', (select a.code || ' ' || a.name from fin_accounts a where a.id = t.category_account_id),
          'candidates', case when t.status = 'review' then (select coalesce(jsonb_agg(jsonb_build_object('kind', k.kind, 'id', k.id, 'label', k.label, 'date', k.doc_date, 'paid', k.paid)), '[]') from _bank_candidates(t) k) else '[]'::jsonb end) as j
        from bank_txns t where t.account_id = v_acct order by t.txn_date desc, t.created_at desc limit 600) x),
    'not_at_bank', (select coalesce(jsonb_agg(jsonb_build_object('id', b.id, 'label', v.name || case when b.number <> '' then ' ' || b.number else '' end, 'paid_on', b.paid_on, 'total', b.total, 'reference', b.paid_reference) order by b.paid_on), '[]')
      from bills b join vendors v on v.id = b.vendor_id where b.company_id = co and b.status = 'paid' and b.paid_account_id = v_acct
        and b.paid_on <= (select max(txn_date) from bank_txns where account_id = v_acct) and not exists (select 1 from bank_txns t where t.match_kind = 'bill' and t.match_id = b.id)));
end $$;

revoke execute on function public._gl_lines(uuid) from public, anon, authenticated;
revoke execute on function public.fin_balance(date), public.fin_gl(date, uuid) from public, anon;
grant execute on function public.fin_balance(date), public.fin_gl(date, uuid) to authenticated, service_role;
