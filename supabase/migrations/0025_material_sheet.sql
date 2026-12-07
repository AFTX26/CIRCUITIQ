-- The material order sheet. One per job, in two parts: rough-in materials and trim-out materials. Lines are counted
-- from the symbols placed on the plan (each item on the list says what it takes at rough-in and at trim, editable
-- under Settings) and from the measured runs, and anything else is added by hand. An admin can work on it; finishing
-- it is the job of whoever does the pre-work walk, which can't be signed off until the sheet for that work is complete.
create table public.material_map (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null default public.my_company() references public.companies(id) on delete cascade,
  item_id uuid not null references public.walk_items(id) on delete cascade,
  phase text not null check (phase in ('rough','trim')),
  material text not null check (length(trim(material)) > 0), unit text not null default 'ea',
  qty numeric(8,2) not null default 1 check (qty > 0), created_at timestamptz not null default now()
);
create index material_map_item on public.material_map (item_id);
create index material_map_company on public.material_map (company_id);
alter table public.material_map enable row level security;
create policy read on public.material_map for select to authenticated using (company_id = (select my_company()) and (select my_role()) in ('owner','estimator','pm','scheduler','accounting'));
create policy ins on public.material_map for insert to authenticated with check (company_id = (select my_company()) and (select my_role()) in ('owner','pm'));
create policy upd on public.material_map for update to authenticated using (company_id = (select my_company()) and (select my_role()) in ('owner','pm')) with check (company_id = (select my_company()));
create policy del on public.material_map for delete to authenticated using (company_id = (select my_company()) and (select my_role()) in ('owner','pm'));

create table public.material_sheets (
  job_id uuid not null references public.jobs(id) on delete cascade,
  phase text not null check (phase in ('rough','trim')),
  company_id uuid not null references public.companies(id) on delete cascade,
  completed_at timestamptz, completed_by uuid, completed_name text,
  primary key (job_id, phase)
);
create index material_sheets_company on public.material_sheets (company_id);
create table public.material_lines (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies(id) on delete cascade,
  job_id uuid not null references public.jobs(id) on delete cascade,
  phase text not null check (phase in ('rough','trim')),
  material text not null check (length(trim(material)) > 0), unit text not null default 'ea',
  qty numeric(10,2) not null check (qty >= 0), note text not null default '',
  source text not null default 'added' check (source in ('plan','added')), counted numeric(10,2),
  created_by uuid default auth.uid(), created_name text not null default '', created_at timestamptz not null default now()
);
create index material_lines_job on public.material_lines (job_id, phase);
create index material_lines_company on public.material_lines (company_id);
alter table public.material_sheets enable row level security;   -- no policies: read and written through the functions below
alter table public.material_lines enable row level security;

-- What a list item takes when nobody has said: a box at rough-in, the device and its plate (or the fixture) at trim.
create function public._material_defaults(p_company uuid) returns void language sql security definer set search_path = public as $$
  insert into material_map (company_id, item_id, phase, material, unit, qty)
  select i.company_id, i.id, x.phase, x.material, 'ea', 1
  from walk_items i cross join lateral (select regexp_replace(i.name, '^Add (an? )?', '') as n, split_part(i.symbol, ':', 1) as shape) s
  cross join lateral (values
    ('rough', case s.shape when 'diamond' then 'Box or housing: ' || s.n when 'tri' then 'Low-voltage ring: ' || s.n else 'Device box: ' || s.n end),
    ('trim', case s.shape when 'diamond' then 'Fixture or trim: ' || s.n when 'tri' then 'Jack and plate: ' || s.n else initcap(left(s.n, 1)) || substr(s.n, 2) end),
    ('trim', case when s.shape in ('circle', 'square') then 'Cover plate: ' || s.n end)) x(phase, material)
  where i.company_id = p_company and i.active and split_part(i.symbol, ':', 2) <> '' and x.material is not null
    and not exists (select 1 from material_map m where m.item_id = i.id)
