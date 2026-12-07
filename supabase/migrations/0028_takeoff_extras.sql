-- Takeoff extras brought over from MyDeskCRM: a detail drawn at a different scale (a box on the sheet with its own
-- scale; anything that starts inside it measures at that scale), and "find all like this" (the screen finds the rest
-- of a counted symbol on the sheet and saves them as suggestions, which count for nothing until someone accepts
-- them). Also: every amount paid to a crew or individual is a 1099 payment, so paid inspection fees are in the totals.
alter table public.takeoff_sheets add column zones jsonb not null default '[]' check (jsonb_typeof(zones) = 'array');
alter table public.takeoff_marks add column status text not null default '' check (status in ('','suggested'));
alter table public.takeoff_marks add column confidence numeric(4,3);

create or replace function public.takeoff_load(p_job uuid) returns jsonb language plpgsql security definer set search_path = public as $$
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
    'marks', (select coalesce(jsonb_agg(jsonb_build_object('id', m.id, 'sheet_id', m.sheet_id, 'item_id', m.item_id, 'kind', m.kind, 'points', m.points, 'deduct', m.deduct, 'note', m.note, 'by', m.created_name, 'status', m.status, 'confidence', m.confidence) order by m.created_at, m.id), '[]')
      from takeoff_marks m join takeoff_sheets s on s.id = m.sheet_id where s.company_id = co and (s.job_id = p_job or (v_lead and s.lead_id = p_job))));
end $$;

create or replace function public.takeoff_sheet_save(p_job uuid, p jsonb) returns uuid language plpgsql security definer set search_path = public as $$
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
  if p ? 'zones' then
    if jsonb_typeof(p->'zones') <> 'array' or jsonb_array_length(p->'zones') > 20 or exists (select 1 from jsonb_array_elements(p->'zones') z
        where jsonb_typeof(z->'x') is distinct from 'number' or jsonb_typeof(z->'y') is distinct from 'number' or jsonb_typeof(z->'w') is distinct from 'number' or jsonb_typeof(z->'h') is distinct from 'number'
          or jsonb_typeof(z->'scale') is distinct from 'number' or (z->>'scale')::numeric <= 0)
      then raise exception 'That detail box doesn''t look right.'; end if;
    update takeoff_sheets set zones = p->'zones' where id = v_id;
  end if;
  if p ? 'scale' then
    update takeoff_sheets set scale = v_scale, scale_label = case when v_scale is null then '' else left(coalesce(p->>'scale_label', ''), 60) end,
      scale_method = case when v_scale is null then '' when p->>'scale_method' in ('preset','sheet','calibrated') then p->>'scale_method' else 'preset' end where id = v_id;
  end if;
  return v_id;
end $$;

create or replace function public._takeoff_totals(p_job uuid) returns table (item_id uuid, name text, kind text, roof_part text, material_phase text, marks int, unscaled int, qty numeric, unit text)
language sql stable security definer set search_path = public as $$
  with m as (
    select k.item_id, k.kind, coalesce((select (z->>'scale')::numeric from jsonb_array_elements(s.zones) z
        where (k.points->0->>0)::numeric between (z->>'x')::numeric and (z->>'x')::numeric + (z->>'w')::numeric and (k.points->0->>1)::numeric between (z->>'y')::numeric and (z->>'y')::numeric + (z->>'h')::numeric limit 1), s.scale) as scale,
      case when k.kind = 'count' then jsonb_array_length(k.points) else 0 end as cnt,
      _path_len(k.points, false) as plen, _poly_area(k.points) as parea, k.deduct
    from takeoff_marks k join takeoff_sheets s on s.id = k.sheet_id where (s.job_id = p_job or s.lead_id = p_job) and k.status = ''),
  t as (select m.item_id, count(*)::int as marks, (count(*) filter (where m.kind <> 'count' and m.scale is null))::int as unscaled, sum(cnt) as cnt,
    sum(case when m.kind in ('length','perimeter') and m.scale is not null then plen * m.scale else 0 end) as lf,
    sum(case when m.kind = 'area' and m.scale is not null then parea * m.scale * m.scale * case when m.deduct then -1 else 1 end else 0 end) as sf from m group by 1)
  select i.id, i.name, i.kind, i.roof_part, i.material_phase, t.marks, t.unscaled, q.qty, q.unit
  from t join takeoff_items i on i.id = t.item_id cross join lateral _takeoff_qty(i.kind, i.factors, t.cnt, t.lf, t.sf) q
