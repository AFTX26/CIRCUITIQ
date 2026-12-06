-- In-house hourly employees: their schedule, the time clock with cost codes, daily reports and material requests.
-- Subcontractor crews are never on the time clock; none of these tables is readable by a crew lead.

create table public.schedule_items (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null default public.my_company() references public.companies(id) on delete cascade,
  employee_id uuid not null references public.profiles(id) on delete cascade,
  job_id uuid not null references public.jobs(id) on delete cascade,
  work_date date not null,
  task text not null default '',
  cost_code_id uuid references public.cost_codes(id) on delete set null,
  hours_planned numeric(5,2) not null default 8 check (hours_planned between 0 and 24),
  done boolean not null default false,
  created_by uuid default auth.uid(), created_at timestamptz not null default now()
);
create index schedule_items_emp on public.schedule_items (employee_id, work_date);
select public._mk_policies('public.schedule_items', '{owner,pm,scheduler,accounting}', '{owner,pm,scheduler}');
create policy own_read on public.schedule_items for select to authenticated using (employee_id = auth.uid());
-- An employee can tick their own task done, nothing else.
create function public.schedule_item_done(p_id uuid, p_done boolean) returns void language plpgsql security definer set search_path = public as $$
begin
  update schedule_items set done = coalesce(p_done, false) where id = p_id and employee_id = auth.uid();
  if not found then raise exception 'That task isn''t on your schedule.'; end if;
end $$;

create table public.time_entries (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null default public.my_company() references public.companies(id) on delete cascade,
  employee_id uuid not null default auth.uid() references public.profiles(id) on delete cascade,
  job_id uuid not null references public.jobs(id) on delete restrict,
  phase text not null default 'rough' check (phase in ('rough','trim','service','other')),
  cost_code_id uuid references public.cost_codes(id) on delete set null,
  clock_in timestamptz not null default now(),
  clock_out timestamptz,
  lat_in double precision, lng_in double precision, lat_out double precision, lng_out double precision,
  hours numeric(6,2) generated always as (round((extract(epoch from (clock_out - clock_in)) / 3600.0)::numeric, 2)) stored,
  hourly_cost numeric(8,2) not null default 0,           -- the employee's loaded cost when the entry was made
  note text not null default '',
  approved_by uuid, approved_at timestamptz,
  created_at timestamptz not null default now(),
  check (clock_out is null or clock_out > clock_in),
  check (clock_out is null or clock_out - clock_in <= interval '24 hours')
);
create index time_entries_job on public.time_entries (job_id);
create index time_entries_emp on public.time_entries (employee_id, clock_in desc);
create unique index time_entries_one_open on public.time_entries (employee_id) where clock_out is null;
alter table public.time_entries enable row level security;
create policy office_read on public.time_entries for select to authenticated
  using (company_id = (select my_company()) and (select my_role()) in ('owner','pm','accounting'));
create policy own_read on public.time_entries for select to authenticated using (employee_id = auth.uid());

create function public._time_entry_stamp() returns trigger language plpgsql security definer set search_path = public as $$
begin
  if tg_op = 'INSERT' then
    select hourly_cost into new.hourly_cost from profiles where id = new.employee_id;
    new.approved_by := null; new.approved_at := null;
  end if;
  return new;
end $$;
create trigger time_entry_stamp before insert on public.time_entries for each row execute function public._time_entry_stamp();

create function public.clock_in(p_job uuid, p_phase text, p_cost_code uuid default null, p_lat double precision default null, p_lng double precision default null) returns uuid
language plpgsql security definer set search_path = public as $$
declare v uuid;
begin
  perform _need('employee','owner','pm');
  if exists (select 1 from time_entries where employee_id = auth.uid() and clock_out is null) then raise exception 'You''re already clocked in. Clock out first.'; end if;
  if not exists (select 1 from jobs where id = p_job and company_id = my_company() and status not in ('closed','canceled')) then raise exception 'Pick an open job.'; end if;
  insert into time_entries (company_id, employee_id, job_id, phase, cost_code_id, lat_in, lng_in)
  values (my_company(), auth.uid(), p_job, coalesce(nullif(p_phase, ''), 'rough'), p_cost_code, p_lat, p_lng) returning id into v;
  return v;
end $$;
create function public.clock_out(p_note text default '', p_lat double precision default null, p_lng double precision default null) returns uuid
language plpgsql security definer set search_path = public as $$
declare v uuid;
begin
  update time_entries set clock_out = now(), lat_out = p_lat, lng_out = p_lng, note = left(trim(coalesce(p_note, '')), 500)
  where employee_id = auth.uid() and clock_out is null returning id into v;
  if v is null then raise exception 'You''re not clocked in.'; end if;
  return v;
