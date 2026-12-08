-- Paying a bill in part. A part payment is recorded against an open bill (date, amount, account); the bill stays open
-- for what is left, and paying it off pays the remainder. bills.paid_amount is kept by a trigger: the part payments
-- while the bill is open, the whole total once it is paid. The ledger, what is owed, and bank matching all work from
-- what is left on a bill, and a part payment matches its own line on the bank statement.
alter table public.bills add column paid_amount numeric(14,2) not null default 0;
create table public.bill_payments (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies(id) on delete cascade,
  bill_id uuid not null references public.bills(id) on delete cascade,
  paid_on date not null, amount numeric(14,2) not null check (amount > 0),
  account_id uuid not null references public.fin_accounts(id) on delete restrict,
  reference text not null default '', created_name text not null default '', created_at timestamptz not null default now()
);
create index bill_payments_bill on public.bill_payments (bill_id);
create index bill_payments_company on public.bill_payments (company_id);
alter table public.bill_payments enable row level security;
create policy read on public.bill_payments for select to authenticated using (company_id = (select my_company()) and (select my_role()) in ('owner','pm','accounting'));
alter table public.bank_txns drop constraint bank_txns_match_kind_check;
alter table public.bank_txns add constraint bank_txns_match_kind_check check (match_kind in ('bill','invoice','run','crew_invoice','fee','category','split','bill_part'));

create function public._bill_paid_amount() returns trigger language plpgsql security definer set search_path = public as $$
declare v_parts numeric := coalesce((select sum(amount) from bill_payments where bill_id = new.id), 0);
begin
  if new.status = 'void' and v_parts > 0 then raise exception 'This bill has part payments on it. Take those back before voiding it.'; end if;
  if new.total < v_parts then raise exception 'This bill already has $% paid on it, so its total can''t be less than that.', to_char(v_parts, 'FM999,999,990.00'); end if;
  new.paid_amount := case new.status when 'paid' then new.total when 'open' then v_parts else 0 end;
  return new;
end $$;
create trigger bill_paid_amount before insert or update on public.bills for each row execute function public._bill_paid_amount();
update public.bills set paid_amount = total where status = 'paid';

create function public.bill_pay_part(p_id uuid, p_on date, p_amount numeric, p_account uuid, p_reference text default '') returns uuid language plpgsql security definer set search_path = public as $$
declare b bills; v_left numeric; v_id uuid;
begin
  perform _need('owner','accounting');
  select * into b from bills where id = p_id and company_id = my_company() and status = 'open' and kind = 'bill' for update;
  if not found then raise exception 'Only an open bill can take a part payment.'; end if;
  if p_on is null then raise exception 'Enter the date it was paid.'; end if;
  if not exists (select 1 from fin_accounts where id = p_account and company_id = b.company_id and type in ('bank','credit_card')) then raise exception 'Say which bank account or card paid it.'; end if;
  v_left := b.total - b.paid_amount;
  if p_amount is null or round(p_amount, 2) <= 0 then raise exception 'Enter the amount paid.'; end if;
  if round(p_amount, 2) >= v_left then raise exception 'That is all that is left on this bill ($%). Use Pay to pay it off.', to_char(v_left, 'FM999,999,990.00'); end if;
  insert into bill_payments (company_id, bill_id, paid_on, amount, account_id, reference, created_name) values (b.company_id, b.id, p_on, round(p_amount, 2), p_account, left(trim(coalesce(p_reference, '')), 80), my_name()) returning id into v_id;
  update bills set paid_amount = 0 where id = b.id;   -- the trigger sets it from the payments
  return v_id;
end $$;

create function public.bill_part_undo(p_payment uuid) returns void language plpgsql security definer set search_path = public as $$
declare p bill_payments; b bills;
begin
  perform _need('owner','accounting');
  select * into p from bill_payments where id = p_payment and company_id = my_company();
  if not found then raise exception 'That payment wasn''t found.'; end if;
  select * into b from bills where id = p.bill_id for update;
  if b.status <> 'open' then raise exception 'Put the bill back to open first, then take this payment back.'; end if;
  if exists (select 1 from bank_txns where match_kind = 'bill_part' and match_id = p.id) then raise exception 'This payment is matched to a bank statement line. Undo that match first.'; end if;
  delete from bill_payments where id = p.id;
  update bills set paid_amount = 0 where id = b.id;
end $$;