$$;

-- edit: an admin (owner, project manager, scheduler) or whoever is assigned the job's pre-work walk. view: anyone who can open the job.
create function public._material_access(p_job uuid) returns text language sql stable security definer set search_path = public as $$
  select case when my_role() in ('owner','pm','scheduler') then 'edit'
      when exists (select 1 from work_inspections i where i.job_id = j.id and i.kind = 'pre' and i.assigned_to = auth.uid()) then 'edit'
      when _walk_access(j.id) is not null then 'view' end
  from jobs j where j.id = p_job and j.company_id = my_company()
$$;

create function public.material_sheet_get(p_job uuid) returns jsonb language plpgsql stable security definer set search_path = public as $$
declare v text := _material_access(p_job);
begin
  if v is null then raise exception 'Job not found.' using errcode = '42501'; end if;
  return jsonb_build_object('can_edit', v = 'edit', 'job', (select jsonb_build_object('name', name, 'number', number, 'address', address, 'city', city) from jobs where id = p_job),
    'responsible', (select coalesce(nullif(p.full_name, ''), p.email) from work_inspections i join profiles p on p.id = i.assigned_to where i.job_id = p_job and i.kind = 'pre' order by i.created_at desc limit 1),
    'symbols', (select count(*) from walk_marks where job_id = p_job and kind = 'device'),
    'phases', (select jsonb_object_agg(ph, jsonb_build_object(
        'completed_at', (select completed_at from material_sheets s where s.job_id = p_job and s.phase = ph), 'completed_name', (select completed_name from material_sheets s where s.job_id = p_job and s.phase = ph),
        'lines', (select coalesce(jsonb_agg(jsonb_build_object('id', l.id, 'material', l.material, 'unit', l.unit, 'qty', l.qty, 'note', l.note, 'source', l.source, 'counted', l.counted, 'by', l.created_name) order by l.source desc, l.material), '[]')
                  from material_lines l where l.job_id = p_job and l.phase = ph))) from unnest(array['rough','trim']) ph));
end $$;

create function public._material_open(p_job uuid, p_phase text) returns void language plpgsql security definer set search_path = public as $$
begin
  if _material_access(p_job) is distinct from 'edit' then raise exception 'Only an admin or the person doing the pre-work walk can change the material sheet.' using errcode = '42501'; end if;
  if p_phase not in ('rough','trim') then raise exception 'Choose rough-in or trim-out materials.'; end if;
  if exists (select 1 from material_sheets where job_id = p_job and phase = p_phase and completed_at is not null) then raise exception 'This sheet is marked complete. Reopen it to make changes.'; end if;
end $$;

-- Count the plan again: one line per material from the symbols placed (and, for rough-in, the measured runs). Counts
-- someone has already adjusted keep their adjusted quantity unless the plan's count changed. Complete sheets are left alone.
create function public.material_sheet_pull(p_job uuid) returns int language plpgsql security definer set search_path = public as $$
declare j jobs; n int := 0; r record;
begin
  if _material_access(p_job) is distinct from 'edit' then raise exception 'Only an admin or the person doing the pre-work walk can change the material sheet.' using errcode = '42501'; end if;
  select * into j from jobs where id = p_job;
  perform _material_defaults(j.company_id);
  for r in
    with want as (
      select mm.phase, mm.material, mm.unit, sum(m.qty * mm.qty) as qty from walk_marks m join material_map mm on mm.item_id = m.item_id where m.job_id = p_job and m.kind = 'device' group by 1, 2, 3
      union all
      select 'rough', 'Cable run: ' || coalesce(nullif(trim(m.label), ''), 'unlabeled'), 'ft', ceil(sum(m.qty)) from walk_marks m where m.job_id = p_job and m.kind = 'length' group by 2)
    select w.* from want w where not exists (select 1 from material_sheets s where s.job_id = p_job and s.phase = w.phase and s.completed_at is not null)
  loop
    update material_lines set qty = case when counted is distinct from r.qty then r.qty else qty end, counted = r.qty where job_id = p_job and phase = r.phase and source = 'plan' and material = r.material and unit = r.unit;
    if not found then insert into material_lines (company_id, job_id, phase, material, unit, qty, counted, source, created_name) values (j.company_id, p_job, r.phase, r.material, r.unit, r.qty, r.qty, 'plan', my_name()); end if;
    n := n + 1;
  end loop;
  delete from material_lines l where l.job_id = p_job and l.source = 'plan' and not exists (select 1 from material_sheets s where s.job_id = p_job and s.phase = l.phase and s.completed_at is not null)
    and not exists (select 1 from walk_marks m join material_map mm on mm.item_id = m.item_id where m.job_id = p_job and m.kind = 'device' and mm.phase = l.phase and mm.material = l.material and mm.unit = l.unit)
    and not (l.phase = 'rough' and l.unit = 'ft' and exists (select 1 from walk_marks m where m.job_id = p_job and m.kind = 'length' and 'Cable run: ' || coalesce(nullif(trim(m.label), ''), 'unlabeled') = l.material));
  return n;
