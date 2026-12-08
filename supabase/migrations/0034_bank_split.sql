-- One statement line for several documents, or for part of one: a check that pays three supply-house bills, a deposit
-- of several customers' checks, a customer paying part of an invoice. The line's parts are kept, and they have to add
-- up to the line exactly. Bills are paid whole; an invoice can be paid in part and stays open for the rest.
alter table public.bank_txns drop constraint bank_txns_match_kind_check;
alter table public.bank_txns add constraint bank_txns_match_kind_check check (match_kind in ('bill','invoice','run','crew_invoice','fee','category','split'));

create table public.bank_txn_parts (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies(id) on delete cascade,
  txn_id uuid not null references public.bank_txns(id) on delete cascade,
  kind text not null check (kind in ('bill','invoice')), doc_id uuid not null,
  amount numeric(14,2) not null check (amount > 0),
  marked boolean not null default false,     -- this match is what recorded the payment on the document
  unique (txn_id, kind, doc_id)
);
create unique index bank_txn_parts_bill_once on public.bank_txn_parts (doc_id) where kind = 'bill';
create index bank_txn_parts_doc on public.bank_txn_parts (kind, doc_id);
create index bank_txn_parts_company on public.bank_txn_parts (company_id);
alter table public.bank_txn_parts enable row level security;    -- no policies: read and written through the functions below

-- What a line could be matched to in parts: bills to pay (or paid from this account and not seen at the bank yet) for
-- money out; invoices with something still owed (or marked paid and not seen at the bank yet) for money in.
create function public.bank_open_docs(p_txn uuid) returns jsonb language plpgsql stable security definer set search_path = public as $$
declare t bank_txns;
begin
  perform _need('owner','accounting');
  select * into t from bank_txns where id = p_txn and company_id = my_company();
  if not found then raise exception 'That line wasn''t found.'; end if;
  if t.amount < 0 then
    return (select coalesce(jsonb_agg(jsonb_build_object('kind', 'bill', 'id', b.id, 'label', v.name || case when b.number <> '' then ' ' || b.number else '' end, 'date', b.bill_date, 'due', b.due_date, 'open', b.total, 'paid', b.status = 'paid', 'part_ok', false)
        order by v.name, b.bill_date), '[]')
      from bills b join vendors v on v.id = b.vendor_id where b.company_id = t.company_id and b.total > 0 and b.total <= -t.amount and b.bill_date <= t.txn_date + 7
        and (b.status = 'open' or (b.status = 'paid' and (b.paid_account_id is null or b.paid_account_id = t.account_id)))
        and not exists (select 1 from bank_txns o where o.match_kind = 'bill' and o.match_id = b.id) and not exists (select 1 from bank_txn_parts q where q.kind = 'bill' and q.doc_id = b.id));
  end if;
  return (select coalesce(jsonb_agg(jsonb_build_object('kind', 'invoice', 'id', n.id, 'label', 'INV-' || n.number || ' · ' || coalesce((select cu.name from customers cu where cu.id = j.customer_id), '') || ' · ' || j.name, 'date', n.issue_date, 'due', n.due_date,
      'open', case n.status when 'sent' then n.total - n.paid_amount else n.paid_amount end, 'paid', n.status = 'paid', 'part_ok', n.status = 'sent') order by n.issue_date, n.number), '[]')
    from invoices n join jobs j on j.id = n.job_id where n.company_id = t.company_id and n.issue_date <= t.txn_date + 7
      and ((n.status = 'sent' and n.total - n.paid_amount > 0) or (n.status = 'paid' and n.paid_amount > 0 and n.paid_amount <= t.amount
        and not exists (select 1 from bank_txns o where o.match_kind = 'invoice' and o.match_id = n.id) and not exists (select 1 from bank_txn_parts q where q.kind = 'invoice' and q.doc_id = n.id))));
end $$;

-- Match a line to several bills, to several invoices, or to part of an invoice. p_items: [{kind, id, amount}], where
-- amount is only needed for an invoice paid in part.
create function public.bank_match_many(p_txn uuid, p_items jsonb) returns void language plpgsql security definer set search_path = public as $$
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
      v_amt := b.total;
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

