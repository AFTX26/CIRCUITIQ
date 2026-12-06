-- Jobs: the house, its readiness for each crew phase, budget, manual costs, permits, inspections, change orders, files.

create table public.jobs (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null default public.my_company() references public.companies(id) on delete cascade,
  number int not null,
  customer_id uuid references public.customers(id) on delete set null,
  lead_id uuid references public.leads(id) on delete set null,
  estimate_id uuid references public.estimates(id) on delete set null,
  name text not null check (length(trim(name)) > 0),
  address text not null default '', city text not null default '', subdivision text not null default '', lot text not null default '',
  plan_name text not null default '',
  sqft_living numeric(10,2) not null default 0 check (sqft_living >= 0),
  sqft_garage numeric(10,2) not null default 0 check (sqft_garage >= 0),
  sqft_porch numeric(10,2) not null default 0 check (sqft_porch >= 0),
  sqft_patio numeric(10,2) not null default 0 check (sqft_patio >= 0),
  sqft_other numeric(10,2) not null default 0 check (sqft_other >= 0),
  sqft_under_roof numeric(10,2) generated always as (sqft_living + sqft_garage + sqft_porch + sqft_patio + sqft_other) stored,
  sqft_locked_at timestamptz,                             -- set when the first work order is issued
  contract_amount numeric(14,2) not null default 0,
  billing_method text not null default 'invoice' check (billing_method in ('invoice','pay_app')),
  retainage_pct numeric(5,2) not null default 0 check (retainage_pct between 0 and 20),
  status text not null default 'pre_construction' check (status in ('pre_construction','rough_in','trim','final','closed','canceled')),
  pm_id uuid references public.profiles(id) on delete set null,
  start_date date,
  notes text not null default '',
  created_at timestamptz not null default now(),
  unique (company_id, number)
);
create index jobs_company on public.jobs (company_id, status);
-- The scheduler works from job_directory (below), which carries no money.
select public._mk_policies('public.jobs', '{owner,estimator,pm,accounting}', '{owner,pm}');
alter table public.estimates add constraint estimates_job_fk foreign key (job_id) references public.jobs(id) on delete set null;

create function public._job_number() returns trigger language plpgsql security definer set search_path = public as $$
begin
  if new.number is null or new.number = 0 then new.number := _next_no(new.company_id, 'job'); end if;
  return new;
end $$;
create trigger job_number before insert on public.jobs for each row execute function public._job_number();
alter table public.jobs alter column number set default 0;

-- Square feet under roof drives crew pay. Once a work order has been issued it changes only through
-- job_revise_sqft (0004), which revises the open work orders with it.
create function public._job_sqft_lock() returns trigger language plpgsql security definer set search_path = public as $$
begin
  if old.sqft_locked_at is not null and coalesce(current_setting('app.sqft_revise', true), '') <> '1'
     and (new.sqft_living, new.sqft_garage, new.sqft_porch, new.sqft_patio, new.sqft_other) is distinct from (old.sqft_living, old.sqft_garage, old.sqft_porch, old.sqft_patio, old.sqft_other) then
    raise exception 'Square footage is locked because a work order was issued. Use "Revise square footage" on the job.';
  end if;
  if new.sqft_locked_at is distinct from old.sqft_locked_at and coalesce(current_setting('app.sqft_revise', true), '') <> '1' and old.sqft_locked_at is not null then
    new.sqft_locked_at := old.sqft_locked_at;
  end if;
  return new;
end $$;
create trigger job_sqft_lock before update on public.jobs for each row execute function public._job_sqft_lock();

-- Names and addresses only: what the scheduler, field employees and pickers need, with no contract amounts.
create view public.job_directory as
  select j.id, j.company_id, j.number, j.name, j.address, j.city, j.subdivision, j.lot, j.plan_name, j.sqft_under_roof, j.status, j.pm_id, j.customer_id,
         c.name as customer_name
  from public.jobs j left join public.customers c on c.id = j.customer_id
  where j.company_id = public.my_company() and public.my_role() in ('owner','estimator','pm','scheduler','accounting','employee');
grant select on public.job_directory to authenticated;
revoke all on public.job_directory from anon;