create or replace function public._bank_candidates(t public.bank_txns) returns table (kind text, id uuid, label text, doc_date date, paid boolean) language sql stable security definer set search_path = public as $$
  select x.kind, x.id, x.label, x.doc_date, x.paid from (
    select 'bill'::text as kind, b.id, (case b.kind when 'receipt' then 'Receipt: ' else 'Bill: ' end) || v.name || case when b.number <> '' then ' ' || b.number else '' end as label, coalesce(b.paid_on, b.due_date, b.bill_date) as doc_date,
      (b.status = 'paid' and b.paid_account_id = t.account_id and abs(b.paid_on - t.txn_date) <= 7) as paid
    from bills b join vendors v on v.id = b.vendor_id where t.amount < 0 and b.company_id = t.company_id and b.status in ('open','paid') and (b.total - (select coalesce(sum(p.amount), 0) from bill_payments p where p.bill_id = b.id)) = -t.amount and b.bill_date <= t.txn_date + 7 and (b.paid_account_id is null or b.paid_account_id = t.account_id)
      and not exists (select 1 from bank_txn_parts q where q.kind = 'bill' and q.doc_id = b.id)
    union all
    select 'bill_part', p.id, 'Part payment: ' || v.name || case when b.number <> '' then ' ' || b.number else '' end, p.paid_on, abs(p.paid_on - t.txn_date) <= 7
    from bill_payments p join bills b on b.id = p.bill_id join vendors v on v.id = b.vendor_id where t.amount < 0 and p.company_id = t.company_id and b.status <> 'void' and p.amount = -t.amount and p.account_id = t.account_id
    union all
    select 'run', r.id, 'Crew payment run ' || r.number, coalesce((r.paid_at at time zone 'America/Chicago')::date, r.pay_date), (r.status = 'paid' and abs((r.paid_at at time zone 'America/Chicago')::date - t.txn_date) <= 7)
    from payment_runs r where t.amount < 0 and r.company_id = t.company_id and r.total = -t.amount
    union all
    select 'crew_invoice', i.id, 'Crew invoice ' || i.number || ': ' || c.name, coalesce((i.paid_at at time zone 'America/Chicago')::date, i.created_at::date), (i.status = 'paid' and abs((i.paid_at at time zone 'America/Chicago')::date - t.txn_date) <= 7)
    from crew_invoices i join crews c on c.id = i.crew_id where t.amount < 0 and i.company_id = t.company_id and i.status in ('confirmed','scheduled','paid') and i.amount = -t.amount
    union all
    select 'fee', w.id, 'Inspection fee: ' || coalesce(nullif(p.full_name, ''), p.email), coalesce((w.fee_paid_at at time zone 'America/Chicago')::date, w.signed_at::date), (w.fee_paid_at is not null and abs((w.fee_paid_at at time zone 'America/Chicago')::date - t.txn_date) <= 7)
    from work_inspections w join profiles p on p.id = w.assigned_to where t.amount < 0 and w.company_id = t.company_id and w.status = 'done' and w.payment_run_id is null and w.fee = -t.amount
    union all
    select 'invoice', n.id, 'Invoice INV-' || n.number || ': ' || coalesce((select cu.name from customers cu join jobs j on j.customer_id = cu.id where j.id = n.job_id), (select j.name from jobs j where j.id = n.job_id)), coalesce(n.paid_on, n.due_date, n.issue_date),
      (n.status = 'paid' and abs(n.paid_on - t.txn_date) <= 7)
    from invoices n where t.amount > 0 and n.company_id = t.company_id and ((n.status = 'paid' and n.paid_amount = t.amount and not exists (select 1 from bank_txn_parts q where q.kind = 'invoice' and q.doc_id = n.id)) or (n.status = 'sent' and n.total - n.paid_amount = t.amount))
  ) x where not exists (select 1 from bank_txns o where o.company_id = t.company_id and o.match_kind = x.kind and o.match_id = x.id)
  order by x.paid desc, abs(x.doc_date - t.txn_date)
$$;

