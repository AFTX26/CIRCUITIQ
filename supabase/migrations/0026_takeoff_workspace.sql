-- The plan takeoff, working the way MyDeskCRM's does. Every page of a plan is a sheet with its own name and scale
-- (real feet per PDF point: a standard scale, one read from the sheet, or calibrated from two points). Everything
-- measured belongs to a takeoff item (count, area, distance or perimeter, with a color and factors such as wall
-- height and waste). Points are kept in PDF points on the page, so zoom never changes a measurement. An item can
-- count toward the square feet under roof and can feed the material order sheet. This replaces the first takeoff
-- (areas and runs kept with the walkthrough marks).
drop function public.takeoff_get(uuid);
drop function public.takeoff_save(uuid, jsonb);

create table public.takeoff_items (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies(id) on delete cascade,
  name text not null check (length(trim(name)) between 1 and 120),
  kind text not null check (kind in ('count','area','length','perimeter')),
  color text not null default '#1F6FEB' check (color ~ '^#[0-9A-Fa-f]{6}$'),
  factors jsonb not null default '{}' check (jsonb_typeof(factors) = 'object'),
  roof_part text check (roof_part in ('living','garage','porch','patio','other')),   -- an area that counts toward square feet under roof
  material_phase text check (material_phase in ('rough','trim')),                     -- puts its quantity on that part of the material order sheet
  sort int not null default 100, active boolean not null default true, created_at timestamptz not null default now(),
  check (roof_part is null or kind = 'area')
);
create index takeoff_items_company on public.takeoff_items (company_id, sort);
create table public.takeoff_sheets (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies(id) on delete cascade,
  job_id uuid references public.jobs(id) on delete cascade, lead_id uuid references public.leads(id) on delete cascade,
  file_path text not null, page int not null check (page >= 1),
  sheet_no text not null default '', title text not null default '',
  page_w numeric(10,2), page_h numeric(10,2),
  scale numeric(14,8) check (scale is null or scale > 0), scale_label text not null default '',
  scale_method text not null default '' check (scale_method in ('','preset','sheet','calibrated')),
  updated_name text not null default '', created_at timestamptz not null default now(),
  check (job_id is not null or lead_id is not null), unique (company_id, file_path, page)
);
create index takeoff_sheets_job on public.takeoff_sheets (job_id);
create index takeoff_sheets_lead on public.takeoff_sheets (lead_id);
create table public.takeoff_marks (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies(id) on delete cascade,
  sheet_id uuid not null references public.takeoff_sheets(id) on delete cascade,
  item_id uuid not null references public.takeoff_items(id) on delete restrict,
  kind text not null check (kind in ('count','area','length','perimeter')),
  points jsonb not null check (jsonb_typeof(points) = 'array' and jsonb_array_length(points) between 1 and 5000),
  deduct boolean not null default false, note text not null default '',
  created_name text not null default '', created_at timestamptz not null default now()
);
create index takeoff_marks_sheet on public.takeoff_marks (sheet_id);
create index takeoff_marks_item on public.takeoff_marks (item_id);
create index takeoff_marks_company on public.takeoff_marks (company_id);
alter table public.takeoff_items enable row level security;    -- no policies: read and written through the functions below
alter table public.takeoff_sheets enable row level security;
alter table public.takeoff_marks enable row level security;

-- edit: the office roles that estimate and run jobs, or whoever is assigned the job's pre-work walk. view: anyone who can open the job.
create function public._takeoff_access(p_job uuid) returns text language sql stable security definer set search_path = public as $$
  select coalesce(
    (select case when my_role() in ('owner','estimator','pm','scheduler') then 'edit'
        when exists (select 1 from work_inspections i where i.job_id = j.id and i.kind = 'pre' and i.assigned_to = auth.uid()) then 'edit'
        when _walk_access(j.id) is not null then 'view' end from jobs j where j.id = p_job and j.company_id = my_company()),
    (select 'edit' from leads l where l.id = p_job and l.company_id = my_company() and my_role() in ('owner','estimator','pm')))
$$;