end $$;
-- Office corrects or adds an entry (forgot to clock out, wrong job), and approves the week's time.
create function public.time_entry_save(p_id uuid, p_employee uuid, p_job uuid, p_phase text, p_cost_code uuid, p_in timestamptz, p_out timestamptz, p_note text) returns uuid
language plpgsql security definer set search_path = public as $$
declare v uuid := p_id;
begin
  perform _need('owner','pm','accounting');
  if not exists (select 1 from profiles where id = p_employee and company_id = my_company()) then raise exception 'Employee not found.'; end if;
  if not exists (select 1 from jobs where id = p_job and company_id = my_company()) then raise exception 'Job not found.'; end if;
  if p_out is not null and p_out <= p_in then raise exception 'Clock-out has to be after clock-in.'; end if;
  if p_id is null then
    insert into time_entries (company_id, employee_id, job_id, phase, cost_code_id, clock_in, clock_out, note)
    values (my_company(), p_employee, p_job, coalesce(nullif(p_phase, ''), 'rough'), p_cost_code, p_in, p_out, coalesce(p_note, '')) returning id into v;
  else
    update time_entries set job_id = p_job, phase = coalesce(nullif(p_phase, ''), 'rough'), cost_code_id = p_cost_code, clock_in = p_in, clock_out = p_out, note = coalesce(p_note, ''),
      approved_by = null, approved_at = null where id = p_id and company_id = my_company();
    if not found then raise exception 'Time entry not found.'; end if;
  end if;
  return v;
end $$;
create function public.time_entries_approve(p_ids uuid[]) returns int language plpgsql security definer set search_path = public as $$
declare n int;
begin
  perform _need('owner','pm','accounting');
  update time_entries set approved_by = auth.uid(), approved_at = now() where id = any(p_ids) and company_id = my_company() and clock_out is not null and approved_at is null;
  get diagnostics n = row_count; return n;
end $$;
create function public.time_entry_delete(p_id uuid) returns void language plpgsql security definer set search_path = public as $$
begin
  perform _need('owner','pm','accounting');
  delete from time_entries where id = p_id and company_id = my_company();
end $$;

create table public.daily_reports (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null default public.my_company() references public.companies(id) on delete cascade,
  job_id uuid not null references public.jobs(id) on delete cascade,
  employee_id uuid not null default auth.uid() references public.profiles(id) on delete cascade,
  report_date date not null default current_date,
  work_done text not null check (length(trim(work_done)) > 0),
  issues text not null default '',
  created_at timestamptz not null default now()
);
create index daily_reports_job on public.daily_reports (job_id, report_date desc);
select public._mk_policies('public.daily_reports', '{owner,pm,scheduler,accounting}', '{owner,pm}');
create policy own_read on public.daily_reports for select to authenticated using (employee_id = auth.uid());
create policy own_insert on public.daily_reports for insert to authenticated
  with check (employee_id = auth.uid() and company_id = (select my_company()) and (select my_role()) = 'employee');

create table public.material_requests (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null default public.my_company() references public.companies(id) on delete cascade,
  job_id uuid not null references public.jobs(id) on delete cascade,
  requested_by uuid not null default auth.uid() references public.profiles(id) on delete cascade,
  items text not null check (length(trim(items)) > 0),
  needed_by date,
  status text not null default 'requested' check (status in ('requested','ordered','delivered','canceled')),
  office_note text not null default '',
  created_at timestamptz not null default now()
);
create index material_requests_job on public.material_requests (job_id);
select public._mk_policies('public.material_requests', '{owner,pm,scheduler,accounting}', '{owner,pm,scheduler}');
create policy own_read on public.material_requests for select to authenticated using (requested_by = auth.uid());
create policy own_insert on public.material_requests for insert to authenticated
  with check (requested_by = auth.uid() and company_id = (select my_company()) and (select my_role()) = 'employee' and status = 'requested');
create function public._material_request_tell() returns trigger language plpgsql security definer set search_path = public as $$
begin
  perform _notify_roles(new.company_id, '{pm,scheduler,owner}', 'Material request', left(new.items, 140), '/jobs/' || new.job_id);
  return null;
end $$;
create trigger material_request_tell after insert on public.material_requests for each row execute function public._material_request_tell();
