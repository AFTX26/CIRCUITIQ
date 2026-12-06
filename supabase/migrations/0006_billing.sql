-- Billing the customer: plain invoices, or AIA-style pay applications (G702/G703) against a schedule of values.
-- A pay app's figures are worked out by the database and frozen when it is submitted, so a later change never
-- alters an application already sent.

create table public.invoices (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null default public.my_company() references public.companies(id) on delete cascade,
  job_id uuid not null references public.jobs(id) on delete restrict,
  number int not null default 0,
  kind text not null default 'invoice' check (kind in ('invoice','pay_app')),
  pay_app_id uuid,
  title text not null default '',
  issue_date date not null default current_date, due_date date,
  status text not null default 'draft' check (status in ('draft','sent','paid','void')),
  total numeric(14,2) not null default 0,
  paid_amount numeric(14,2) not null default 0, paid_on date, paid_reference text not null default '',
  notes text not null default '',
  created_by uuid default auth.uid(), created_at timestamptz not null default now(),
  unique (company_id, number)
);
create index invoices_job on public.invoices (job_id);
select public._mk_policies('public.invoices', '{owner,pm,accounting}', '{owner,pm,accounting}');

create table public.invoice_lines (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null default public.my_company() references public.companies(id) on delete cascade,
  invoice_id uuid not null references public.invoices(id) on delete cascade,
  position int not null default 0,
  description text not null default '',
  amount numeric(14,2) not null default 0
);
create index invoice_lines_invoice on public.invoice_lines (invoice_id);
select public._mk_policies('public.invoice_lines', '{owner,pm,accounting}', '{owner,pm,accounting}');

create function public._invoice_guard() returns trigger language plpgsql security definer set search_path = public as $$
begin
  if tg_op = 'INSERT' then
    if new.number = 0 then new.number := _next_no(new.company_id, 'invoice'); end if;
    return new;
  end if;
  if tg_op = 'DELETE' then
    if old.status <> 'draft' then raise exception 'Only a draft invoice can be deleted. Void it instead.'; end if;
    return old;
  end if;
  if old.kind = 'pay_app' and coalesce(current_setting('app.pay_app', true), '') <> '1' and new.total <> old.total then
    raise exception 'A pay application''s amount comes from the application itself.'; end if;
  if new.status = 'paid' and new.paid_on is null then new.paid_on := current_date; end if;
  if new.status = 'paid' and new.paid_amount = 0 then new.paid_amount := new.total; end if;
  return new;
end $$;
create trigger invoice_guard before insert or update or delete on public.invoices for each row execute function public._invoice_guard();

create function public._invoice_total() returns trigger language plpgsql security definer set search_path = public as $$
declare v uuid := coalesce(new.invoice_id, old.invoice_id); s text; k text;
begin
  select status, kind into s, k from invoices where id = v;
  if s is null then return null; end if;                 -- the invoice itself is being deleted
  if s <> 'draft' then raise exception 'This invoice was sent. Void it and make a new one to change it.'; end if;
  if k = 'invoice' then update invoices set total = coalesce((select sum(amount) from invoice_lines where invoice_id = v), 0) where id = v; end if;
  return null;
end $$;
create trigger invoice_total after insert or update or delete on public.invoice_lines for each row execute function public._invoice_total();

-- ---------- schedule of values and pay applications ----------
create table public.sov_lines (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null default public.my_company() references public.companies(id) on delete cascade,
  job_id uuid not null references public.jobs(id) on delete cascade,
  position int not null default 0,
  description text not null check (length(trim(description)) > 0),
  scheduled_value numeric(14,2) not null default 0,
  change_order_id uuid references public.change_orders(id) on delete set null
);
create index sov_lines_job on public.sov_lines (job_id, position);
select public._mk_policies('public.sov_lines', '{owner,pm,accounting}', '{owner,pm,accounting}');