create or replace function public.bank_match(p_txn uuid, p_kind text, p_id uuid) returns void language plpgsql security definer set search_path = public as $$
declare t bank_txns; c record; v_paid boolean := false;
begin
  perform _need('owner','accounting');
  select * into t from bank_txns where id = p_txn and company_id = my_company() for update;
  if not found then raise exception 'That line wasn''t found.'; end if;
  if t.status = 'matched' then raise exception 'This line is already matched. Undo that first.'; end if;
  select * into c from _bank_candidates(t) k where k.kind = p_kind and k.id = p_id;
  if not found then raise exception 'That doesn''t fit this line: the amount is different, or it is already matched to another line.'; end if;
  if p_kind = 'invoice' and exists (select 1 from invoices where id = p_id and status = 'sent' and paid_amount <> 0) then   -- the rest of an invoice already paid in part
    perform bank_match_many(p_txn, jsonb_build_array(jsonb_build_object('kind', 'invoice', 'id', p_id))); return;
  end if;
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

create or replace function public.bank_unmatch(p_txn uuid, p_ignore boolean default null) returns void language plpgsql security definer set search_path = public as $$
declare t bank_txns; q bank_txn_parts;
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
    elsif t.match_kind = 'split' then
      for q in select * from bank_txn_parts where txn_id = t.id loop
        if q.marked and q.kind = 'bill' then update bills set status = 'open', paid_on = null, paid_account_id = null, paid_reference = '' where id = q.doc_id;
        elsif q.marked and q.kind = 'invoice' then
          update invoices set status = 'sent', paid_amount = paid_amount - q.amount, paid_on = case when paid_amount - q.amount = 0 then null else paid_on end, paid_reference = case when paid_amount - q.amount = 0 then '' else paid_reference end where id = q.doc_id;
        end if;
      end loop;
      delete from bank_txn_parts where txn_id = t.id;
    end if;
  end if;
  update bank_txns set status = case when coalesce(p_ignore, false) then 'ignored' else 'review' end, match_kind = null, match_id = null, match_label = '', category_account_id = null, made_doc = false, paid_doc = false, auto = false,
    matched_name = case when coalesce(p_ignore, false) then my_name() else '' end, matched_at = null where id = p_txn;
end $$;

create or replace function public._bank_candidates(t public.bank_txns) returns table (kind text, id uuid, label text, doc_date date, paid boolean) language sql stable security definer set search_path = public as $$
  select x.kind, x.id, x.label, x.doc_date, x.paid from (
    select 'bill'::text as kind, b.id, (case b.kind when 'receipt' then 'Receipt: ' else 'Bill: ' end) || v.name || case when b.number <> '' then ' ' || b.number else '' end as label, coalesce(b.paid_on, b.due_date, b.bill_date) as doc_date,
      (b.status = 'paid' and b.paid_account_id = t.account_id and abs(b.paid_on - t.txn_date) <= 7) as paid
    from bills b join vendors v on v.id = b.vendor_id where t.amount < 0 and b.company_id = t.company_id and b.status in ('open','paid') and b.total = -t.amount and b.bill_date <= t.txn_date + 7 and (b.paid_account_id is null or b.paid_account_id = t.account_id)
      and not exists (select 1 from bank_txn_parts q where q.kind = 'bill' and q.doc_id = b.id)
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
        and b.paid_on <= (select max(txn_date) from bank_txns where account_id = v_acct) and not exists (select 1 from bank_txns t where t.match_kind = 'bill' and t.match_id = b.id) and not exists (select 1 from bank_txn_parts q where q.kind = 'bill' and q.doc_id = b.id)));
end $$;

revoke execute on function public.bank_open_docs(uuid), public.bank_match_many(uuid, jsonb) from public, anon;
grant execute on function public.bank_open_docs(uuid), public.bank_match_many(uuid, jsonb) to authenticated, service_role;
revoke all on public.bank_txn_parts from anon, authenticated;