-- A company's starter list, added the first time anyone opens a takeoff. Rename, recolor and adjust from there.
create function public._takeoff_starter(p_company uuid) returns void language sql security definer set search_path = public as $$
  insert into takeoff_items (company_id, name, kind, color, factors, roof_part, material_phase, sort)
  select p_company, x.name, x.kind, x.color, x.factors::jsonb, x.roof, x.mat, row_number() over () * 10 from (values
    ('Living area', 'area', '#1F6FEB', '{}', 'living', null), ('Garage', 'area', '#0E9384', '{}', 'garage', null), ('Porch', 'area', '#7A5AF8', '{}', 'porch', null),
    ('Patio', 'area', '#66C61C', '{}', 'patio', null), ('Other under roof', 'area', '#475467', '{}', 'other', null),
    ('Receptacles', 'count', '#D92D20', '{}', null, 'trim'), ('GFCI receptacles', 'count', '#B54708', '{}', null, 'trim'), ('Switches', 'count', '#F79009', '{}', null, 'trim'),
    ('Recessed cans', 'count', '#DD2590', '{}', null, 'trim'), ('Light boxes', 'count', '#7A5AF8', '{}', null, 'rough'), ('Ceiling fan boxes', 'count', '#0E9384', '{}', null, 'rough'),
    ('Smoke/CO detectors', 'count', '#E62E05', '{}', null, 'trim'), ('Data and TV drops', 'count', '#2E90FA', '{}', null, 'rough'),
    ('Home runs', 'length', '#16A34A', '{"waste":10}', null, 'rough'), ('Branch wire', 'perimeter', '#1F6FEB', '{"waste":10}', null, 'rough'),
    ('Service and feeder conduit', 'length', '#475467', '{"waste":5}', null, 'rough'), ('Exterior walls', 'perimeter', '#D92D20', '{"height":9}', null, null)
  ) x(name, kind, color, factors, roof, mat)
  where not exists (select 1 from takeoff_items where company_id = p_company)
$$;

create function public.takeoff_load(p_job uuid) returns jsonb language plpgsql security definer set search_path = public as $$
declare v text := _takeoff_access(p_job); co uuid := my_company(); v_lead boolean := not exists (select 1 from jobs where id = p_job);
begin
  if v is null then raise exception 'Job not found.' using errcode = '42501'; end if;
  perform _takeoff_starter(co);
  return jsonb_build_object('can_edit', v = 'edit', 'lead', v_lead, 'can_items', has_role('owner','estimator','pm'), 'can_job', not v_lead and has_role('owner','pm'),
    'job', coalesce((select jsonb_build_object('id', j.id, 'number', j.number, 'name', j.name, 'address', j.address, 'sqft_living', j.sqft_living, 'sqft_garage', j.sqft_garage, 'sqft_porch', j.sqft_porch,
        'sqft_patio', j.sqft_patio, 'sqft_other', j.sqft_other, 'sqft_locked', j.sqft_locked_at is not null) from jobs j where j.id = p_job),
      (select jsonb_build_object('id', l.id, 'number', null, 'name', l.title, 'address', l.address) from leads l where l.id = p_job)),
    'files', case when v_lead then (select coalesce(jsonb_agg(jsonb_build_object('id', f.id, 'name', f.name, 'path', f.path) order by f.created_at), '[]') from lead_files f where f.lead_id = p_job and f.kind = 'plan')
      else (select coalesce(jsonb_agg(jsonb_build_object('id', f.id, 'name', f.name, 'path', f.path) order by f.created_at), '[]') from job_files f where f.job_id = p_job and f.kind = 'plan') end,
    'items', (select coalesce(jsonb_agg(jsonb_build_object('id', i.id, 'name', i.name, 'kind', i.kind, 'color', i.color, 'factors', i.factors, 'roof_part', i.roof_part, 'material_phase', i.material_phase, 'sort', i.sort, 'active', i.active)
        order by i.sort, i.name), '[]') from takeoff_items i where i.company_id = co),
    'sheets', (select coalesce(jsonb_agg(to_jsonb(s) - 'company_id' order by s.file_path, s.page), '[]') from takeoff_sheets s where s.company_id = co and (s.job_id = p_job or (v_lead and s.lead_id = p_job))),
    'marks', (select coalesce(jsonb_agg(jsonb_build_object('id', m.id, 'sheet_id', m.sheet_id, 'item_id', m.item_id, 'kind', m.kind, 'points', m.points, 'deduct', m.deduct, 'note', m.note, 'by', m.created_name) order by m.created_at, m.id), '[]')
      from takeoff_marks m join takeoff_sheets s on s.id = m.sheet_id where s.company_id = co and (s.job_id = p_job or (v_lead and s.lead_id = p_job))));
end $$;

