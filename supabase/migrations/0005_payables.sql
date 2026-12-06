-- Crew pay runs through payables, not payroll. Approving a completed work order creates the crew's invoice from the
-- square footage, rate, adders and deductions. The crew confirms it and signs the lien waiver, accounting pays it in a
-- payment run, and the totals feed the 1099 report.

create table public.payment_runs (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies(id) on delete cascade,
  number int not null,
  pay_date date not null,
  status text not null default 'open' check (status in ('open','paid')),
  total numeric(14,2) not null default 0,
  method text not null default '', reference text not null default '',
  created_by uuid default auth.uid(), created_at timestamptz not null default now(),
  paid_by uuid, paid_at timestamptz,
  unique (company_id, number)
);
select public._mk_policies('public.payment_runs', '{owner,accounting}', null);

create table public.crew_invoices (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies(id) on delete cascade,
  crew_id uuid not null references public.crews(id) on delete restrict,
  work_order_id uuid not null references public.work_orders(id) on delete restrict,
  number int not null,
  kind text not null default 'work_order' check (kind in ('work_order','holdback')),
  amount numeric(12,2) not null,
  detail jsonb not null default '{}',                     -- the inputs the amount was calculated from
  status text not null default 'pending_confirm' check (status in ('pending_confirm','confirmed','scheduled','paid','void')),
  confirmed_at timestamptz, confirmed_by uuid,
  waiver_name text, waiver_signed_at timestamptz, waiver_text text,
  payment_run_id uuid references public.payment_runs(id) on delete set null,
  paid_at timestamptz,
  created_at timestamptz not null default now(),
  unique (company_id, number)
);
create index crew_invoices_crew on public.crew_invoices (crew_id, status);
create index crew_invoices_wo on public.crew_invoices (work_order_id);
create unique index crew_invoices_one_per_kind on public.crew_invoices (work_order_id, kind) where status <> 'void';
alter table public.crew_invoices enable row level security;
create policy office_read on public.crew_invoices for select to authenticated
  using (company_id = (select my_company()) and (select my_role()) in ('owner','pm','accounting'));
create policy crew_read on public.crew_invoices for select to authenticated using (crew_id = (select my_crew()));

create function public._wo_invoice_detail(w public.work_orders) returns jsonb language sql stable security definer set search_path = public as $$
  select jsonb_build_object('work_order', w.number, 'revision', w.revision, 'phase', w.phase, 'address', w.address, 'job_number', w.job_number,
    'sqft', w.sqft, 'rate', w.rate, 'base', w.base_amount, 'adders_total', w.adders_amount, 'backcharges_total', w.backcharge_amount,
    'total', w.total_amount, 'holdback_pct', w.holdback_pct, 'holdback', w.holdback_amount,
    'adders', coalesce((select jsonb_agg(jsonb_build_object('name', name, 'qty', qty, 'unit_price', unit_price, 'amount', amount) order by created_at) from work_order_adders where work_order_id = w.id and status = 'approved'), '[]'),
    'backcharges', coalesce((select jsonb_agg(jsonb_build_object('reason', reason, 'amount', amount) order by created_at) from work_order_backcharges where work_order_id = w.id), '[]'))
$$;

-- Office approves completed work: the work order's pay is frozen into an invoice for the crew to confirm.
create function public.wo_approve(p_id uuid, p_inspection uuid default null) returns uuid language plpgsql security definer set search_path = public as $$
declare w work_orders := _wo_office(p_id, 'owner','pm'); v_inv uuid; v_amount numeric;
begin
  if w.status <> 'complete' then raise exception 'Only work the crew has marked complete can be approved (this order is %).', replace(w.status, '_', ' '); end if;
  if exists (select 1 from work_order_adders where work_order_id = p_id and status = 'requested') then
    raise exception 'Decide the crew''s requested extras before approving.'; end if;
  if p_inspection is not null then
    update inspections set work_order_id = p_id where id = p_inspection and job_id = w.job_id and company_id = w.company_id;
    if not found then raise exception 'That inspection isn''t on this job.'; end if;
  end if;
  perform _wo_recalc(p_id);
  select * into w from work_orders where id = p_id;
  -- holdback is skipped when the inspection for this order has already passed
  if w.holdback_amount > 0 and exists (select 1 from inspections where work_order_id = p_id and result = 'passed') then
    update work_orders set holdback_amount = 0, holdback_released_at = now() where id = p_id returning * into w;
  end if;
  v_amount := w.total_amount - w.holdback_amount;
  insert into crew_invoices (company_id, crew_id, work_order_id, number, kind, amount, detail)
  values (w.company_id, w.crew_id, p_id, _next_no(w.company_id, 'crew_invoice'), 'work_order', v_amount, _wo_invoice_detail(w))
  returning id into v_inv;
  update work_orders set status = 'invoiced', approved_at = now(), approved_by = auth.uid() where id = p_id;
  perform _log(w.company_id, 'work_order', p_id, 'approved', jsonb_build_object('by', my_name(), 'amount', v_amount, 'holdback', w.holdback_amount));
  perform _wo_tell_crew(w, 'Approved: ' || _wo_label(w), 'Your invoice for $' || to_char(v_amount, 'FM999,999,990.00') || ' is ready to confirm.');
  return v_inv;
