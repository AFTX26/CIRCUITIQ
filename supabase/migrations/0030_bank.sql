-- Financials, part 2: bank and card statements. A statement downloaded from any bank (CSV, OFX or QFX) is read on the
-- screen and its lines are saved against one of the company's bank or card accounts; a line already imported is
-- skipped. Each line is then matched to what the books already hold (a bill, a customer's invoice, a crew payment
-- run or invoice, an inspection fee) or put to an account directly. A line is matched by itself only when exactly one
-- thing of the same amount is already recorded as paid within a few days of it; anything less certain is offered
-- as a suggestion for a person to confirm.
create table public.bank_imports (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies(id) on delete cascade,
  account_id uuid not null references public.fin_accounts(id) on delete restrict,
  file_name text not null default '', format text not null default '', from_date date, to_date date, lines int not null default 0, added int not null default 0,
  created_by uuid default auth.uid(), created_name text not null default '', created_at timestamptz not null default now()
);
create index bank_imports_account on public.bank_imports (account_id);
create index bank_imports_company on public.bank_imports (company_id);
create table public.bank_txns (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies(id) on delete cascade,
  account_id uuid not null references public.fin_accounts(id) on delete restrict,
  import_id uuid references public.bank_imports(id) on delete set null,
  txn_date date not null, amount numeric(14,2) not null check (amount <> 0),   -- money in is positive, money out negative
  description text not null default '', check_no text not null default '', fit_id text not null,
  status text not null default 'review' check (status in ('review','matched','ignored')),
  match_kind text check (match_kind in ('bill','invoice','run','crew_invoice','fee','category')), match_id uuid, match_label text not null default '',
  category_account_id uuid references public.fin_accounts(id) on delete restrict,
  made_doc boolean not null default false,    -- matching created the receipt it points to
  paid_doc boolean not null default false,    -- matching is what marked the bill, invoice or fee paid
  auto boolean not null default false, note text not null default '', matched_name text not null default '', matched_at timestamptz,
  created_at timestamptz not null default now(),
  unique (company_id, account_id, fit_id),
  check ((status = 'matched') = (match_kind is not null))
);
create index bank_txns_account on public.bank_txns (account_id, txn_date);
create index bank_txns_import on public.bank_txns (import_id);
create index bank_txns_category on public.bank_txns (category_account_id);
create unique index bank_txns_one_match on public.bank_txns (company_id, match_kind, match_id) where match_id is not null and match_kind <> 'category';
alter table public.bank_imports enable row level security;    -- no policies: read and written through the functions below
alter table public.bank_txns enable row level security;

-- What in the books could be this bank line: the same amount, not already matched to another line. `paid` says it is
-- already recorded as paid within a week of the line (from this account, where the books know the account).
create function public._bank_candidates(t public.bank_txns) returns table (kind text, id uuid, label text, doc_date date, paid boolean) language sql stable security definer set search_path = public as $$
  select x.kind, x.id, x.label, x.doc_date, x.paid from (
    select 'bill'::text as kind, b.id, (case b.kind when 'receipt' then 'Receipt: ' else 'Bill: ' end) || v.name || case when b.number <> '' then ' ' || b.number else '' end as label, coalesce(b.paid_on, b.due_date, b.bill_date) as doc_date,
      (b.status = 'paid' and b.paid_account_id = t.account_id and abs(b.paid_on - t.txn_date) <= 7) as paid
    from bills b join vendors v on v.id = b.vendor_id where t.amount < 0 and b.company_id = t.company_id and b.status in ('open','paid') and b.total = -t.amount and b.bill_date <= t.txn_date + 7 and (b.paid_account_id is null or b.paid_account_id = t.account_id)
    union all
    select 'run', r.id, 'Crew payment run ' || r.number, coalesce((r.paid_at at time zone 'America/Chicago')::date, r.pay_date), (r.status = 'paid' and abs((r.paid_at at time zone 'America/Chicago')::date - t.txn_date) <= 7)
    from payment_runs r where t.amount < 0 and r.company_id = t.company_id and r.total = -t.amount
    union all
    select 'crew_invoice', i.id, 'Crew invoice ' || i.number || ': ' || c.name, coalesce((i.paid_at at time zone 'America/Chicago')::date, i.created_at::date), (i.status = 'paid' and abs((i.paid_at at time zone 'America/Chicago')::date - t.txn_date) <= 7)
    from crew_invoices i join crews c on c.id = i.crew_id where t.amount < 0 and i.company_id = t.company_id and i.status in ('confirmed','scheduled','paid') and i.amount = -t.amount
    union all
    select 'fee', w.id, 'Inspection fee: ' || coalesce(nullif(p.full_name, ''), p.email), coalesce((w.fee_paid_at at time zone 'America/Chicago')::date, w.signed_at::date), (w.fee_paid_at is not null and abs((w.fee_paid_at at time zone 'America/Chicago')::date - t.txn_date) <= 7)
    from work_inspections w join profiles p on p.id = w.assigned_to where t.amount < 0 and w.company_id = t.company_id and w.status = 'done' and w.fee = -t.amount
    union all
    select 'invoice', n.id, 'Invoice INV-' || n.number || ': ' || coalesce((select cu.name from customers cu join jobs j on j.customer_id = cu.id where j.id = n.job_id), (select j.name from jobs j where j.id = n.job_id)), coalesce(n.paid_on, n.due_date, n.issue_date),
      (n.status = 'paid' and abs(n.paid_on - t.txn_date) <= 7)
    from invoices n where t.amount > 0 and n.company_id = t.company_id and ((n.status = 'paid' and n.paid_amount = t.amount) or (n.status = 'sent' and n.total - n.paid_amount = t.amount))
  ) x where not exists (select 1 from bank_txns o where o.company_id = t.company_id and o.match_kind = x.kind and o.match_id = x.id)
  order by x.paid desc, abs(x.doc_date - t.txn_date)