create table public.pay_apps (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null default public.my_company() references public.companies(id) on delete cascade,
  job_id uuid not null references public.jobs(id) on delete restrict,
  number int not null default 0,
  period_to date not null default current_date,
  status text not null default 'draft' check (status in ('draft','submitted','paid','void')),
  retainage_pct numeric(5,2) not null default 0 check (retainage_pct between 0 and 20),
  show_retainage boolean not null default false,        -- whether the retainage lines print; chosen per job
  totals jsonb not null default '{}',                    -- frozen at submit
  submitted_at timestamptz,
  created_by uuid default auth.uid(), created_at timestamptz not null default now(),
  unique (job_id, number)
);
select public._mk_policies('public.pay_apps', '{owner,pm,accounting}', '{owner,pm,accounting}');
alter table public.invoices add constraint invoices_pay_app_fk foreign key (pay_app_id) references public.pay_apps(id) on delete set null;

create table public.pay_app_lines (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null default public.my_company() references public.companies(id) on delete cascade,
  pay_app_id uuid not null references public.pay_apps(id) on delete cascade,
  sov_line_id uuid not null references public.sov_lines(id) on delete restrict,
  this_period numeric(14,2) not null default 0,          -- work completed this period (column E)
  stored numeric(14,2) not null default 0 check (stored >= 0),  -- materials presently stored (column F)
  unique (pay_app_id, sov_line_id)
);
select public._mk_policies('public.pay_app_lines', '{owner,pm,accounting}', '{owner,pm,accounting}');

create function public._pay_app_guard() returns trigger language plpgsql security definer set search_path = public as $$
declare s text;
begin
  if tg_table_name = 'pay_apps' then
    if tg_op = 'INSERT' then
      if exists (select 1 from pay_apps where job_id = new.job_id and status = 'draft') then raise exception 'Finish or delete the draft application on this job first.'; end if;
      new.number := coalesce((select max(number) from pay_apps where job_id = new.job_id and status <> 'void'), 0) + 1;
      new.status := 'draft'; new.totals := '{}'; new.submitted_at := null;
      select retainage_pct, retainage_pct > 0 into new.retainage_pct, new.show_retainage from jobs where id = new.job_id;
      return new;
    end if;
    if coalesce(current_setting('app.pay_app', true), '') = '1' then return coalesce(new, old); end if;
    if old.status <> 'draft' then raise exception 'This application was submitted and can''t be changed.'; end if;
    if tg_op = 'UPDATE' and new.status <> 'draft' then raise exception 'Use Submit to send the application.'; end if;
    return coalesce(new, old);
  end if;
  select status into s from pay_apps where id = coalesce(new.pay_app_id, old.pay_app_id);
  if s is not null and s <> 'draft' then raise exception 'This application was submitted and can''t be changed.'; end if;
  return coalesce(new, old);
end $$;
create trigger pay_app_guard before insert or update or delete on public.pay_apps for each row execute function public._pay_app_guard();
create trigger pay_app_lines_guard before insert or update or delete on public.pay_app_lines for each row execute function public._pay_app_guard();
-- The schedule of values is fixed once it has been billed against; change orders add lines.
create function public._sov_guard() returns trigger language plpgsql security definer set search_path = public as $$
begin
  if tg_op in ('UPDATE','DELETE') and exists (select 1 from pay_app_lines l join pay_apps a on a.id = l.pay_app_id where l.sov_line_id = old.id and a.status in ('submitted','paid'))
     and (tg_op = 'DELETE' or new.scheduled_value <> old.scheduled_value) then
    raise exception 'This line has been billed on a submitted application. Add a change order line instead.';
  end if;
  return coalesce(new, old);
end $$;
create trigger sov_guard before update or delete on public.sov_lines for each row execute function public._sov_guard();