-- Readiness: a crew phase can be sent to a crew only once the house is ready for it.
create table public.job_phases (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null default public.my_company() references public.companies(id) on delete cascade,
  job_id uuid not null references public.jobs(id) on delete cascade,
  phase text not null check (phase in ('rough','trim')),
  ready boolean not null default false,
  ready_at timestamptz, ready_by uuid, ready_note text not null default '',
  expected_ready date,
  unique (job_id, phase)
);
select public._mk_policies('public.job_phases', '{owner,estimator,pm,scheduler,accounting}', '{owner,pm,scheduler}');
create function public._job_phase_stamp() returns trigger language plpgsql as $$
begin
  if new.ready and not coalesce(old.ready, false) then new.ready_at := now(); new.ready_by := auth.uid(); end if;
  if not new.ready then new.ready_at := null; new.ready_by := null; end if;
  return new;
end $$;
create trigger job_phase_stamp before insert or update on public.job_phases for each row execute function public._job_phase_stamp();
create function public._job_phases_seed() returns trigger language plpgsql security definer set search_path = public as $$
begin
  insert into job_phases (company_id, job_id, phase) values (new.company_id, new.id, 'rough'), (new.company_id, new.id, 'trim') on conflict do nothing;
  return null;
end $$;
create trigger job_phases_seed after insert on public.jobs for each row execute function public._job_phases_seed();

create table public.job_budget_lines (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null default public.my_company() references public.companies(id) on delete cascade,
  job_id uuid not null references public.jobs(id) on delete cascade,
  phase text not null default 'rough' check (phase in ('rough','trim','service','other')),
  cost_code_id uuid references public.cost_codes(id) on delete set null,
  description text not null default '',
  labor_hours numeric(10,2) not null default 0,
  labor_amount numeric(12,2) not null default 0,         -- in-house labor
  sub_amount numeric(12,2) not null default 0,           -- subcontract crews
  material_amount numeric(12,2) not null default 0,
  other_amount numeric(12,2) not null default 0
);
create index job_budget_job on public.job_budget_lines (job_id);
select public._mk_policies('public.job_budget_lines', '{owner,pm,accounting}', '{owner,pm,accounting}');

-- Costs entered by hand or imported (materials, permits, anything not from a crew invoice or the time clock).
create table public.job_costs (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null default public.my_company() references public.companies(id) on delete cascade,
  job_id uuid not null references public.jobs(id) on delete cascade,
  phase text not null default 'rough' check (phase in ('rough','trim','service','other')),
  cost_code_id uuid references public.cost_codes(id) on delete set null,
  kind text not null default 'material' check (kind in ('material','other')),
  vendor text not null default '', description text not null default '',
  amount numeric(12,2) not null check (amount <> 0),
  cost_date date not null default current_date,
  created_by uuid default auth.uid(), created_at timestamptz not null default now()
);
create index job_costs_job on public.job_costs (job_id);
select public._mk_policies('public.job_costs', '{owner,pm,accounting}', '{owner,pm,accounting}');

create table public.permits (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null default public.my_company() references public.companies(id) on delete cascade,
  job_id uuid not null references public.jobs(id) on delete cascade,
  kind text not null default 'Electrical', number text not null default '', authority text not null default '',
  status text not null default 'not_applied' check (status in ('not_applied','applied','issued','closed')),
  applied_on date, issued_on date, fee numeric(10,2) not null default 0, notes text not null default ''
);
select public._mk_policies('public.permits', '{owner,estimator,pm,scheduler,accounting}', '{owner,pm,scheduler}');

create table public.inspections (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null default public.my_company() references public.companies(id) on delete cascade,
  job_id uuid not null references public.jobs(id) on delete cascade,
  kind text not null default 'rough' check (kind in ('underground','rough','service','trim','final','other')),
  work_order_id uuid,                                     -- foreign key added with work orders
  scheduled_for date,
  result text not null default 'pending' check (result in ('pending','passed','failed')),
  result_on date, inspector text not null default '', notes text not null default '',
  created_at timestamptz not null default now()
);
create index inspections_job on public.inspections (job_id);
select public._mk_policies('public.inspections', '{owner,estimator,pm,scheduler,accounting}', '{owner,pm,scheduler}');

create table public.change_orders (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null default public.my_company() references public.companies(id) on delete cascade,
  job_id uuid not null references public.jobs(id) on delete cascade,
  number int not null default 0,
  title text not null check (length(trim(title)) > 0),
  description text not null default '',
  amount numeric(12,2) not null default 0,
  status text not null default 'draft' check (status in ('draft','sent','approved','declined','void')),
  approved_at timestamptz, approved_by_name text,
  created_by uuid default auth.uid(), created_at timestamptz not null default now()
);
create index change_orders_job on public.change_orders (job_id);
select public._mk_policies('public.change_orders', '{owner,estimator,pm,accounting}', '{owner,pm,estimator}');