$$;

create function public._bank_automatch(p_account uuid) returns int language plpgsql security definer set search_path = public as $$
declare t bank_txns; c record; n int := 0;
begin
  for t in select * from bank_txns where account_id = p_account and status = 'review' order by txn_date, created_at loop
    if (select count(*) from _bank_candidates(t)) = 1 then
      select * into c from _bank_candidates(t);
      if c.paid then
        update bank_txns set status = 'matched', match_kind = c.kind, match_id = c.id, match_label = c.label, auto = true, matched_name = 'Matched automatically', matched_at = now() where id = t.id;
        n := n + 1;
      end if;
    end if;
  end loop;
  return n;
end $$;

-- Save a statement's lines to an account. Lines seen before (same bank id, or the same day, amount and words) are skipped.
create function public.bank_import(p_account uuid, p_file text, p_format text, p_rows jsonb) returns jsonb language plpgsql security definer set search_path = public as $$
declare co uuid := my_company(); v_imp uuid; v_added int; v_auto int; n int;
begin
  perform _need('owner','accounting');
  if not exists (select 1 from fin_accounts where id = p_account and company_id = co and type in ('bank','credit_card')) then raise exception 'Choose the bank account or card this statement is for.'; end if;
  n := case when jsonb_typeof(p_rows) = 'array' then jsonb_array_length(p_rows) else 0 end;
  if n = 0 then raise exception 'No transactions were found in that file.'; end if;
  if n > 5000 then raise exception 'That file has more than 5,000 lines. Import it a few months at a time.'; end if;
  if exists (select 1 from jsonb_array_elements(p_rows) r where (r->>'date') is null or (r->>'date') !~ '^\d{4}-\d{2}-\d{2}$' or jsonb_typeof(r->'amount') is distinct from 'number' or (r->>'amount')::numeric = 0 or coalesce(r->>'fit_id', '') = '')
    then raise exception 'Some lines in that file have no date or amount. Check the columns and try again.'; end if;
  insert into bank_imports (company_id, account_id, file_name, format, from_date, to_date, lines, created_name)
  select co, p_account, left(coalesce(p_file, ''), 200), left(coalesce(p_format, ''), 12), min((r->>'date')::date), max((r->>'date')::date), n, my_name() from jsonb_array_elements(p_rows) r returning id into v_imp;
  insert into bank_txns (company_id, account_id, import_id, txn_date, amount, description, check_no, fit_id)
  select co, p_account, v_imp, (r->>'date')::date, round((r->>'amount')::numeric, 2), left(trim(coalesce(r->>'description', '')), 300), left(trim(coalesce(r->>'check_no', '')), 20), left(r->>'fit_id', 200)
  from jsonb_array_elements(p_rows) r on conflict (company_id, account_id, fit_id) do nothing;
  get diagnostics v_added = row_count;
  update bank_imports set added = v_added where id = v_imp;
  v_auto := _bank_automatch(p_account);
  return jsonb_build_object('lines', n, 'added', v_added, 'skipped', n - v_added, 'matched', v_auto);
end $$;

-- One account's statement lines, each with its match or, when it has none yet, what it could be.
create function public.bank_get(p_account uuid default null) returns jsonb language plpgsql security definer set search_path = public as $$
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
    'categories', (select coalesce(jsonb_agg(jsonb_build_object('id', a.id, 'code', a.code, 'name', a.name, 'type', a.type) order by a.code), '[]') from fin_accounts a where a.company_id = co and a.active and a.sys is distinct from 'ap' and a.sys is distinct from 'ar'),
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