-- A sheet's name and scale, made the first time the page is opened. Only the fields sent are changed; names sent with
-- auto (read from the title block) apply only when the sheet is new.
create function public.takeoff_sheet_save(p_job uuid, p jsonb) returns uuid language plpgsql security definer set search_path = public as $$
declare co uuid := my_company(); v_lead boolean := not exists (select 1 from jobs where id = p_job); v_path text := p->>'file_path'; v_page int := (p->>'page')::int; v_id uuid; v_scale numeric := (p->>'scale')::numeric;
begin
  if _takeoff_access(p_job) is distinct from 'edit' then raise exception 'You can look at this takeoff but not change it.' using errcode = '42501'; end if;
  if v_page is null or v_page < 1 or not exists (select 1 from job_files f where f.job_id = p_job and f.kind = 'plan' and f.path = v_path union all select 1 from lead_files f where f.lead_id = p_job and f.kind = 'plan' and f.path = v_path)
    then raise exception 'That plan isn''t on this job.'; end if;
  if p ? 'scale' and v_scale is not null and (v_scale <= 0 or v_scale > 1000) then raise exception 'That scale doesn''t look right.'; end if;
  insert into takeoff_sheets (company_id, job_id, lead_id, file_path, page, sheet_no, title, page_w, page_h, updated_name)
  values (co, case when v_lead then null else p_job end, case when v_lead then p_job end, v_path, v_page, left(coalesce(p->>'sheet_no', ''), 20), left(coalesce(p->>'title', ''), 120), (p->>'page_w')::numeric, (p->>'page_h')::numeric, my_name())
  on conflict (company_id, file_path, page) do update set
    sheet_no = case when p ? 'sheet_no' and not coalesce((p->>'auto')::boolean, false) then excluded.sheet_no else takeoff_sheets.sheet_no end,
    title = case when p ? 'title' and not coalesce((p->>'auto')::boolean, false) then excluded.title else takeoff_sheets.title end,
    page_w = coalesce(excluded.page_w, takeoff_sheets.page_w), page_h = coalesce(excluded.page_h, takeoff_sheets.page_h), updated_name = excluded.updated_name
  returning id into v_id;
  if p ? 'scale' then
    update takeoff_sheets set scale = v_scale, scale_label = case when v_scale is null then '' else left(coalesce(p->>'scale_label', ''), 60) end,
      scale_method = case when v_scale is null then '' when p->>'scale_method' in ('preset','sheet','calibrated') then p->>'scale_method' else 'preset' end where id = v_id;
  end if;
  return v_id;
end $$;

create function public._takeoff_sheet(p_sheet uuid) returns public.takeoff_sheets language plpgsql stable security definer set search_path = public as $$
declare s takeoff_sheets;
begin
  select * into s from takeoff_sheets where id = p_sheet and company_id = my_company();
  if not found or _takeoff_access(coalesce(s.job_id, s.lead_id)) is distinct from 'edit' then raise exception 'You can look at this takeoff but not change it.' using errcode = '42501'; end if;
  return s;
end $$;

-- One thing measured: its points on the sheet, for an item. With an id, the points, the item, deduct or the note change.
create function public.takeoff_mark_save(p jsonb) returns uuid language plpgsql security definer set search_path = public as $$
declare v_id uuid := nullif(p->>'id', '')::uuid; m takeoff_marks; s takeoff_sheets; it takeoff_items; n int;
begin
  if v_id is not null then
    select * into m from takeoff_marks where id = v_id and company_id = my_company();
    if not found then raise exception 'That measurement is gone.'; end if;
    s := _takeoff_sheet(m.sheet_id);
  else
    s := _takeoff_sheet((p->>'sheet_id')::uuid);
  end if;
  select * into it from takeoff_items where id = coalesce(nullif(p->>'item_id', '')::uuid, m.item_id) and company_id = s.company_id;
  if not found then raise exception 'Choose what you are measuring.'; end if;
  if v_id is not null and it.kind <> m.kind and not (it.kind in ('length','perimeter') and m.kind in ('length','perimeter')) then raise exception 'Move it to an item of the same kind.'; end if;
  if p ? 'points' or v_id is null then
    n := case when jsonb_typeof(p->'points') = 'array' then jsonb_array_length(p->'points') else 0 end;
    if n < (case it.kind when 'count' then 1 when 'area' then 3 else 2 end) or n > 5000 or length((p->'points')::text) > 200000
       or exists (select 1 from jsonb_array_elements(p->'points') x where jsonb_typeof(x) <> 'array' or jsonb_array_length(x) <> 2 or jsonb_typeof(x->0) <> 'number' or jsonb_typeof(x->1) <> 'number')
      then raise exception 'Trace it on the sheet first.'; end if;
  end if;
  if v_id is null then
    insert into takeoff_marks (company_id, sheet_id, item_id, kind, points, deduct, note, created_name)
    values (s.company_id, s.id, it.id, it.kind, p->'points', it.kind = 'area' and coalesce((p->>'deduct')::boolean, false), left(trim(coalesce(p->>'note', '')), 200), my_name()) returning id into v_id;
  else
    update takeoff_marks set item_id = it.id, kind = it.kind, points = case when p ? 'points' then p->'points' else points end,
      deduct = case when it.kind <> 'area' then false when p ? 'deduct' then coalesce((p->>'deduct')::boolean, false) else deduct end,
      note = case when p ? 'note' then left(trim(coalesce(p->>'note', '')), 200) else note end where id = v_id;
  end if;
  return v_id;