-- The G702 figures and G703 lines for one application.
--   D previous work, E work this period, F materials presently stored, G = D + E + F, H = scheduled value - G.
create function public.pay_app_totals(p_id uuid) returns jsonb language plpgsql stable security definer set search_path = public as $$
declare a pay_apps; v_lines jsonb; v_orig numeric; v_co numeric; v_g numeric; v_e numeric; v_f numeric; v_d numeric; v_ret numeric; v_prev numeric; v_earned numeric;
begin
  select * into a from pay_apps where id = p_id;
  if not found or (auth.uid() is not null and (a.company_id <> my_company() or not has_role('owner','pm','accounting'))) then raise exception 'Application not found.'; end if;
  if a.status <> 'draft' and a.totals <> '{}' then return a.totals; end if;
  with prev as (
    select l.sov_line_id, sum(l.this_period) as d
    from pay_app_lines l join pay_apps p on p.id = l.pay_app_id
    where p.job_id = a.job_id and p.status in ('submitted','paid') and p.number < a.number group by l.sov_line_id),
  rows as (
    select s.id, s.position, s.description, s.scheduled_value, s.change_order_id is not null as is_co,
           coalesce(pv.d, 0) as d, coalesce(c.this_period, 0) as e, coalesce(c.stored, 0) as f
    from sov_lines s left join prev pv on pv.sov_line_id = s.id
    left join pay_app_lines c on c.sov_line_id = s.id and c.pay_app_id = a.id
    where s.job_id = a.job_id)
  select coalesce(jsonb_agg(jsonb_build_object('sov_line_id', id, 'description', description, 'scheduled_value', scheduled_value, 'is_co', is_co,
           'previous', d, 'this_period', e, 'stored', f, 'total', d + e + f,
           'pct', case when scheduled_value <> 0 then round((d + e + f) / scheduled_value * 100, 1) else 0 end,
           'balance', scheduled_value - (d + e + f)) order by position, description), '[]'),
         coalesce(sum(scheduled_value) filter (where not is_co), 0), coalesce(sum(scheduled_value) filter (where is_co), 0),
         coalesce(sum(d), 0), coalesce(sum(e), 0), coalesce(sum(f), 0)
    into v_lines, v_orig, v_co, v_d, v_e, v_f from rows;
  v_g := v_d + v_e + v_f;
  v_ret := round(v_g * a.retainage_pct / 100, 2);
  v_earned := v_g - v_ret;
  select coalesce(sum((p.totals->>'current_payment_due')::numeric), 0) into v_prev from pay_apps p
    where p.job_id = a.job_id and p.status in ('submitted','paid') and p.number < a.number;
  return jsonb_build_object('lines', v_lines,
    'original_contract_sum', v_orig, 'net_change_orders', v_co, 'contract_sum_to_date', v_orig + v_co,
    'previous_work', v_d, 'this_period', v_e, 'stored', v_f, 'completed_stored', v_g,
    'retainage_pct', a.retainage_pct, 'retainage', v_ret, 'earned_less_retainage', v_earned,
    'previous_payments', v_prev, 'current_payment_due', v_earned - v_prev,
    'balance_to_finish', (v_orig + v_co) - v_earned, 'show_retainage', a.show_retainage or v_ret <> 0);
end $$;

create function public.pay_app_submit(p_id uuid) returns uuid language plpgsql security definer set search_path = public as $$
declare a pay_apps; t jsonb; v_inv uuid; bad text;
begin
  perform _need('owner','pm','accounting');
  select * into a from pay_apps where id = p_id and company_id = my_company() for update;
  if not found then raise exception 'Application not found.'; end if;
  if a.status <> 'draft' then raise exception 'This application was already submitted.'; end if;
  t := pay_app_totals(p_id);
  select x->>'description' into bad from jsonb_array_elements(t->'lines') x
    where (x->>'scheduled_value')::numeric >= 0 and (x->>'total')::numeric > (x->>'scheduled_value')::numeric limit 1;
  if bad is not null then raise exception '"%" is billed past its scheduled value.', bad; end if;
  if (t->>'this_period')::numeric = 0 and (t->>'stored')::numeric = 0 then raise exception 'Enter the work completed this period first.'; end if;
  perform set_config('app.pay_app', '1', true);
  update pay_apps set status = 'submitted', submitted_at = now(), totals = t where id = p_id;
  insert into invoices (company_id, job_id, kind, pay_app_id, title, issue_date, status, total)
  values (a.company_id, a.job_id, 'pay_app', p_id, 'Application for payment no. ' || a.number, current_date, 'sent', (t->>'current_payment_due')::numeric)
  returning id into v_inv;
  perform set_config('app.pay_app', '', true);
  perform _log(a.company_id, 'job', a.job_id, 'pay_app_submitted', jsonb_build_object('number', a.number, 'due', t->'current_payment_due'));
  return v_inv;
