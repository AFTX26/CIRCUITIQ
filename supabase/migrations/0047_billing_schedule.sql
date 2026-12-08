-- 0047: billing schedules and unbilled work. A job gets a list of payments (a share of the contract or a fixed
-- amount), each tied to when it comes due: at signing, on a date, when the rough-in or trim-out work orders are
-- complete, or when someone in the office says so. A payment that has come due and has no invoice yet is work
-- done and not billed. One click turns it into a draft invoice. The same figures feed the cash forecast.

create table public.billing_milestones (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null default public.my_company() references public.companies(id) on delete cascade,
  job_id uuid not null references public.jobs(id) on delete cascade,
  position int not null default 0,
  description text not null check (length(trim(description)) > 0),
  pct numeric(6,3) check (pct > 0 and pct <= 100),      -- a share of the contract, which moves with change orders
  amount numeric(14,2) check (amount > 0),               -- or a fixed amount
  bill_when text not null default 'manual' check (bill_when in ('now','date','rough','trim','manual')),
  due_on date,                                           -- the date for 'date'; for the others, when it is expected
  ready_at timestamptz,                                  -- set by the office: bill this now, whatever the rule says
  invoice_id uuid references public.invoices(id) on delete set null,
  created_at timestamptz not null default now(),
  constraint billing_milestones_one_basis check ((pct is null) <> (amount is null)),
  constraint billing_milestones_date check (bill_when <> 'date' or due_on is not null)
);
create index billing_milestones_job on public.billing_milestones (job_id, position);
create index billing_milestones_invoice on public.billing_milestones (invoice_id);
alter table public.billing_milestones enable row level security;
create policy office_read on public.billing_milestones for select to authenticated using (company_id = (select my_company()) and (select my_role()) in ('owner','pm','accounting'));
create policy office_insert on public.billing_milestones for insert to authenticated with check (company_id = (select my_company()) and (select my_role()) in ('owner','pm','accounting'));
create policy office_update on public.billing_milestones for update to authenticated using (company_id = (select my_company()) and (select my_role()) in ('owner','pm','accounting')) with check (company_id = (select my_company()));
create policy office_delete on public.billing_milestones for delete to authenticated using (company_id = (select my_company()) and (select my_role()) in ('owner','pm','accounting'));
revoke all on public.billing_milestones from anon;

create function public._bm_guard() returns trigger language plpgsql security definer set search_path = public as $$
declare n int; c uuid;
begin
  if tg_op in ('UPDATE','DELETE') and old.invoice_id is not null and (tg_op = 'DELETE' or new.pct is distinct from old.pct or new.amount is distinct from old.amount or new.job_id <> old.job_id) then
    select number into n from invoices where id = old.invoice_id and status in ('sent','paid');
    if n is not null and exists (select 1 from jobs where id = old.job_id) then raise exception 'This payment was billed on INV-%. Void that invoice to change it.', n; end if;
  end if;
  if tg_op = 'DELETE' then return old; end if;
  select company_id into c from jobs where id = new.job_id;
  if c is null or c <> new.company_id then raise exception 'Job not found.'; end if;
  return new;
end $$;
create trigger bm_guard before insert or update or delete on public.billing_milestones for each row execute function public._bm_guard();

-- Has it come due? The office's say-so, the date, or every work order of that phase finished.
create function public._bm_ready(m public.billing_milestones) returns boolean language sql stable security definer set search_path = public as $$
  select m.ready_at is not null or m.bill_when = 'now'
    or (m.bill_when = 'date' and m.due_on <= (now() at time zone 'America/Chicago')::date)
    or (m.bill_when in ('rough','trim')
        and exists (select 1 from work_orders w where w.job_id = m.job_id and w.phase = m.bill_when and w.status not in ('void','declined','expired'))
        and not exists (select 1 from work_orders w where w.job_id = m.job_id and w.phase = m.bill_when and w.status not in ('void','declined','expired','complete','invoiced','paid')))
$$;

-- When it is expected to come due: the date given, or the end of that phase's work on the calendar.
create function public._bm_expected(m public.billing_milestones) returns date language sql stable security definer set search_path = public as $$
  select coalesce(m.due_on,
    case when m.bill_when = 'now' then (now() at time zone 'America/Chicago')::date
         when m.bill_when in ('rough','trim') then (select max(coalesce((w.completed_at at time zone 'America/Chicago')::date, w.scheduled_end, w.target_end))
            from work_orders w where w.job_id = m.job_id and w.phase = m.bill_when and w.status not in ('void','declined','expired')) end)
$$;

-- Every payment on the company's schedules, worked out: its amount today and where it stands.
create function public._bm_rows(p_co uuid) returns table (id uuid, job_id uuid, "position" int, description text, pct numeric, fixed numeric, bill_when text, due_on date, ready_at timestamptz,
  amount numeric, state text, ready boolean, expected_on date, invoice_id uuid, invoice_number int, invoice_due date)