end $$;

create function public.material_line_save(p_job uuid, p jsonb) returns uuid language plpgsql security definer set search_path = public as $$
declare v_id uuid := nullif(p->>'id', '')::uuid; l material_lines; v_qty numeric := (p->>'qty')::numeric;
begin
  if v_id is not null then
    select * into l from material_lines where id = v_id and job_id = p_job;
    if not found then raise exception 'That line wasn''t found.'; end if;
    perform _material_open(p_job, l.phase);
    if v_qty is null or v_qty < 0 then raise exception 'Enter a quantity.'; end if;
    update material_lines set qty = v_qty, note = left(trim(coalesce(p->>'note', note)), 300),
      material = case when source = 'added' and length(trim(coalesce(p->>'material', ''))) > 0 then left(trim(p->>'material'), 160) else material end,
      unit = case when source = 'added' and p ? 'unit' then left(coalesce(nullif(trim(p->>'unit'), ''), 'ea'), 12) else unit end where id = v_id;
    return v_id;
  end if;
  perform _material_open(p_job, p->>'phase');
  if length(trim(coalesce(p->>'material', ''))) = 0 then raise exception 'Say what the material is.'; end if;
  if v_qty is null or v_qty <= 0 then raise exception 'Enter a quantity.'; end if;
  insert into material_lines (company_id, job_id, phase, material, unit, qty, note, source, created_name)
  select company_id, p_job, p->>'phase', left(trim(p->>'material'), 160), left(coalesce(nullif(trim(p->>'unit'), ''), 'ea'), 12), v_qty, left(trim(coalesce(p->>'note', '')), 300), 'added', my_name() from jobs where id = p_job
  returning id into v_id;
  return v_id;
end $$;

create function public.material_line_delete(p_id uuid) returns void language plpgsql security definer set search_path = public as $$
declare l material_lines;
begin
  select * into l from material_lines where id = p_id and company_id = my_company();
  if not found then raise exception 'That line wasn''t found.'; end if;
  perform _material_open(l.job_id, l.phase);
  delete from material_lines where id = p_id;
end $$;

