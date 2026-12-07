-- Pre-work and post-work inspections. An admin schedules one and assigns it to a person. The post-work inspection
-- is a walk of a finished work order: the person assigned takes photos as evidence and signs off, which releases
-- the work order to be paid. When the company requires it, a work order can't be approved for payment before that.
-- An inspection pays a fee (company setting, changeable per inspection) to a crew or a person paid per job.
alter table public.companies add column inspection_fee numeric(8,2) not null default 150 check (inspection_fee >= 0),
  add column require_post_inspection boolean not null default false;

create table public.work_inspections (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies(id) on delete cascade,
  job_id uuid not null references public.jobs(id) on delete cascade,
  work_order_id uuid references public.work_orders(id) on delete cascade,
  kind text not null check (kind in ('pre','post')),
  assigned_to uuid not null references public.profiles(id) on delete cascade,
  scheduled_for timestamptz not null,
  fee numeric(8,2) not null default 0 check (fee >= 0), fee_paid_at timestamptz,
  status text not null default 'scheduled' check (status in ('scheduled','done')),
  note text not null default '', photos jsonb not null default '[]', signed_name text, signed_at timestamptz,
  created_by uuid default auth.uid(), created_at timestamptz not null default now(),
  check (kind = 'pre' or work_order_id is not null)
);
create index work_inspections_job on public.work_inspections (job_id);
create index work_inspections_wo on public.work_inspections (work_order_id);
create index work_inspections_who on public.work_inspections (assigned_to);
create index work_inspections_company on public.work_inspections (company_id);
alter table public.work_inspections enable row level security;   -- no policies: read and written through the functions below

create function public.work_inspection_schedule(p_job uuid, p_work_order uuid, p_kind text, p_assigned uuid, p_at timestamptz, p_fee numeric default null) returns uuid
language plpgsql security definer set search_path = public as $$
declare j jobs; c companies; a profiles; v_id uuid; v_fee numeric;
begin
  perform _need('owner','pm','scheduler');
  select * into j from jobs where id = p_job and company_id = my_company();
  if not found then raise exception 'Job not found.'; end if;
  if p_kind not in ('pre','post') then raise exception 'Choose a pre-work or post-work inspection.'; end if;
  if p_kind = 'post' and not exists (select 1 from work_orders where id = p_work_order and job_id = p_job) then raise exception 'Choose the work order being inspected.'; end if;
  if p_kind = 'post' and exists (select 1 from work_inspections where work_order_id = p_work_order and kind = 'post' and status = 'scheduled') then raise exception 'A post-work inspection is already scheduled for this work order.'; end if;
  select * into a from profiles where id = p_assigned and company_id = j.company_id and active;
  if not found then raise exception 'Choose who does the inspection.'; end if;
  if p_at is null then raise exception 'Pick the date and time.'; end if;
  select * into c from companies where id = j.company_id;
  v_fee := coalesce(p_fee, case when a.role = 'crew_lead' then c.inspection_fee else 0 end);
  insert into work_inspections (company_id, job_id, work_order_id, kind, assigned_to, scheduled_for, fee)
  values (j.company_id, p_job, case when p_kind = 'post' then p_work_order else (select id from work_orders where id = p_work_order and job_id = p_job) end, p_kind, p_assigned, p_at, v_fee)
  returning id into v_id;
  insert into notifications (company_id, user_id, title, body, link)
  select j.company_id, p_assigned, case p_kind when 'pre' then 'Pre-work inspection: ' else 'Post-work inspection: ' end || j.name,
    to_char(p_at at time zone 'America/Chicago', 'Dy Mon FMDD, FMHH12:MI AM') || case when j.address <> '' then ' at ' || j.address else '' end, '' where p_assigned is distinct from auth.uid();
  perform _log(j.company_id, 'job', p_job, 'inspection_scheduled', jsonb_build_object('kind', p_kind, 'who', coalesce(nullif(a.full_name, ''), a.email)));
  return v_id;
end $$;

create function public.work_inspection_cancel(p_id uuid) returns void language plpgsql security definer set search_path = public as $$
begin
  perform _need('owner','pm','scheduler');
  delete from work_inspections where id = p_id and company_id = my_company() and status = 'scheduled';
  if not found then raise exception 'Only an inspection that hasn''t been done can be cancelled.'; end if;
end $$;

