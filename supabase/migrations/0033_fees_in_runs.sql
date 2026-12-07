-- Inspection fees are paid in payment runs with crew invoices. A run gathers every signed-off fee that hasn't been
-- paid, next to the confirmed crew invoices; paying the run pays them and tells each inspector. A fee can still be
-- marked paid by itself while it is not in a run. A fee walked by someone on a crew whose insurance, license or
-- paperwork has lapsed is held back, like that crew's invoices.
alter table public.work_inspections add column payment_run_id uuid references public.payment_runs(id) on delete set null;
create index work_inspections_run on public.work_inspections (payment_run_id) where payment_run_id is not null;

create or replace function public.payment_run_create(p_pay_date date) returns jsonb language plpgsql security definer set search_path = public as $$
declare v_run uuid; v_added int := 0; v_fees int := 0; v_held int := 0; v_total numeric := 0; i crew_invoices; f record;
begin
  perform _need('owner','accounting');
  if p_pay_date is null then raise exception 'Pick the pay date.'; end if;
  for i in select * from crew_invoices where company_id = my_company() and status = 'confirmed' and payment_run_id is null order by number for update loop
    if array_length(crew_compliance(i.crew_id), 1) > 0 then v_held := v_held + 1; continue; end if;
    if v_run is null then
      insert into payment_runs (company_id, number, pay_date) values (my_company(), _next_no(my_company(), 'payment_run'), p_pay_date) returning id into v_run;
    end if;
    update crew_invoices set status = 'scheduled', payment_run_id = v_run where id = i.id;
    v_added := v_added + 1; v_total := v_total + i.amount;
  end loop;
  for f in select w.id, w.fee, p.crew_id from work_inspections w join profiles p on p.id = w.assigned_to
           where w.company_id = my_company() and w.status = 'done' and w.fee > 0 and w.fee_paid_at is null and w.payment_run_id is null order by w.signed_at for update of w loop
    if f.crew_id is not null and array_length(crew_compliance(f.crew_id), 1) > 0 then v_held := v_held + 1; continue; end if;
    if v_run is null then
      insert into payment_runs (company_id, number, pay_date) values (my_company(), _next_no(my_company(), 'payment_run'), p_pay_date) returning id into v_run;
    end if;
    update work_inspections set payment_run_id = v_run where id = f.id;
    v_fees := v_fees + 1; v_total := v_total + f.fee;
  end loop;
  if v_run is not null then update payment_runs set total = v_total where id = v_run; end if;
  return jsonb_build_object('run', v_run, 'added', v_added, 'fees', v_fees, 'held', v_held);
end $$;

create function public.payment_run_remove_fee(p_fee uuid) returns void language plpgsql security definer set search_path = public as $$
declare w work_inspections;
begin
  perform _need('owner','accounting');
  select * into w from work_inspections where id = p_fee and company_id = my_company() and payment_run_id is not null and fee_paid_at is null for update;
  if not found then raise exception 'That fee isn''t in an open payment run.'; end if;
  update payment_runs set total = total - w.fee where id = w.payment_run_id and status = 'open';
  if not found then raise exception 'That payment run is already paid.'; end if;
  update work_inspections set payment_run_id = null where id = w.id;
end $$;

create or replace function public.payment_run_pay(p_run uuid, p_method text, p_reference text) returns void language plpgsql security definer set search_path = public as $$
declare r payment_runs; i crew_invoices; w work_orders; f work_inspections;
begin
  perform _need('owner','accounting');
  select * into r from payment_runs where id = p_run and company_id = my_company() for update;
  if not found then raise exception 'Payment run not found.'; end if;
  if r.status <> 'open' then raise exception 'This payment run was already paid.'; end if;
  if not exists (select 1 from crew_invoices where payment_run_id = p_run and status = 'scheduled') and not exists (select 1 from work_inspections where payment_run_id = p_run and fee_paid_at is null) then raise exception 'This payment run is empty.'; end if;
  for i in select * from crew_invoices where payment_run_id = p_run and status = 'scheduled' for update loop
    update crew_invoices set status = 'paid', paid_at = now() where id = i.id;
    if i.kind = 'work_order' then update work_orders set status = 'paid' where id = i.work_order_id and status = 'invoiced'; end if;
    select * into w from work_orders where id = i.work_order_id;
    perform _log(i.company_id, 'work_order', i.work_order_id, 'paid', jsonb_build_object('invoice', i.number, 'amount', i.amount, 'run', r.number));
    perform _wo_tell_crew(w, 'Paid: invoice ' || i.number, '$' || to_char(i.amount, 'FM999,999,990.00') || ' for ' || _wo_label(w) || '.');
  end loop;
  for f in select * from work_inspections where payment_run_id = p_run and fee_paid_at is null for update loop
    update work_inspections set fee_paid_at = now() where id = f.id;
    perform _notify(f.assigned_to, 'Paid: inspection fee', '$' || to_char(f.fee, 'FM999,999,990.00') || ' for the ' || case f.kind when 'post' then 'post-work' else 'pre-work' end || ' inspection at ' || (select name from jobs where id = f.job_id) || '.', null);
  end loop;
  update payment_runs set status = 'paid', paid_at = now(), paid_by = auth.uid(), method = left(coalesce(p_method, ''), 60), reference = left(coalesce(p_reference, ''), 120),
    total = (select coalesce(sum(amount), 0) from crew_invoices where payment_run_id = p_run) + (select coalesce(sum(fee), 0) from work_inspections where payment_run_id = p_run) where id = p_run;