create function public.material_sheet_complete(p_job uuid, p_phase text, p_done boolean default true) returns void language plpgsql security definer set search_path = public as $$
declare j jobs;
begin
  if _material_access(p_job) is distinct from 'edit' then raise exception 'Only an admin or the person doing the pre-work walk can complete the material sheet.' using errcode = '42501'; end if;
  if p_phase not in ('rough','trim') then raise exception 'Choose rough-in or trim-out materials.'; end if;
  select * into j from jobs where id = p_job;
  if p_done and not exists (select 1 from material_lines where job_id = p_job and phase = p_phase and qty > 0) then raise exception 'Add the materials first; the sheet is empty.'; end if;
  insert into material_sheets (job_id, phase, company_id, completed_at, completed_by, completed_name) values (p_job, p_phase, j.company_id, case when p_done then now() end, case when p_done then auth.uid() end, case when p_done then my_name() end)
  on conflict (job_id, phase) do update set completed_at = excluded.completed_at, completed_by = excluded.completed_by, completed_name = excluded.completed_name;
  perform _log(j.company_id, 'job', p_job, case when p_done then 'materials_complete' else 'materials_reopened' end, jsonb_build_object('phase', p_phase, 'by', my_name()));
  if p_done then perform _notify_roles(j.company_id, '{owner,pm}', 'Material sheet ready: ' || j.name, my_name() || ' finished the ' || case p_phase when 'rough' then 'rough-in' else 'trim-out' end || ' material order sheet.', '/jobs/' || p_job || '?tab=materials'); end if;
end $$;

-- The pre-work walk for a rough-in or trim work order isn't signed off until that work's material sheet is complete.
create or replace function public.work_inspection_done(p_id uuid, p_note text, p_photos jsonb) returns void language plpgsql security definer set search_path = public as $$
declare i work_inspections; j jobs; v_phase text;
begin
  select * into i from work_inspections where id = p_id and company_id = my_company();
  if not found or (i.assigned_to is distinct from auth.uid() and not has_role('owner','pm')) then raise exception 'That inspection isn''t assigned to you.' using errcode = '42501'; end if;
  if i.status = 'done' then raise exception 'This inspection is already signed off.'; end if;
  if jsonb_typeof(p_photos) is distinct from 'array' or jsonb_array_length(p_photos) = 0 or length(p_photos::text) > 900000
     or exists (select 1 from jsonb_array_elements(p_photos) x where coalesce(x->>'thumb', '') not like 'data:image/%') then raise exception 'Take at least one photo of the walk first.'; end if;
  if i.kind = 'pre' then
    select phase into v_phase from work_orders where id = i.work_order_id;
    if v_phase in ('rough','trim') and not exists (select 1 from material_sheets s where s.job_id = i.job_id and s.phase = v_phase and s.completed_at is not null) then
      raise exception 'Finish the % material order sheet first, then sign off the walk.', case v_phase when 'rough' then 'rough-in' else 'trim-out' end; end if;
  end if;
  update work_inspections set status = 'done', note = left(trim(coalesce(p_note, '')), 2000), photos = p_photos, signed_name = my_name(), signed_at = now() where id = p_id;
  select * into j from jobs where id = i.job_id;
  perform _log(i.company_id, case when i.work_order_id is not null then 'work_order' else 'job' end, coalesce(i.work_order_id, i.job_id), 'inspection_signed', jsonb_build_object('kind', i.kind, 'by', my_name()));
  perform _notify_roles(i.company_id, '{owner,pm}', case i.kind when 'post' then 'Ready to pay: ' else 'Pre-work inspection done: ' end || j.name,
    my_name() || ' signed off the ' || case i.kind when 'post' then 'post-work' else 'pre-work' end || ' inspection.', case when i.work_order_id is not null then '/work-orders/' || i.work_order_id else '/jobs/' || i.job_id end);
end $$;

revoke execute on function public._material_defaults(uuid), public._material_access(uuid), public._material_open(uuid, text) from public, anon, authenticated;
revoke execute on function public.material_sheet_get(uuid), public.material_sheet_pull(uuid), public.material_line_save(uuid, jsonb), public.material_line_delete(uuid), public.material_sheet_complete(uuid, text, boolean) from public, anon;
grant execute on function public.material_sheet_get(uuid), public.material_sheet_pull(uuid), public.material_line_save(uuid, jsonb), public.material_line_delete(uuid), public.material_sheet_complete(uuid, text, boolean) to authenticated, service_role;
revoke all on public.material_sheets, public.material_lines from anon, authenticated;
revoke all on public.material_map from anon;