end $$;

create function public.takeoff_mark_delete(p_id uuid) returns void language plpgsql security definer set search_path = public as $$
declare m takeoff_marks;
begin
  select * into m from takeoff_marks where id = p_id and company_id = my_company();
  if not found then return; end if;
  perform _takeoff_sheet(m.sheet_id);
  delete from takeoff_marks where id = p_id;
end $$;

-- The company's item list: add one, or change its name, color, factors, what it feeds, or retire it.
create function public.takeoff_item_save(p jsonb) returns uuid language plpgsql security definer set search_path = public as $$
declare v_id uuid := nullif(p->>'id', '')::uuid; co uuid := my_company(); v_kind text := p->>'kind'; f jsonb := coalesce(p->'factors', '{}'); c jsonb := '{}'; k text;
begin
  perform _need('owner','estimator','pm');
  if v_id is not null then select kind into v_kind from takeoff_items where id = v_id and company_id = co; if not found then raise exception 'That item wasn''t found.'; end if; end if;
  if v_kind not in ('count','area','length','perimeter') then raise exception 'Choose count, area, distance or perimeter.'; end if;
  if length(trim(coalesce(p->>'name', ''))) = 0 then raise exception 'Name the item.'; end if;
  foreach k in array (case v_kind when 'count' then array['waste'] when 'area' then array['pitch','depth','waste'] else array['height','width','depth','waste'] end) loop
    if jsonb_typeof(f->k) in ('number','string') and (f->>k) ~ '^\d+(\.\d+)?$' and (f->>k)::numeric > 0 then c := c || jsonb_build_object(k, least((f->>k)::numeric, case k when 'waste' then 200 else 999 end)); end if;
  end loop;
  if v_kind = 'area' and f->>'unit' = 'SQ' and not c ? 'depth' then c := c || '{"unit":"SQ"}'; end if;
  if v_id is null then
    insert into takeoff_items (company_id, name, kind, color, factors, roof_part, material_phase, sort)
    values (co, left(trim(p->>'name'), 120), v_kind, coalesce(nullif(p->>'color', ''), '#1F6FEB'), c, case when v_kind = 'area' then nullif(p->>'roof_part', '') end, nullif(p->>'material_phase', ''),
      coalesce((p->>'sort')::int, (select coalesce(max(sort), 0) + 10 from takeoff_items where company_id = co))) returning id into v_id;
  else
    update takeoff_items set name = left(trim(p->>'name'), 120), color = coalesce(nullif(p->>'color', ''), color), factors = c, roof_part = case when v_kind = 'area' then nullif(p->>'roof_part', '') end,
      material_phase = nullif(p->>'material_phase', ''), active = coalesce((p->>'active')::boolean, active) where id = v_id;
  end if;
  return v_id;
end $$;

-- Geometry on stored points, the same sums the screen makes: a path's length and a polygon's area, in PDF points.
create function public._path_len(p jsonb, p_closed boolean) returns numeric language sql immutable as $$
  select coalesce(sum(sqrt(power((b.v->>0)::numeric - (a.v->>0)::numeric, 2) + power((b.v->>1)::numeric - (a.v->>1)::numeric, 2))), 0)
  from jsonb_array_elements(p) with ordinality a(v, i)
  join jsonb_array_elements(p) with ordinality b(v, i) on b.i = case when a.i = jsonb_array_length(p) then 1 else a.i + 1 end
  where a.i < jsonb_array_length(p) or (p_closed and jsonb_array_length(p) > 2)