create or replace function public.bank_open_docs(p_txn uuid) returns jsonb language plpgsql stable security definer set search_path = public as $$
declare t bank_txns;
begin
  perform _need('owner','accounting');
  select * into t from bank_txns where id = p_txn and company_id = my_company();
  if not found then raise exception 'That line wasn''t found.'; end if;
  if t.amount < 0 then
    return (select coalesce(jsonb_agg(jsonb_build_object('kind', 'bill', 'id', b.id, 'label', v.name || case when b.number <> '' then ' ' || b.number else '' end, 'date', b.bill_date, 'due', b.due_date, 'open', (b.total - (select coalesce(sum(p.amount), 0) from bill_payments p where p.bill_id = b.id)), 'paid', b.status = 'paid', 'part_ok', false)
        order by v.name, b.bill_date), '[]')
      from bills b join vendors v on v.id = b.vendor_id where b.company_id = t.company_id and (b.total - (select coalesce(sum(p.amount), 0) from bill_payments p where p.bill_id = b.id)) > 0 and (b.total - (select coalesce(sum(p.amount), 0) from bill_payments p where p.bill_id = b.id)) <= -t.amount and b.bill_date <= t.txn_date + 7
        and (b.status = 'open' or (b.status = 'paid' and (b.paid_account_id is null or b.paid_account_id = t.account_id)))
        and not exists (select 1 from bank_txns o where o.match_kind = 'bill' and o.match_id = b.id) and not exists (select 1 from bank_txn_parts q where q.kind = 'bill' and q.doc_id = b.id));
  end if;
  return (select coalesce(jsonb_agg(jsonb_build_object('kind', 'invoice', 'id', n.id, 'label', 'INV-' || n.number || ' · ' || coalesce((select cu.name from customers cu where cu.id = j.customer_id), '') || ' · ' || j.name, 'date', n.issue_date, 'due', n.due_date,
      'open', case n.status when 'sent' then n.total - n.paid_amount else n.paid_amount end, 'paid', n.status = 'paid', 'part_ok', n.status = 'sent') order by n.issue_date, n.number), '[]')
    from invoices n join jobs j on j.id = n.job_id where n.company_id = t.company_id and n.issue_date <= t.txn_date + 7
      and ((n.status = 'sent' and n.total - n.paid_amount > 0) or (n.status = 'paid' and n.paid_amount > 0 and n.paid_amount <= t.amount
        and not exists (select 1 from bank_txns o where o.match_kind = 'invoice' and o.match_id = n.id) and not exists (select 1 from bank_txn_parts q where q.kind = 'invoice' and q.doc_id = n.id))));
end $$;

create or replace function public.bank_match_many(p_txn uuid, p_items jsonb) returns void language plpgsql security definer set search_path = public as $$
declare t bank_txns; x jsonb; b bills; n invoices; v_amt numeric; v_sum numeric := 0; v_count int := 0; v_kind text; v_label text := ''; v_part boolean := false;
begin
  perform _need('owner','accounting');
  select * into t from bank_txns where id = p_txn and company_id = my_company() for update;
  if not found then raise exception 'That line wasn''t found.'; end if;
  if t.status = 'matched' then raise exception 'This line is already matched. Undo that first.'; end if;
  if jsonb_typeof(p_items) is distinct from 'array' or jsonb_array_length(p_items) = 0 then raise exception 'Choose what this line paid.'; end if;
  v_kind := case when t.amount < 0 then 'bill' else 'invoice' end;
  for x in select * from jsonb_array_elements(p_items) loop
    if x->>'kind' is distinct from v_kind then raise exception '%', case v_kind when 'bill' then 'Money out can only be matched to bills here.' else 'Money in can only be matched to invoices here.' end; end if;
    if exists (select 1 from bank_txn_parts where txn_id = t.id and kind = v_kind and doc_id = (x->>'id')::uuid) then raise exception 'The same document is listed twice.'; end if;
    if v_kind = 'bill' then
      select * into b from bills where id = (x->>'id')::uuid and company_id = t.company_id and status in ('open','paid') for update;
      if not found then raise exception 'One of those bills wasn''t found.'; end if;
      if exists (select 1 from bank_txns o where o.match_kind = 'bill' and o.match_id = b.id) or exists (select 1 from bank_txn_parts q where q.kind = 'bill' and q.doc_id = b.id) then raise exception 'One of those bills is already matched to a statement line.'; end if;
      if b.status = 'paid' and b.paid_account_id is not null and b.paid_account_id <> t.account_id then raise exception 'One of those bills was paid from a different account.'; end if;
      v_amt := b.total - (select coalesce(sum(p.amount), 0) from bill_payments p where p.bill_id = b.id);   -- what is left after any part payments
      insert into bank_txn_parts (company_id, txn_id, kind, doc_id, amount, marked) values (t.company_id, t.id, 'bill', b.id, v_amt, b.status = 'open');
      if b.status = 'open' then update bills set status = 'paid', paid_on = t.txn_date, paid_account_id = t.account_id, paid_reference = case when t.check_no <> '' then 'Check ' || t.check_no else 'Bank' end where id = b.id; end if;
      v_label := v_label || case when v_label = '' then '' else ', ' end || (select name from vendors where id = b.vendor_id) || case when b.number <> '' then ' ' || b.number else '' end;
    else
      select * into n from invoices where id = (x->>'id')::uuid and company_id = t.company_id and status in ('sent','paid') for update;
      if not found then raise exception 'One of those invoices wasn''t found.'; end if;
      if n.status = 'paid' then
        if exists (select 1 from bank_txns o where o.match_kind = 'invoice' and o.match_id = n.id) or exists (select 1 from bank_txn_parts q where q.kind = 'invoice' and q.doc_id = n.id) then raise exception 'One of those invoices is already matched to a statement line.'; end if;
        v_amt := n.paid_amount;
        insert into bank_txn_parts (company_id, txn_id, kind, doc_id, amount, marked) values (t.company_id, t.id, 'invoice', n.id, v_amt, false);
      else
        v_amt := round(coalesce(nullif(x->>'amount', '')::numeric, n.total - n.paid_amount), 2);
        if v_amt <= 0 or v_amt > n.total - n.paid_amount then raise exception 'Invoice INV-% has $% left to pay.', n.number, to_char(n.total - n.paid_amount, 'FM999,999,990.00'); end if;
        insert into bank_txn_parts (company_id, txn_id, kind, doc_id, amount, marked) values (t.company_id, t.id, 'invoice', n.id, v_amt, true);
        update invoices set paid_amount = paid_amount + v_amt, status = case when paid_amount + v_amt = total then 'paid' else 'sent' end, paid_on = t.txn_date, paid_reference = case when paid_reference = '' then 'Bank deposit' else paid_reference end where id = n.id;
        if v_amt < n.total - n.paid_amount then v_part := true; end if;
      end if;
      v_label := v_label || case when v_label = '' then '' else ', ' end || 'INV-' || n.number;
    end if;
    v_sum := v_sum + v_amt; v_count := v_count + 1;
  end loop;
  if v_sum <> abs(t.amount) then raise exception 'These add up to $%, and the line is $%.', to_char(v_sum, 'FM999,999,990.00'), to_char(abs(t.amount), 'FM999,999,990.00'); end if;
  update bank_txns set status = 'matched', match_kind = 'split', match_id = null, made_doc = false, paid_doc = false, auto = false, matched_name = my_name(), matched_at = now(),
    match_label = left(case when v_kind = 'bill' then v_count || ' bills: ' when v_count = 1 and v_part then 'Part of invoice ' when v_count = 1 then 'Invoice ' else v_count || ' invoices: ' end || v_label, 300) where id = t.id;