-- Match a line to something in the books. A bill still open, an invoice still unpaid or a fee not yet paid is marked
-- paid by the match, on the line's date. Crew pay has to be paid in Crew pay first (its waiver and paperwork checks live there).
create function public.bank_match(p_txn uuid, p_kind text, p_id uuid) returns void language plpgsql security definer set search_path = public as $$
declare t bank_txns; c record; v_paid boolean := false;
begin
  perform _need('owner','accounting');
  select * into t from bank_txns where id = p_txn and company_id = my_company() for update;
  if not found then raise exception 'That line wasn''t found.'; end if;
  if t.status = 'matched' then raise exception 'This line is already matched. Undo that first.'; end if;
  select * into c from _bank_candidates(t) k where k.kind = p_kind and k.id = p_id;
  if not found then raise exception 'That doesn''t fit this line: the amount is different, or it is already matched to another line.'; end if;
  if p_kind = 'bill' and (select status from bills where id = p_id) = 'open' then
    update bills set status = 'paid', paid_on = t.txn_date, paid_account_id = t.account_id, paid_reference = case when t.check_no <> '' then 'Check ' || t.check_no else 'Bank' end where id = p_id; v_paid := true;
  elsif p_kind = 'invoice' and (select status from invoices where id = p_id) = 'sent' then
    update invoices set status = 'paid', paid_amount = total, paid_on = t.txn_date, paid_reference = case when paid_reference = '' then 'Bank deposit' else paid_reference end where id = p_id; v_paid := true;
  elsif p_kind = 'fee' and (select fee_paid_at from work_inspections where id = p_id) is null then
    update work_inspections set fee_paid_at = t.txn_date::timestamptz + interval '12 hours' where id = p_id; v_paid := true;
  elsif p_kind = 'run' and (select status from payment_runs where id = p_id) <> 'paid' then raise exception 'Mark that payment run paid in Crew pay first, then match it here.';
  elsif p_kind = 'crew_invoice' and (select status from crew_invoices where id = p_id) <> 'paid' then raise exception 'Pay that crew invoice in Crew pay first, then match it here.';
  end if;
  update bank_txns set status = 'matched', match_kind = p_kind, match_id = p_id, match_label = c.label, paid_doc = v_paid, made_doc = false, auto = false, matched_name = my_name(), matched_at = now() where id = p_txn;
end $$;

-- A line with nothing behind it in the books yet. Money out to a cost or expense account becomes a receipt (with a
-- vendor, and a job if it belongs to one); anything else (a deposit that isn't an invoice, a transfer, an owner draw,
-- a loan payment) is put straight to the account chosen.
create function public.bank_categorize(p_txn uuid, p jsonb) returns void language plpgsql security definer set search_path = public as $$
declare t bank_txns; a fin_accounts; co uuid := my_company(); v_vendor uuid := nullif(p->>'vendor_id', '')::uuid; v_name text := trim(coalesce(p->>'vendor_name', '')); v_job uuid := nullif(p->>'job_id', '')::uuid; v_bill uuid;
begin
  perform _need('owner','accounting');
  select * into t from bank_txns where id = p_txn and company_id = co for update;
  if not found then raise exception 'That line wasn''t found.'; end if;
  if t.status = 'matched' then raise exception 'This line is already matched. Undo that first.'; end if;
  select * into a from fin_accounts where id = nullif(p->>'account_id', '')::uuid and company_id = co and sys is distinct from 'ap' and sys is distinct from 'ar';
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

-- Take a match back (what the match itself marked paid or created is undone with it), or set a line aside / bring it back.
create function public.bank_unmatch(p_txn uuid, p_ignore boolean default null) returns void language plpgsql security definer set search_path = public as $$
declare t bank_txns;
begin
  perform _need('owner','accounting');
  select * into t from bank_txns where id = p_txn and company_id = my_company() for update;
  if not found then raise exception 'That line wasn''t found.'; end if;
  if t.status = 'matched' then
    if t.made_doc and t.match_kind = 'bill' then
      update bills set status = 'void', paid_on = null, paid_account_id = null where id = t.match_id;
      delete from job_costs where bill_line_id in (select id from bill_lines where bill_id = t.match_id);
    elsif t.paid_doc and t.match_kind = 'bill' then update bills set status = 'open', paid_on = null, paid_account_id = null, paid_reference = '' where id = t.match_id;
    elsif t.paid_doc and t.match_kind = 'invoice' then update invoices set status = 'sent', paid_amount = 0, paid_on = null, paid_reference = '' where id = t.match_id;
    elsif t.paid_doc and t.match_kind = 'fee' then update work_inspections set fee_paid_at = null where id = t.match_id;
    end if;
  end if;
  update bank_txns set status = case when coalesce(p_ignore, false) then 'ignored' else 'review' end, match_kind = null, match_id = null, match_label = '', category_account_id = null, made_doc = false, paid_doc = false, auto = false,
    matched_name = case when coalesce(p_ignore, false) then my_name() else '' end, matched_at = null where id = p_txn;
end $$;

revoke execute on function public._bank_candidates(public.bank_txns), public._bank_automatch(uuid) from public, anon, authenticated;
revoke execute on function public.bank_import(uuid, text, text, jsonb), public.bank_get(uuid), public.bank_match(uuid, text, uuid), public.bank_categorize(uuid, jsonb), public.bank_unmatch(uuid, boolean) from public, anon;
grant execute on function public.bank_import(uuid, text, text, jsonb), public.bank_get(uuid), public.bank_match(uuid, text, uuid), public.bank_categorize(uuid, jsonb), public.bank_unmatch(uuid, boolean) to authenticated, service_role;
revoke all on public.bank_imports, public.bank_txns from anon, authenticated;