$$;

-- Save what "find all like this" found: one suggested count mark per spot, each with how sure the match is.
create function public.takeoff_suggest(p_sheet uuid, p_item uuid, p_points jsonb) returns jsonb language plpgsql security definer set search_path = public as $$
declare s takeoff_sheets := _takeoff_sheet(p_sheet); it takeoff_items; v jsonb;
begin
  select * into it from takeoff_items where id = p_item and company_id = s.company_id and kind = 'count';
  if not found then raise exception 'Choose a count item.'; end if;
  if jsonb_typeof(p_points) is distinct from 'array' or jsonb_array_length(p_points) not between 1 and 300
     or exists (select 1 from jsonb_array_elements(p_points) x where jsonb_typeof(x->'x') is distinct from 'number' or jsonb_typeof(x->'y') is distinct from 'number') then raise exception 'Nothing was found to suggest.'; end if;
  with ins as (
    insert into takeoff_marks (company_id, sheet_id, item_id, kind, points, status, confidence, created_name)
    select s.company_id, s.id, it.id, 'count', jsonb_build_array(jsonb_build_array(round((x->>'x')::numeric, 2), round((x->>'y')::numeric, 2))), 'suggested', least(1, greatest(0, coalesce((x->>'score')::numeric, 0))), my_name()
    from jsonb_array_elements(p_points) x returning id, sheet_id, item_id, kind, points, deduct, note, status, confidence)
  select jsonb_agg(jsonb_build_object('id', id, 'sheet_id', sheet_id, 'item_id', item_id, 'kind', kind, 'points', points, 'deduct', deduct, 'note', note, 'status', status, 'confidence', confidence)) into v from ins;
  return v;
end $$;

-- Accept suggestions (they become ordinary marks and count) or reject them (they are removed).
create function public.takeoff_suggest_decide(p_ids uuid[], p_accept boolean) returns int language plpgsql security definer set search_path = public as $$
declare r record; n int := 0;
begin
  for r in select distinct m.sheet_id from takeoff_marks m where m.id = any(p_ids) and m.company_id = my_company() loop perform _takeoff_sheet(r.sheet_id); end loop;
  if p_accept then update takeoff_marks set status = '' where id = any(p_ids) and company_id = my_company() and status = 'suggested';
  else delete from takeoff_marks where id = any(p_ids) and company_id = my_company() and status = 'suggested'; end if;
  get diagnostics n = row_count;
  return n;
end $$;

create or replace function public.crew_1099(p_year int) returns table (crew_id uuid, crew_name text, legal_name text, total_paid numeric, invoices int, reportable boolean)
language sql stable security definer set search_path = public as $$
  select c.id, c.name, c.legal_name, coalesce(i.amount, 0) + coalesce(f.amount, 0), coalesce(i.n, 0)::int,
         coalesce(i.amount, 0) + coalesce(f.amount, 0) >= (select ten99_threshold from companies where id = my_company())
  from crews c
  left join lateral (select sum(x.amount) as amount, count(*) as n from crew_invoices x where x.crew_id = c.id and x.status = 'paid' and extract(year from x.paid_at at time zone 'America/Chicago') = p_year) i on true
  left join lateral (select sum(w.fee) as amount from work_inspections w join profiles p on p.id = w.assigned_to where p.crew_id = c.id and w.company_id = c.company_id and w.fee_paid_at is not null
      and extract(year from w.fee_paid_at at time zone 'America/Chicago') = p_year) f on true
  where c.company_id = my_company() and has_role('owner','accounting')
  order by c.name
$$;

revoke execute on function public.takeoff_suggest(uuid, uuid, jsonb), public.takeoff_suggest_decide(uuid[], boolean) from public, anon;
grant execute on function public.takeoff_suggest(uuid, uuid, jsonb), public.takeoff_suggest_decide(uuid[], boolean) to authenticated, service_role;