language sql stable security definer set search_path = public as $$
  select m.id, m.job_id, m.position, m.description, m.pct, m.amount, m.bill_when, m.due_on, m.ready_at,
    case when i.id is not null then i.total when m.pct is not null then round(j.contract_amount * m.pct / 100, 2) else m.amount end,
    case when i.id is not null then i.status when _bm_ready(m) then 'ready' else 'planned' end,
    _bm_ready(m), _bm_expected(m), i.id, i.number, i.due_date
  from billing_milestones m join jobs j on j.id = m.job_id
    left join invoices i on i.id = m.invoice_id and i.status <> 'void'
  where m.company_id = p_co
$$;

-- One job's schedule with the figures around it.
create function public.billing_schedule(p_job uuid) returns jsonb language plpgsql stable security definer set search_path = public as $$
declare j jobs; v_rows jsonb; v_sched numeric; v_ready numeric; v_billed numeric; v_recv numeric; v_draft numeric;
begin
  perform _need('owner','pm','accounting');
  select * into j from jobs where id = p_job and company_id = my_company();
  if not found then raise exception 'Job not found.'; end if;
  select coalesce(jsonb_agg(to_jsonb(r) order by r.position, r.description), '[]'), coalesce(sum(r.amount), 0), coalesce(sum(r.amount) filter (where r.state in ('ready','draft') and r.ready), 0)
    into v_rows, v_sched, v_ready from _bm_rows(j.company_id) r where r.job_id = p_job;
  select coalesce(sum(total) filter (where status in ('sent','paid')), 0), coalesce(sum(paid_amount) filter (where status = 'paid'), 0), coalesce(sum(total) filter (where status = 'draft'), 0)
    into v_billed, v_recv, v_draft from invoices where job_id = p_job;
  return jsonb_build_object('contract', j.contract_amount, 'method', j.billing_method, 'scheduled', v_sched, 'unscheduled', j.contract_amount - v_sched,
    'billed', v_billed, 'received', v_recv, 'drafts', v_draft, 'to_bill', j.contract_amount - v_billed, 'ready', v_ready, 'milestones', v_rows);
end $$;

-- A standard schedule to start from. Only on a job that has none.
create function public.billing_schedule_template(p_job uuid, p_template text) returns int language plpgsql security definer set search_path = public as $$
declare co uuid := my_company(); n int;
begin
  perform _need('owner','pm','accounting');
  if not exists (select 1 from jobs where id = p_job and company_id = co) then raise exception 'Job not found.'; end if;
  if exists (select 1 from billing_milestones where job_id = p_job) then raise exception 'This job already has a billing schedule.'; end if;
  insert into billing_milestones (company_id, job_id, position, description, pct, bill_when)
  select co, p_job, x.pos, x.d, x.p, x.w from (values
    ('rough_trim', 1, 'Rough-in complete', 50, 'rough'), ('rough_trim', 2, 'Trim-out complete', 50, 'trim'),
    ('rough_trim_final', 1, 'Rough-in complete', 50, 'rough'), ('rough_trim_final', 2, 'Trim-out complete', 40, 'trim'), ('rough_trim_final', 3, 'Final payment, after the final inspection', 10, 'manual'),
    ('deposit', 1, 'Deposit at signing', 10, 'now'), ('deposit', 2, 'Rough-in complete', 40, 'rough'), ('deposit', 3, 'Trim-out complete', 40, 'trim'), ('deposit', 4, 'Final payment, after the final inspection', 10, 'manual')
  ) x(t, pos, d, p, w) where x.t = p_template;
  get diagnostics n = row_count;
  if n = 0 then raise exception 'Unknown schedule.'; end if;
  return n;
end $$;

-- Turn one payment into a draft invoice for its amount today.
create function public.billing_milestone_bill(p_id uuid, p_due date default null) returns uuid language plpgsql security definer set search_path = public as $$
declare co uuid := my_company(); r record; v uuid;
begin
  perform _need('owner','pm','accounting');
  select * into r from _bm_rows(co) x where x.id = p_id;
  if not found then raise exception 'Payment not found.'; end if;
  if r.invoice_id is not null then raise exception 'This payment is already on INV-%.', r.invoice_number; end if;
  if coalesce(r.amount, 0) <= 0 then raise exception 'There is nothing to bill: the contract amount is zero.'; end if;
  insert into invoices (company_id, job_id, title, due_date) values (co, r.job_id, r.description, p_due) returning id into v;
  insert into invoice_lines (company_id, invoice_id, description, amount) values (co, v, r.description, r.amount);
  update billing_milestones set invoice_id = v where id = p_id;
  return v;
end $$;