end $$;

create or replace function public._gl_lines(p_company uuid) returns table (d date, account_id uuid, job_id uuid, amount numeric, source text, label text, ref uuid) language sql stable security definer set search_path = public as $$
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
  select y.d, x.acct, null::uuid, x.sgn * y.amt, 'bill_paid', 'Paid: ' || v.name || case when b.number <> '' then ' ' || b.number else '' end || case when y.part then ' (part)' else '' end, b.id
  from bills b join vendors v on v.id = b.vendor_id, s,
    lateral (select p.paid_on as d, p.amount as amt, true as part from bill_payments p where p.bill_id = b.id
             union all select b.paid_on, b.total - (select coalesce(sum(p.amount), 0) from bill_payments p where p.bill_id = b.id), false where b.status = 'paid' and b.paid_on is not null) y,
    lateral (values (s.ap, 1), (s.clearing, -1)) x(acct, sgn) where b.company_id = p_company and b.status <> 'void' and y.amt <> 0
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

create or replace function public.fin_balance(p_asof date) returns jsonb language plpgsql security definer set search_path = public as $$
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
    'payable', (select coalesce(jsonb_agg(jsonb_build_object('id', b.id, 'vendor', v.name, 'number', b.number, 'date', b.bill_date, 'due', b.due_date, 'open', b.total - (select coalesce(sum(p.amount), 0) from bill_payments p where p.bill_id = b.id and p.paid_on <= p_asof), 'days', greatest(p_asof - coalesce(b.due_date, b.bill_date), 0)) order by coalesce(b.due_date, b.bill_date)), '[]')
      from bills b join vendors v on v.id = b.vendor_id where b.company_id = co and b.status <> 'void' and b.bill_date <= p_asof and (b.status = 'open' or b.paid_on > p_asof) and b.total - (select coalesce(sum(p.amount), 0) from bill_payments p where p.bill_id = b.id and p.paid_on <= p_asof) <> 0));
end $$;

revoke execute on function public._bill_paid_amount() from public, anon, authenticated;
revoke execute on function public.bill_pay_part(uuid, date, numeric, uuid, text), public.bill_part_undo(uuid) from public, anon;
grant execute on function public.bill_pay_part(uuid, date, numeric, uuid, text), public.bill_part_undo(uuid) to authenticated, service_role;
revoke all on public.bill_payments from anon; revoke insert, update, delete on public.bill_payments from authenticated;