-- The person assigned signs off, with at least one photo as evidence of the walk.
create function public.work_inspection_done(p_id uuid, p_note text, p_photos jsonb) returns void language plpgsql security definer set search_path = public as $$
declare i work_inspections; j jobs;
begin
  select * into i from work_inspections where id = p_id and company_id = my_company();
  if not found or (i.assigned_to is distinct from auth.uid() and not has_role('owner','pm')) then raise exception 'That inspection isn''t assigned to you.' using errcode = '42501'; end if;
  if i.status = 'done' then raise exception 'This inspection is already signed off.'; end if;
  if jsonb_typeof(p_photos) is distinct from 'array' or jsonb_array_length(p_photos) = 0 or length(p_photos::text) > 900000
     or exists (select 1 from jsonb_array_elements(p_photos) x where coalesce(x->>'thumb', '') not like 'data:image/%') then raise exception 'Take at least one photo of the walk first.'; end if;
  update work_inspections set status = 'done', note = left(trim(coalesce(p_note, '')), 2000), photos = p_photos, signed_name = my_name(), signed_at = now() where id = p_id;
  select * into j from jobs where id = i.job_id;
  perform _log(i.company_id, case when i.work_order_id is not null then 'work_order' else 'job' end, coalesce(i.work_order_id, i.job_id), 'inspection_signed', jsonb_build_object('kind', i.kind, 'by', my_name()));
  perform _notify_roles(i.company_id, '{owner,pm}', case i.kind when 'post' then 'Ready to pay: ' else 'Pre-work inspection done: ' end || j.name,
    my_name() || ' signed off the ' || case i.kind when 'post' then 'post-work' else 'pre-work' end || ' inspection.', case when i.work_order_id is not null then '/work-orders/' || i.work_order_id else '/jobs/' || i.job_id end);
end $$;

create function public.work_inspection_fee_paid(p_id uuid) returns void language plpgsql security definer set search_path = public as $$
begin
  perform _need('owner','accounting');
  update work_inspections set fee_paid_at = now() where id = p_id and company_id = my_company() and status = 'done' and fee > 0 and fee_paid_at is null;
  if not found then raise exception 'There is no unpaid fee on that inspection.'; end if;
end $$;

-- The office sees a job's (or a work order's) inspections; anyone sees the ones assigned to them.
create function public.work_inspection_list(p_job uuid default null, p_work_order uuid default null) returns jsonb language plpgsql stable security definer set search_path = public as $$
declare v_office boolean := has_role('owner','pm','scheduler','accounting');
begin
  if my_company() is null then raise exception 'Not available.' using errcode = '42501'; end if;
  return (select coalesce(jsonb_agg(jsonb_build_object('id', i.id, 'kind', i.kind, 'status', i.status, 'scheduled_for', i.scheduled_for, 'fee', i.fee, 'fee_paid_at', i.fee_paid_at, 'note', i.note, 'photos', i.photos,
      'signed_name', i.signed_name, 'signed_at', i.signed_at, 'mine', i.assigned_to = auth.uid(), 'who', (select coalesce(nullif(p.full_name, ''), p.email) from profiles p where p.id = i.assigned_to),
      'job_id', i.job_id, 'job', j.name, 'address', j.address, 'city', j.city, 'work_order_id', i.work_order_id,
      'work_order', (select 'WO-' || w.number || ' ' || initcap(w.phase) from work_orders w where w.id = i.work_order_id)) order by i.scheduled_for), '[]')
    from work_inspections i join jobs j on j.id = i.job_id
    where i.company_id = my_company() and (p_job is null or i.job_id = p_job) and (p_work_order is null or i.work_order_id = p_work_order)
      and (i.assigned_to = auth.uid() or (v_office and (p_job is not null or p_work_order is not null))));
end $$;

-- When the company requires it, a completed work order is approved for payment only after its post-work inspection.
create function public._wo_needs_inspection() returns trigger language plpgsql security definer set search_path = public as $$
begin
  if (select require_post_inspection from companies where id = new.company_id)
     and not exists (select 1 from work_inspections where work_order_id = new.id and kind = 'post' and status = 'done') then
    raise exception 'The post-work inspection has to be signed off before this work order is approved for payment.';
  end if;
  return new;
end $$;
create trigger wo_needs_inspection before update of status on public.work_orders for each row when (new.status = 'invoiced' and old.status = 'complete') execute function public._wo_needs_inspection();

revoke execute on function public._wo_needs_inspection() from public, anon, authenticated;
revoke execute on function public.work_inspection_schedule(uuid, uuid, text, uuid, timestamptz, numeric), public.work_inspection_cancel(uuid), public.work_inspection_done(uuid, text, jsonb),
  public.work_inspection_fee_paid(uuid), public.work_inspection_list(uuid, uuid) from public, anon;
grant execute on function public.work_inspection_schedule(uuid, uuid, text, uuid, timestamptz, numeric), public.work_inspection_cancel(uuid), public.work_inspection_done(uuid, text, jsonb),
  public.work_inspection_fee_paid(uuid), public.work_inspection_list(uuid, uuid) to authenticated, service_role;
revoke all on public.work_inspections from anon, authenticated;