end $$;

create or replace function public.work_inspection_fee_paid(p_id uuid) returns void language plpgsql security definer set search_path = public as $$
begin
  perform _need('owner','accounting');
  if exists (select 1 from work_inspections where id = p_id and company_id = my_company() and payment_run_id is not null and fee_paid_at is null) then raise exception 'This fee is in a payment run. Pay the run, or take the fee out of it first.'; end if;
  update work_inspections set fee_paid_at = now() where id = p_id and company_id = my_company() and status = 'done' and fee > 0 and fee_paid_at is null;
  if not found then raise exception 'There is no unpaid fee on that inspection.'; end if;
end $$;

create or replace function public.work_inspection_fees() returns jsonb language plpgsql stable security definer set search_path = public as $$
begin
  perform _need('owner','pm','accounting');
  return (select coalesce(jsonb_agg(jsonb_build_object('id', i.id, 'kind', i.kind, 'status', i.status, 'fee', i.fee, 'fee_paid_at', i.fee_paid_at, 'scheduled_for', i.scheduled_for, 'signed_at', i.signed_at,
      'who', coalesce(nullif(p.full_name, ''), p.email), 'crew', c.name, 'crew_id', c.id, 'job_id', i.job_id, 'job', j.name, 'work_order_id', i.work_order_id,
      'work_order', (select 'WO-' || w.number from work_orders w where w.id = i.work_order_id), 'payment_run_id', i.payment_run_id, 'run', (select r.number from payment_runs r where r.id = i.payment_run_id))
      order by (i.fee_paid_at is not null), i.signed_at desc nulls first, i.scheduled_for desc), '[]')
    from work_inspections i join jobs j on j.id = i.job_id left join profiles p on p.id = i.assigned_to left join crews c on c.id = p.crew_id
    where i.company_id = my_company() and i.fee > 0);
end $$;

-- A fee paid in a run shows at the bank inside the run's total, so it is no longer offered by itself.
create or replace function public._bank_candidates(t public.bank_txns) returns table (kind text, id uuid, label text, doc_date date, paid boolean) language sql stable security definer set search_path = public as $$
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
    from work_inspections w join profiles p on p.id = w.assigned_to where t.amount < 0 and w.company_id = t.company_id and w.status = 'done' and w.payment_run_id is null and w.fee = -t.amount
    union all
    select 'invoice', n.id, 'Invoice INV-' || n.number || ': ' || coalesce((select cu.name from customers cu join jobs j on j.customer_id = cu.id where j.id = n.job_id), (select j.name from jobs j where j.id = n.job_id)), coalesce(n.paid_on, n.due_date, n.issue_date),
      (n.status = 'paid' and abs(n.paid_on - t.txn_date) <= 7)
    from invoices n where t.amount > 0 and n.company_id = t.company_id and ((n.status = 'paid' and n.paid_amount = t.amount) or (n.status = 'sent' and n.total - n.paid_amount = t.amount))
  ) x where not exists (select 1 from bank_txns o where o.company_id = t.company_id and o.match_kind = x.kind and o.match_id = x.id)
  order by x.paid desc, abs(x.doc_date - t.txn_date)
$$;

revoke execute on function public.payment_run_remove_fee(uuid) from public, anon;
grant execute on function public.payment_run_remove_fee(uuid) to authenticated, service_role;