end $$;

-- An adder or backcharge after approval re-prices the unpaid invoice and asks the crew to confirm the new amount.
create function public._wo_invoice_sync(p_id uuid) returns void language plpgsql security definer set search_path = public as $$
declare w work_orders; i crew_invoices;
begin
  select * into w from work_orders where id = p_id;
  select * into i from crew_invoices where work_order_id = p_id and kind = 'work_order' and status <> 'void' for update;
  if not found then return; end if;
  if i.status = 'paid' then raise exception 'This work order''s invoice is already paid.'; end if;
  if i.amount = w.total_amount - w.holdback_amount then return; end if;
  if i.payment_run_id is not null then update payment_runs set total = total - i.amount where id = i.payment_run_id and status = 'open'; end if;
  update crew_invoices set amount = w.total_amount - w.holdback_amount, detail = _wo_invoice_detail(w), status = 'pending_confirm',
    confirmed_at = null, confirmed_by = null, waiver_name = null, waiver_signed_at = null, waiver_text = null, payment_run_id = null where id = i.id;
end $$;

-- Crew lead confirms the invoice and signs the lien waiver for it in one step.
create function public.crew_invoice_confirm(p_id uuid, p_signer text) returns void language plpgsql security definer set search_path = public as $$
declare i crew_invoices; v_text text;
begin
  if my_crew() is null then raise exception 'Only a crew lead can confirm an invoice.' using errcode = '42501'; end if;
  select * into i from crew_invoices where id = p_id and crew_id = my_crew() for update;
  if not found then raise exception 'Invoice not found.'; end if;
  if i.status <> 'pending_confirm' then raise exception 'This invoice was already confirmed.'; end if;
  if length(trim(coalesce(p_signer, ''))) < 2 then raise exception 'Type your full legal name to sign the lien waiver.'; end if;
  select waiver_text into v_text from companies where id = i.company_id;
  update crew_invoices set status = 'confirmed', confirmed_at = now(), confirmed_by = auth.uid(),
    waiver_name = left(trim(p_signer), 120), waiver_signed_at = now(), waiver_text = v_text where id = p_id;
  perform _log(i.company_id, 'work_order', i.work_order_id, 'invoice_confirmed', jsonb_build_object('invoice', i.number, 'amount', i.amount, 'waiver_signed_by', trim(p_signer)));
  perform _notify_roles(i.company_id, '{owner,accounting}', 'Crew invoice confirmed', 'Invoice ' || i.number || ' for $' || to_char(i.amount, 'FM999,999,990.00') || ' is ready to pay.', '/payables');
end $$;

-- Accounting gathers every confirmed invoice from a compliant crew into a payment run.
-- Returns {run, added, held}: held = invoices left out because the crew's insurance, license or paperwork has lapsed.
create function public.payment_run_create(p_pay_date date) returns jsonb language plpgsql security definer set search_path = public as $$
declare v_run uuid; v_added int := 0; v_held int := 0; v_total numeric := 0; i crew_invoices;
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
  if v_run is not null then update payment_runs set total = v_total where id = v_run; end if;
  return jsonb_build_object('run', v_run, 'added', v_added, 'held', v_held);
end $$;

create function public.payment_run_remove(p_invoice uuid) returns void language plpgsql security definer set search_path = public as $$
declare i crew_invoices;
begin
  perform _need('owner','accounting');
  select * into i from crew_invoices where id = p_invoice and company_id = my_company() and status = 'scheduled' for update;
  if not found then raise exception 'That invoice isn''t in an open payment run.'; end if;
  update payment_runs set total = total - i.amount where id = i.payment_run_id and status = 'open';
  if not found then raise exception 'That payment run is already paid.'; end if;
  update crew_invoices set status = 'confirmed', payment_run_id = null where id = i.id;
end $$;