$$;
create function public._poly_area(p jsonb) returns numeric language sql immutable as $$
  select abs(coalesce(sum((a.v->>0)::numeric * (b.v->>1)::numeric - (b.v->>0)::numeric * (a.v->>1)::numeric), 0)) / 2
  from jsonb_array_elements(p) with ordinality a(v, i)
  join jsonb_array_elements(p) with ordinality b(v, i) on b.i = case when a.i = jsonb_array_length(p) then 1 else a.i + 1 end
$$;
-- An item's quantity from its raw total, with its factors: counts round up; a length with a height is wall square feet,
-- with a width and depth cubic yards; an area with a pitch is the sloped area, with a depth cubic yards, or squares; then waste.
create function public._takeoff_qty(p_kind text, f jsonb, p_count numeric, p_lf numeric, p_sf numeric, out qty numeric, out unit text) language plpgsql immutable as $$
declare w numeric := 1 + greatest(0, coalesce((f->>'waste')::numeric, 0)) / 100; v numeric;
  h numeric := coalesce((f->>'height')::numeric, 0); wd numeric := coalesce((f->>'width')::numeric, 0); d numeric := coalesce((f->>'depth')::numeric, 0); pt numeric := coalesce((f->>'pitch')::numeric, 0);
begin
  if p_kind = 'count' then qty := ceil(round(p_count * w, 9)); unit := 'EA';
  elsif p_kind = 'area' then
    v := greatest(0, p_sf); unit := 'SF';
    if pt > 0 then v := v * sqrt(1 + power(pt / 12, 2)); end if;
    if d > 0 then v := v * d / 12 / 27; unit := 'CY'; elsif f->>'unit' = 'SQ' then v := v / 100; unit := 'SQ'; end if;
    qty := case when unit = 'SQ' then ceil(round(v * w, 9)) else round(v * w, 2) end;
  elsif wd > 0 and d > 0 then qty := round(p_lf * wd / 12 * d / 12 / 27 * w, 2); unit := 'CY';
  elsif h > 0 then qty := round(p_lf * h * w, 2); unit := 'SF';
  else qty := round(p_lf * w, 2); unit := 'LF';
  end if;
end $$;

-- Totals per item for a job or lead: what was measured and the quantity it gives. Marks on a sheet with no scale are counted apart.
create function public._takeoff_totals(p_job uuid) returns table (item_id uuid, name text, kind text, roof_part text, material_phase text, marks int, unscaled int, qty numeric, unit text)
language sql stable security definer set search_path = public as $$
  with m as (
    select k.item_id, k.kind, s.scale, case when k.kind = 'count' then jsonb_array_length(k.points) else 0 end as cnt,
      case when k.kind in ('length','perimeter') and s.scale is not null then _path_len(k.points, false) * s.scale else 0 end as lf,
      case when k.kind = 'area' and s.scale is not null then _poly_area(k.points) * s.scale * s.scale * case when k.deduct then -1 else 1 end else 0 end as sf
    from takeoff_marks k join takeoff_sheets s on s.id = k.sheet_id where s.job_id = p_job or s.lead_id = p_job),
  t as (select m.item_id, count(*)::int as marks, (count(*) filter (where m.kind <> 'count' and m.scale is null))::int as unscaled, sum(cnt) as cnt, sum(lf) as lf, sum(sf) as sf from m group by 1)
  select i.id, i.name, i.kind, i.roof_part, i.material_phase, t.marks, t.unscaled, q.qty, q.unit
  from t join takeoff_items i on i.id = t.item_id cross join lateral _takeoff_qty(i.kind, i.factors, t.cnt, t.lf, t.sf) q
$$;

-- Put the takeoff's square feet under roof on the job: each part is the total of the area items that count toward it.
create function public.takeoff_apply_sqft(p_job uuid) returns numeric language plpgsql security definer set search_path = public as $$
declare j jobs; r record; v jsonb := '{}';
begin
  perform _need('owner','pm');
  select * into j from jobs where id = p_job and company_id = my_company();
  if not found then raise exception 'Job not found.'; end if;
  if exists (select 1 from _takeoff_totals(p_job) t where t.roof_part is not null and t.unscaled > 0) then raise exception 'Some areas are on a sheet with no scale. Set the scale first.'; end if;
  for r in select t.roof_part, round(sum(t.qty)) as sf from _takeoff_totals(p_job) t where t.roof_part is not null and t.unit = 'SF' group by 1 loop v := v || jsonb_build_object(r.roof_part, r.sf); end loop;
  if v = '{}' then raise exception 'Nothing is measured yet for the square feet under roof. Trace the living area, garage, porches and patios.'; end if;
  update jobs set sqft_living = coalesce((v->>'living')::numeric, 0), sqft_garage = coalesce((v->>'garage')::numeric, 0), sqft_porch = coalesce((v->>'porch')::numeric, 0),
    sqft_patio = coalesce((v->>'patio')::numeric, 0), sqft_other = coalesce((v->>'other')::numeric, 0) where id = p_job;
  perform _log(j.company_id, 'job', p_job, 'sqft_from_takeoff', v);
  return (select sqft_under_roof from jobs where id = p_job);