create function public._co_guard() returns trigger language plpgsql security definer set search_path = public as $$
begin
  if tg_op = 'INSERT' then
    new.number := coalesce((select max(number) from change_orders where job_id = new.job_id), 0) + 1;
    new.status := 'draft'; new.approved_at := null; new.approved_by_name := null;
    return new;
  end if;
  if coalesce(current_setting('app.co_decide', true), '') = '1' then return new; end if;
  if old.status in ('approved','declined') and tg_op = 'UPDATE' and (new.status <> 'void' or new.amount <> old.amount) then
    raise exception 'This change order was %; it can only be voided.', old.status;
  end if;
  if tg_op = 'UPDATE' and new.status in ('approved','declined','sent') and new.status <> old.status then
    raise exception 'Use Send for signature or Approve to move a change order forward.';
  end if;
  if tg_op = 'DELETE' and old.status <> 'draft' then raise exception 'Only a draft change order can be deleted.'; end if;
  -- Voiding an approved change order takes its amount back out of the contract.
  if tg_op = 'UPDATE' and old.status = 'approved' and new.status = 'void' then
    update jobs set contract_amount = contract_amount - old.amount where id = old.job_id;
  end if;
  return coalesce(new, old);
end $$;
create trigger co_guard before insert or update or delete on public.change_orders for each row execute function public._co_guard();

-- Send a change order to the customer for signature, or approve it in the office (signed on paper, by email...).
create function public.change_order_send(p_id uuid) returns text language plpgsql security definer set search_path = public as $$
declare co change_orders; j jobs; c companies; v_token text;
begin
  perform _need('owner','pm','estimator');
  select * into co from change_orders where id = p_id and company_id = my_company();
  if not found then raise exception 'Change order not found.'; end if;
  if co.status not in ('draft','sent') then raise exception 'This change order is %.', co.status; end if;
  select * into j from jobs where id = co.job_id; select * into c from companies where id = co.company_id;
  update sign_links set revoked_at = now() where kind = 'change_order' and ref_id = co.id and signed_at is null and revoked_at is null;
  insert into sign_links (company_id, kind, ref_id, snapshot) values (co.company_id, 'change_order', co.id, jsonb_build_object(
    'title', 'Change order ' || co.number || ': ' || co.title, 'description', co.description, 'amount', co.amount,
    'job', j.name, 'address', j.address, 'contract_amount', j.contract_amount,
    'company', jsonb_build_object('name', c.name, 'phone', c.phone, 'email', c.email, 'address', c.address, 'license_no', c.license_no)))
  returning token into v_token;
  perform set_config('app.co_decide', '1', true);
  update change_orders set status = 'sent' where id = co.id;
  perform set_config('app.co_decide', '', true);
  return v_token;
end $$;

create function public._co_decide(p_id uuid, p_decision text, p_name text) returns void language plpgsql security definer set search_path = public as $$
declare co change_orders;
begin
  perform set_config('app.co_decide', '1', true);
  update change_orders set status = case when p_decision = 'accepted' then 'approved' else 'declined' end,
    approved_at = case when p_decision = 'accepted' then now() end, approved_by_name = p_name
  where id = p_id and status in ('draft','sent') returning * into co;
  perform set_config('app.co_decide', '', true);
  if co.id is null then raise exception 'This change order can no longer be decided.'; end if;
  if p_decision = 'accepted' then update jobs set contract_amount = contract_amount + co.amount where id = co.job_id; end if;
  insert into activity (company_id, entity, entity_id, action, detail, actor_id, actor_name)
  values (co.company_id, 'job', co.job_id, 'change_order_' || co.status, jsonb_build_object('number', co.number, 'amount', co.amount, 'by', p_name), auth.uid(), p_name);
end $$;

create function public.change_order_approve(p_id uuid, p_approved_by text) returns void language plpgsql security definer set search_path = public as $$
begin
  perform _need('owner','pm');
  if not exists (select 1 from change_orders where id = p_id and company_id = my_company()) then raise exception 'Change order not found.'; end if;
  if length(trim(coalesce(p_approved_by, ''))) < 2 then raise exception 'Enter who approved it for the customer.'; end if;
  update sign_links set revoked_at = now() where kind = 'change_order' and ref_id = p_id and signed_at is null;
  perform _co_decide(p_id, 'accepted', trim(p_approved_by));
end $$;