-- Across the company: what each open job has left to bill, what has come due and isn't invoiced, and every payment
-- still to be billed with the date it is expected (the cash forecast reads these).
create function public.unbilled_work() returns jsonb language plpgsql stable security definer set search_path = public as $$
declare co uuid := my_company(); v_jobs jsonb; v_up jsonb;
begin
  perform _need('owner','pm','accounting');
  with r as (select * from _bm_rows(co)),
  i as (select job_id, coalesce(sum(total) filter (where status in ('sent','paid')), 0) billed, coalesce(sum(paid_amount) filter (where status = 'paid'), 0) received from invoices where company_id = co group by 1),
  m as (select job_id, count(*) n, coalesce(sum(amount), 0) scheduled,
      coalesce(sum(amount) filter (where ready and state in ('ready','draft')), 0) ready, count(*) filter (where ready and state in ('ready','draft')) ready_n,
      (select jsonb_build_object('description', x.description, 'amount', x.amount, 'expected_on', x.expected_on) from r x
        where x.job_id = r.job_id and x.state = 'planned' order by x.position, x.description limit 1) next_up
    from r group by 1),
  x as (select j.id, j.number, j.name, cu.name customer_name, j.status, j.billing_method, j.contract_amount contract, coalesce(i.billed, 0) billed, coalesce(i.received, 0) received,
      coalesce(m.n, 0) n, coalesce(m.scheduled, 0) scheduled, coalesce(m.ready, 0) ready, coalesce(m.ready_n, 0) ready_n, m.next_up
    from jobs j left join customers cu on cu.id = j.customer_id left join i on i.job_id = j.id left join m on m.job_id = j.id
    where j.company_id = co and j.status <> 'canceled')
  select coalesce(jsonb_agg(jsonb_build_object('job_id', id, 'number', number, 'name', name, 'customer_name', customer_name, 'status', status, 'method', billing_method,
      'contract', contract, 'billed', billed, 'received', received, 'to_bill', contract - billed, 'milestones', n, 'scheduled', scheduled, 'ready', ready, 'ready_count', ready_n, 'next', next_up)
      order by ready desc, contract - billed desc, number desc), '[]')
    into v_jobs from x where contract - billed <> 0 or ready > 0;
  select coalesce(jsonb_agg(jsonb_build_object('id', r.id, 'job_id', r.job_id, 'number', j.number, 'name', j.name, 'description', r.description, 'amount', r.amount,
      'state', r.state, 'ready', r.ready, 'expected_on', r.expected_on) order by r.expected_on nulls last, j.number, r.position), '[]')
    into v_up from _bm_rows(co) r join jobs j on j.id = r.job_id where r.state in ('planned','ready','draft') and j.status <> 'canceled';
  return jsonb_build_object('jobs', v_jobs, 'upcoming', v_up);
end $$;

-- Sample data: the sample houses billed by invoice get the two-draw schedule their sample invoices already follow.
create function public._demo_billing(p_co uuid) returns void language plpgsql security definer set search_path = public as $$
declare j record;
begin
  for j in select jb.id from jobs jb where jb.company_id = p_co and jb.billing_method = 'invoice' and jb.status <> 'canceled'
      and jb.id in (select id from demo_rows where company_id = p_co and tbl = 'jobs') and not exists (select 1 from billing_milestones m where m.job_id = jb.id) loop
    insert into billing_milestones (company_id, job_id, position, description, pct, bill_when, invoice_id)
    select p_co, j.id, x.pos, x.d, 50, x.w, (select i.id from invoices i where i.job_id = j.id and i.status <> 'void' and i.title like x.t order by i.number limit 1)
    from (values (1, 'Rough-in draw (50%)', 'rough', 'Rough-in%'), (2, 'Final draw (50%)', 'trim', 'Final%')) x(pos, d, w, t);
  end loop;
end $$;

create or replace function public.demo_load() returns jsonb language plpgsql security definer set search_path = public as $$
begin
  perform _demo_load_base();
  perform _demo_extras();
  perform _demo_billing(my_company());
  delete from notifications where company_id = my_company() and created_at = now();
  return demo_status();
end $$;

select public._demo_billing(c.company_id) from (select distinct company_id from public.demo_rows) c;

revoke execute on function public._bm_guard(), public._bm_ready(public.billing_milestones), public._bm_expected(public.billing_milestones), public._bm_rows(uuid), public._demo_billing(uuid) from public, anon, authenticated;
revoke execute on function public.billing_schedule(uuid), public.billing_schedule_template(uuid, text), public.billing_milestone_bill(uuid, date), public.unbilled_work() from public, anon;
grant execute on function public.billing_schedule(uuid), public.billing_schedule_template(uuid, text), public.billing_milestone_bill(uuid, date), public.unbilled_work() to authenticated, service_role;