create function public.payment_run_pay(p_run uuid, p_method text, p_reference text) returns void language plpgsql security definer set search_path = public as $$
declare r payment_runs; i crew_invoices; w work_orders;
begin
  perform _need('owner','accounting');
  select * into r from payment_runs where id = p_run and company_id = my_company() for update;
  if not found then raise exception 'Payment run not found.'; end if;
  if r.status <> 'open' then raise exception 'This payment run was already paid.'; end if;
  if not exists (select 1 from crew_invoices where payment_run_id = p_run and status = 'scheduled') then raise exception 'This payment run is empty.'; end if;
  for i in select * from crew_invoices where payment_run_id = p_run and status = 'scheduled' for update loop
    update crew_invoices set status = 'paid', paid_at = now() where id = i.id;
    if i.kind = 'work_order' then update work_orders set status = 'paid' where id = i.work_order_id and status = 'invoiced'; end if;
    select * into w from work_orders where id = i.work_order_id;
    perform _log(i.company_id, 'work_order', i.work_order_id, 'paid', jsonb_build_object('invoice', i.number, 'amount', i.amount, 'run', r.number));
    perform _wo_tell_crew(w, 'Paid: invoice ' || i.number, '$' || to_char(i.amount, 'FM999,999,990.00') || ' for ' || _wo_label(w) || '.');
  end loop;
  update payment_runs set status = 'paid', paid_at = now(), paid_by = auth.uid(), method = left(coalesce(p_method, ''), 60), reference = left(coalesce(p_reference, ''), 120),
    total = (select coalesce(sum(amount), 0) from crew_invoices where payment_run_id = p_run) where id = p_run;
end $$;

-- A passed inspection releases the holdback on that work order as its own invoice.
create function public._inspection_result() returns trigger language plpgsql security definer set search_path = public as $$
declare w work_orders;
begin
  if new.result = 'passed' and (tg_op = 'INSERT' or old.result is distinct from 'passed') then
    if new.result_on is null then new.result_on := current_date; end if;
  end if;
  return new;
end $$;
create trigger inspection_result before insert or update on public.inspections for each row execute function public._inspection_result();

create function public._inspection_release() returns trigger language plpgsql security definer set search_path = public as $$
declare w work_orders;
begin
  if new.result = 'passed' and new.work_order_id is not null then
    select * into w from work_orders where id = new.work_order_id for update;
    if w.holdback_amount > 0 and w.holdback_released_at is null then
      if w.status in ('invoiced','paid') then
        insert into crew_invoices (company_id, crew_id, work_order_id, number, kind, amount, detail)
        values (w.company_id, w.crew_id, w.id, _next_no(w.company_id, 'crew_invoice'), 'holdback', w.holdback_amount,
          jsonb_build_object('work_order', w.number, 'phase', w.phase, 'address', w.address, 'job_number', w.job_number, 'holdback_pct', w.holdback_pct, 'holdback', w.holdback_amount, 'released_by_inspection', new.id));
        update work_orders set holdback_released_at = now() where id = w.id;
        perform _wo_tell_crew(w, 'Holdback released: ' || _wo_label(w), 'The inspection passed. Your holdback invoice is ready to confirm.');
      else
        -- not approved yet: nothing was held, so nothing will be
        update work_orders set holdback_amount = 0, holdback_released_at = now() where id = w.id;
      end if;
      insert into activity (company_id, entity, entity_id, action, detail, actor_id, actor_name)
      values (w.company_id, 'work_order', w.id, 'holdback_released', jsonb_build_object('amount', w.holdback_amount), auth.uid(), coalesce(my_name(), 'System'));
    end if;
  elsif new.result = 'failed' and new.work_order_id is not null and (tg_op = 'INSERT' or old.result is distinct from 'failed') then
    select * into w from work_orders where id = new.work_order_id;
    perform _wo_tell_office(w, 'Inspection failed: ' || _wo_label(w), coalesce(nullif(new.notes, ''), 'See the inspection notes.'));
  end if;
  return null;
end $$;
create trigger inspection_release after insert or update of result, work_order_id on public.inspections for each row execute function public._inspection_release();

-- Year-end: what each crew was paid in a calendar year, and whether it reaches the reporting threshold.
create function public.crew_1099(p_year int) returns table (crew_id uuid, crew_name text, legal_name text, total_paid numeric, invoices int, reportable boolean)
language sql stable security definer set search_path = public as $$
  select c.id, c.name, c.legal_name, coalesce(sum(i.amount), 0), count(i.id)::int,
         coalesce(sum(i.amount), 0) >= (select ten99_threshold from companies where id = my_company())
  from crews c left join crew_invoices i on i.crew_id = c.id and i.status = 'paid' and extract(year from i.paid_at at time zone 'America/Chicago') = p_year
  where c.company_id = my_company() and has_role('owner','accounting')
  group by c.id, c.name, c.legal_name order by c.name
$$;