create or replace function public._sign_effect(p_kind text, p_ref uuid, p_company uuid, p_decision text, p_name text) returns void
language plpgsql security definer set search_path = public as $$
declare e estimates; co change_orders;
begin
  if p_kind = 'proposal' then
    update estimates set status = p_decision, accepted_at = case when p_decision = 'accepted' then now() end where id = p_ref returning * into e;
    if p_decision = 'accepted' and e.lead_id is not null then
      update leads set stage_id = coalesce((select id from lead_stages where company_id = p_company and is_won order by position limit 1), stage_id), closed_at = now() where id = e.lead_id;
    end if;
    insert into activity (company_id, entity, entity_id, action, detail, actor_name) values (p_company, 'estimate', p_ref, 'proposal_' || p_decision, jsonb_build_object('signer', p_name), p_name);
    perform _notify_roles(p_company, '{owner,estimator}', 'Proposal ' || p_decision || ': ' || e.name, p_name || ' ' || p_decision || ' the proposal.', '/estimates/' || p_ref);
  elsif p_kind = 'change_order' then
    perform _co_decide(p_ref, p_decision, p_name);
    select * into co from change_orders where id = p_ref;
    perform _notify_roles(p_company, '{owner,pm}', 'Change order ' || co.number || ' ' || co.status, p_name || ' responded to "' || co.title || '".', '/jobs/' || co.job_id);
  end if;
end $$;

create table public.job_files (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null default public.my_company() references public.companies(id) on delete cascade,
  job_id uuid not null references public.jobs(id) on delete cascade,
  kind text not null default 'doc' check (kind in ('plan','photo','doc')),
  name text not null, path text not null, size bigint not null default 0,
  uploaded_by uuid default auth.uid(), created_at timestamptz not null default now()
);
create index job_files_job on public.job_files (job_id);
select public._mk_policies('public.job_files', '{owner,estimator,pm,scheduler,accounting,employee}', '{owner,estimator,pm,scheduler,accounting,employee}');

-- The signed estimate becomes the job: square footage, contract amount, and a budget line per phase and cost code.
-- Subcontract crew labor is budgeted separately on the job (the crew rate x square feet), so the estimate's labor
-- lands as in-house labor until the budget is adjusted.
create function public.job_create_from_estimate(p_estimate uuid, p_billing text default 'invoice') returns uuid
language plpgsql security definer set search_path = public as $$
declare e estimates; v_job uuid;
begin
  perform _need('owner','pm','estimator');
  select * into e from estimates where id = p_estimate and company_id = my_company() for update;
  if not found then raise exception 'Estimate not found.'; end if;
  if e.status <> 'accepted' then raise exception 'The proposal has to be accepted before it becomes a job.'; end if;
  if e.job_id is not null then raise exception 'This estimate is already a job.'; end if;
  insert into jobs (company_id, customer_id, lead_id, estimate_id, name, address, city, plan_name, sqft_living, sqft_garage, sqft_porch, sqft_patio, sqft_other, contract_amount, billing_method)
  values (e.company_id, e.customer_id, e.lead_id, e.id, e.name, e.address, e.city, e.plan_name, e.sqft_living, e.sqft_garage, e.sqft_porch, e.sqft_patio, e.sqft_other, e.total,
    case when p_billing = 'pay_app' then 'pay_app' else 'invoice' end)
  returning id into v_job;
  insert into job_budget_lines (company_id, job_id, phase, cost_code_id, description, labor_hours, labor_amount, material_amount)
  select e.company_id, v_job, l.phase, l.cost_code_id, coalesce(max(cc.name), initcap(l.phase)),
         sum(l.qty * l.labor_hours), round(sum(l.qty * l.labor_hours) * e.labor_rate * (1 + e.burden_pct / 100), 2),
         round(sum(round(l.qty * l.material_cost, 2)) * (1 + e.tax_pct / 100), 2)
  from estimate_lines l left join cost_codes cc on cc.id = l.cost_code_id
  where l.estimate_id = e.id and l.included group by l.phase, l.cost_code_id;
  if e.permit_fee > 0 then
    insert into job_budget_lines (company_id, job_id, phase, description, other_amount) values (e.company_id, v_job, 'other', 'Permits', e.permit_fee);
  end if;
  update estimates set job_id = v_job where id = e.id;
  perform _log(e.company_id, 'job', v_job, 'created', jsonb_build_object('from_estimate', e.id, 'contract', e.total));
  return v_job;
end $$;
