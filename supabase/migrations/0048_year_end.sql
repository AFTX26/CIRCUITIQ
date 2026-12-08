-- 0048: year end. Who gets a 1099-NEC and for how much, and the two reports an accountant asks for first: the trial
-- balance and the general ledger. No tax ID numbers are kept here; the W-9 itself is the record of those.

alter table public.vendors add column is_1099 boolean not null default false,          -- paid for services, rent or labor (not for goods)
  add column w9_on_file boolean not null default false,
  add column tax_class text not null default '' check (tax_class in ('','individual','partnership','llc','corporation'));
alter table public.crews add column tax_class text not null default '' check (tax_class in ('','individual','partnership','llc','corporation'));

-- The amount a year's payments must reach before a 1099-NEC is due: $600 through 2025, $2,000 from 2026.
create function public._1099_threshold(p_year int) returns numeric language sql immutable set search_path = public as $$ select case when p_year >= 2026 then 2000 else 600 end::numeric $$;

-- Everyone paid in the year who isn't an employee on a payroll: crews by the crew invoices paid, vendors by the bill
-- payments made (payments from a credit card are left out: the card company reports those), hourly workers by their hours.
create function public.fin_1099(p_year int) returns jsonb language plpgsql stable security definer set search_path = public as $$
declare co uuid := my_company(); a date; z date; lim numeric; v jsonb;
begin
  perform _need('owner','accounting');
  if p_year is null or p_year not between 2000 and 2100 then raise exception 'Choose the year.'; end if;
  a := make_date(p_year, 1, 1); z := make_date(p_year, 12, 31); lim := _1099_threshold(p_year);
  with crew as (
    select 'crew' kind, c.id, c.name, nullif(c.legal_name, '') legal_name, c.tax_class, true marked,
      exists (select 1 from crew_documents d where d.crew_id = c.id and d.kind = 'w9' and d.status = 'approved') w9,
      coalesce(sum(i.amount), 0) paid, 0::numeric by_card, count(i.id) n
    from crews c join crew_invoices i on i.crew_id = c.id and i.status = 'paid' and (coalesce(i.paid_at, i.created_at) at time zone 'America/Chicago')::date between a and z
    where c.company_id = co group by c.id),
  pay as (   -- every payment on a bill: the part payments, and what the last payment covered
    select b.vendor_id, p.paid_on, p.amount, p.account_id from bill_payments p join bills b on b.id = p.bill_id where b.company_id = co and b.status <> 'void'
    union all
    select b.vendor_id, b.paid_on, b.total - coalesce((select sum(p.amount) from bill_payments p where p.bill_id = b.id), 0), b.paid_account_id from bills b where b.company_id = co and b.status = 'paid'),
  ven as (
    select 'vendor' kind, v.id, v.name, null::text legal_name, v.tax_class, v.is_1099 marked, v.w9_on_file w9,
      coalesce(sum(p.amount) filter (where fa.type is distinct from 'credit_card'), 0) paid, coalesce(sum(p.amount) filter (where fa.type = 'credit_card'), 0) by_card, count(*) n
    from vendors v join pay p on p.vendor_id = v.id and p.paid_on between a and z and p.amount <> 0 left join fin_accounts fa on fa.id = p.account_id
    where v.company_id = co group by v.id),
  wrk as (
    select 'worker' kind, p.id, coalesce(nullif(p.full_name, ''), p.email) name, null::text legal_name, 'individual' tax_class, true marked, false w9,
      coalesce(sum(round(e.hours * e.hourly_cost, 2)), 0) paid, 0::numeric by_card, count(*) n
    from profiles p join time_entries e on e.employee_id = p.id and e.clock_out is not null and (e.clock_in at time zone 'America/Chicago')::date between a and z
    where p.company_id = co group by p.id having sum(round(e.hours * e.hourly_cost, 2)) > 0),
  x as (select * from crew union all select * from ven union all select * from wrk)
  select coalesce(jsonb_agg(jsonb_build_object('kind', kind, 'id', id, 'name', name, 'legal_name', legal_name, 'tax_class', tax_class, 'marked', marked, 'w9', w9, 'paid', paid, 'by_card', by_card, 'payments', n,
      'status', case when not marked then case when paid >= lim then 'review' else 'no' end when tax_class = 'corporation' then 'exempt' when paid < lim then 'below'
        when kind = 'worker' then 'file_check' when w9 then 'file' else 'need_w9' end)
      order by case kind when 'crew' then 1 when 'vendor' then 2 else 3 end, paid desc, name), '[]') into v
  from x where marked or paid >= lim;
  return jsonb_build_object('year', p_year, 'threshold', lim, 'payees', v);
end $$;

-- Trial balance: every account's balance on a date, debits on one side and credits on the other. They must agree.
create function public.fin_trial_balance(p_asof date) returns jsonb language plpgsql security definer set search_path = public as $$
declare co uuid := my_company();
begin
  perform _need('owner','pm','accounting');
  if p_asof is null then raise exception 'Choose the date.'; end if;
  perform _fin_starter(co);
  return jsonb_build_object('asof', p_asof, 'accounts', (select coalesce(jsonb_agg(jsonb_build_object('id', a.id, 'code', a.code, 'name', a.name, 'type', a.type,
      'debit', greatest(x.bal, 0), 'credit', greatest(-x.bal, 0)) order by a.code), '[]')
    from fin_accounts a join (select l.account_id, sum(l.amount) bal from _gl_lines(co) l where l.d <= p_asof group by 1) x on x.account_id = a.id where a.company_id = co and x.bal <> 0));
end $$;

-- General ledger: for each account, what it held going in, every entry in the dates, and what it holds coming out.
create function public.fin_general_ledger(p_from date, p_to date) returns jsonb language plpgsql security definer set search_path = public as $$
declare co uuid := my_company(); n int;
begin
  perform _need('owner','pm','accounting');
  if p_from is null or p_to is null or p_to < p_from then raise exception 'Choose the dates.'; end if;
  perform _fin_starter(co);
  select count(*) into n from _gl_lines(co) l where l.d between p_from and p_to;
  if n > 20000 then raise exception 'That is % entries. Choose a shorter period.', n; end if;
  return jsonb_build_object('from', p_from, 'to', p_to, 'count', n, 'accounts', (
    with g as materialized (select l.d, l.account_id, l.amount, l.source, l.label, (select 'J-' || j.number from jobs j where j.id = l.job_id) job from _gl_lines(co) l where l.d <= p_to and l.amount <> 0),
    o as (select account_id, sum(amount) bal from g where d < p_from group by 1),
    e as (select account_id, jsonb_agg(jsonb_build_object('date', d, 'label', label, 'source', source, 'job', job, 'debit', greatest(amount, 0), 'credit', greatest(-amount, 0)) order by d, label) lines from g where d >= p_from group by 1)
    select coalesce(jsonb_agg(jsonb_build_object('id', a.id, 'code', a.code, 'name', a.name, 'type', a.type, 'opening', coalesce(o.bal, 0), 'lines', coalesce(e.lines, '[]'::jsonb)) order by a.code), '[]')
    from fin_accounts a left join o on o.account_id = a.id left join e on e.account_id = a.id
    where a.company_id = co and (coalesce(o.bal, 0) <> 0 or e.lines is not null)));
end $$;

revoke execute on function public._1099_threshold(int) from public, anon, authenticated;
revoke execute on function public.fin_1099(int), public.fin_trial_balance(date), public.fin_general_ledger(date, date) from public, anon;
grant execute on function public.fin_1099(int), public.fin_trial_balance(date), public.fin_general_ledger(date, date) to authenticated, service_role;