end $$;

-- When a pay app's invoice is paid or voided, the application follows.
create function public._pay_app_invoice_sync() returns trigger language plpgsql security definer set search_path = public as $$
begin
  if new.kind = 'pay_app' and new.pay_app_id is not null and new.status is distinct from old.status and new.status in ('paid','void') then
    if new.status = 'void' and exists (select 1 from pay_apps p join pay_apps me on me.id = new.pay_app_id where p.job_id = me.job_id and p.number > me.number and p.status in ('submitted','paid')) then
      raise exception 'A later application was already submitted. Void that one first.'; end if;
    perform set_config('app.pay_app', '1', true);
    update pay_apps set status = new.status where id = new.pay_app_id;
    perform set_config('app.pay_app', '', true);
  end if;
  return null;
end $$;
create trigger pay_app_invoice_sync after update on public.invoices for each row execute function public._pay_app_invoice_sync();

-- Starts a job's schedule of values: one line per phase from the estimate, scaled so the lines add up to the
-- contract to the cent. Approved change orders are added as their own lines.
create function public.sov_generate(p_job uuid) returns int language plpgsql security definer set search_path = public as $$
declare j jobs; e estimates; v_base numeric; v_sum numeric := 0; r record; n int := 0; v_val numeric; v_last uuid;
begin
  perform _need('owner','pm','accounting');
  select * into j from jobs where id = p_job and company_id = my_company();
  if not found then raise exception 'Job not found.'; end if;
  if exists (select 1 from sov_lines where job_id = p_job) then raise exception 'This job already has a schedule of values.'; end if;
  v_base := j.contract_amount - coalesce((select sum(amount) from change_orders where job_id = p_job and status = 'approved'), 0);
  select * into e from estimates where id = j.estimate_id;
  if e.id is not null and (e.totals->>'direct')::numeric > 0 then
    for r in select phase, sum(round(qty * material_cost, 2)) * (1 + e.tax_pct / 100) + sum(qty * labor_hours) * e.labor_rate * (1 + e.burden_pct / 100) as cost
             from estimate_lines where estimate_id = e.id and included group by phase order by array_position(array['rough','trim','service','other'], phase) loop
      v_val := round(v_base * r.cost / nullif((e.totals->>'direct')::numeric - e.permit_fee, 0), 2);
      insert into sov_lines (company_id, job_id, position, description, scheduled_value)
      values (j.company_id, p_job, n, case r.phase when 'rough' then 'Rough-in' when 'trim' then 'Trim and finish' when 'service' then 'Service and panel' else 'Other work' end, coalesce(v_val, 0))
      returning id into v_last;
      v_sum := v_sum + coalesce(v_val, 0); n := n + 1;
    end loop;
  end if;
  if n = 0 then
    insert into sov_lines (company_id, job_id, position, description, scheduled_value) values (j.company_id, p_job, 0, 'Electrical work', v_base);
    n := 1;
  elsif v_sum <> v_base then
    update sov_lines set scheduled_value = scheduled_value + (v_base - v_sum) where id = v_last;   -- rounding lands on the last line
  end if;
  insert into sov_lines (company_id, job_id, position, description, scheduled_value, change_order_id)
  select j.company_id, p_job, 100 + number, 'CO ' || number || ': ' || title, amount, id from change_orders where job_id = p_job and status = 'approved';
  return n;
end $$;

-- An approved change order joins an existing schedule of values; a voided one leaves it if it hasn't been billed.
create function public._co_to_sov() returns trigger language plpgsql security definer set search_path = public as $$
begin
  if new.status = 'approved' and old.status <> 'approved' and exists (select 1 from sov_lines where job_id = new.job_id) then
    insert into sov_lines (company_id, job_id, position, description, scheduled_value, change_order_id)
    values (new.company_id, new.job_id, 100 + new.number, 'CO ' || new.number || ': ' || new.title, new.amount, new.id);
  elsif new.status = 'void' and old.status = 'approved' then
    delete from sov_lines where change_order_id = new.id;
  end if;
  return null;
end $$;
create trigger co_to_sov after update on public.change_orders for each row execute function public._co_to_sov();