end $$;

-- A lead's takeoff goes with it when it becomes a job (the plan files keep their storage path).
create or replace function public._job_from_lead() returns trigger language plpgsql security definer set search_path = public as $$
begin
  if new.lead_id is not null then
    insert into job_files (company_id, job_id, kind, name, path, size, uploaded_by)
    select f.company_id, new.id, f.kind, f.name, f.path, f.size, f.uploaded_by from lead_files f where f.lead_id = new.lead_id and f.company_id = new.company_id;
    update walk_marks m set job_id = new.id, file_id = (select jf.id from job_files jf join lead_files lf on lf.path = jf.path where lf.id = m.lead_file_id and jf.job_id = new.id limit 1)
    where m.lead_id = new.lead_id and m.job_id is null and m.company_id = new.company_id;
    update takeoff_sheets set job_id = new.id where lead_id = new.lead_id and job_id is null and company_id = new.company_id;
  end if;
  return null;
end $$;

-- The material order sheet counts the takeoff too: every measured item marked for rough-in or trim-out is a line.
create function public._material_want(p_job uuid) returns table (phase text, material text, unit text, qty numeric) language sql stable security definer set search_path = public as $$
  select mm.phase, mm.material, mm.unit, sum(m.qty * mm.qty) from walk_marks m join material_map mm on mm.item_id = m.item_id where m.job_id = p_job and m.kind = 'device' group by 1, 2, 3
  union all
  select t.material_phase, 'Takeoff: ' || t.name, lower(t.unit), t.qty from _takeoff_totals(p_job) t where t.material_phase is not null and t.qty > 0
$$;
create or replace function public.material_sheet_pull(p_job uuid) returns int language plpgsql security definer set search_path = public as $$
declare j jobs; n int := 0; r record;
begin
  if _material_access(p_job) is distinct from 'edit' then raise exception 'Only an admin or the person doing the pre-work walk can change the material sheet.' using errcode = '42501'; end if;
  select * into j from jobs where id = p_job;
  perform _material_defaults(j.company_id);
  for r in select w.* from _material_want(p_job) w where not exists (select 1 from material_sheets s where s.job_id = p_job and s.phase = w.phase and s.completed_at is not null) loop
    update material_lines set qty = case when counted is distinct from r.qty then r.qty else qty end, counted = r.qty where job_id = p_job and phase = r.phase and source = 'plan' and material = r.material and unit = r.unit;
    if not found then insert into material_lines (company_id, job_id, phase, material, unit, qty, counted, source, created_name) values (j.company_id, p_job, r.phase, r.material, r.unit, r.qty, r.qty, 'plan', my_name()); end if;
    n := n + 1;
  end loop;
  delete from material_lines l where l.job_id = p_job and l.source = 'plan' and not exists (select 1 from material_sheets s where s.job_id = p_job and s.phase = l.phase and s.completed_at is not null)
    and not exists (select 1 from _material_want(p_job) w where w.phase = l.phase and w.material = l.material and w.unit = l.unit);
  return n;
end $$;

revoke execute on function public._takeoff_access(uuid), public._takeoff_starter(uuid), public._takeoff_sheet(uuid), public._path_len(jsonb, boolean), public._poly_area(jsonb),
  public._takeoff_qty(text, jsonb, numeric, numeric, numeric), public._takeoff_totals(uuid), public._material_want(uuid) from public, anon, authenticated;
revoke execute on function public.takeoff_load(uuid), public.takeoff_sheet_save(uuid, jsonb), public.takeoff_mark_save(jsonb), public.takeoff_mark_delete(uuid), public.takeoff_item_save(jsonb), public.takeoff_apply_sqft(uuid) from public, anon;
grant execute on function public.takeoff_load(uuid), public.takeoff_sheet_save(uuid, jsonb), public.takeoff_mark_save(jsonb), public.takeoff_mark_delete(uuid), public.takeoff_item_save(jsonb), public.takeoff_apply_sqft(uuid) to authenticated, service_role;
revoke all on public.takeoff_items, public.takeoff_sheets, public.takeoff_marks from anon, authenticated;
