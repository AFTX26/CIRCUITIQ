-- Takeoff: plan revisions, and takeoff quantities for an estimate.
-- When the designer sends a revised sheet, the new page becomes a revision of the old one: the scale, the detail boxes
-- and every mark carry over to it, so only what changed needs re-measuring. The old sheet is kept for reference and no
-- longer counts in totals, the square feet or the material sheet. takeoff_totals() gives a job's or a lead's measured
-- quantities to the estimate, where a quantity becomes a line or fills one.
alter table public.takeoff_sheets add column prev_sheet_id uuid references public.takeoff_sheets(id) on delete set null;
alter table public.takeoff_sheets add column rev_label text not null default '';
alter table public.takeoff_sheets add column superseded boolean not null default false;

create or replace function public._takeoff_totals(p_job uuid) returns table (item_id uuid, name text, kind text, roof_part text, material_phase text, marks int, unscaled int, qty numeric, unit text)
language sql stable security definer set search_path = public as $$
  with m as (
    select k.item_id, k.kind, coalesce((select (z->>'scale')::numeric from jsonb_array_elements(s.zones) z
        where (k.points->0->>0)::numeric between (z->>'x')::numeric and (z->>'x')::numeric + (z->>'w')::numeric and (k.points->0->>1)::numeric between (z->>'y')::numeric and (z->>'y')::numeric + (z->>'h')::numeric limit 1), s.scale) as scale,
      case when k.kind = 'count' then jsonb_array_length(k.points) else 0 end as cnt,
      _path_len(k.points, false) as plen, _poly_area(k.points) as parea, k.deduct
    from takeoff_marks k join takeoff_sheets s on s.id = k.sheet_id where (s.job_id = p_job or s.lead_id = p_job) and k.status = '' and not s.superseded),
  t as (select m.item_id, count(*)::int as marks, (count(*) filter (where m.kind <> 'count' and m.scale is null))::int as unscaled, sum(cnt) as cnt,
    sum(case when m.kind in ('length','perimeter') and m.scale is not null then plen * m.scale else 0 end) as lf,
    sum(case when m.kind = 'area' and m.scale is not null then parea * m.scale * m.scale * case when m.deduct then -1 else 1 end else 0 end) as sf from m group by 1)
  select i.id, i.name, i.kind, i.roof_part, i.material_phase, t.marks, t.unscaled, q.qty, q.unit
  from t join takeoff_items i on i.id = t.item_id cross join lateral _takeoff_qty(i.kind, i.factors, t.cnt, t.lf, t.sf) q
$$;

create function public.takeoff_revise(p_sheet uuid, p jsonb) returns uuid language plpgsql security definer set search_path = public as $$
declare s takeoff_sheets := _takeoff_sheet(p_sheet); v_path text := p->>'file_path'; v_page int := (p->>'page')::int; v_owner uuid := coalesce(s.job_id, s.lead_id); t takeoff_sheets; v_id uuid;
  v_label text := left(coalesce(nullif(trim(p->>'rev_label'), ''), 'Revision'), 30);
begin
  if s.superseded then raise exception 'This sheet already has a newer revision. Make the revision from the newest one.'; end if;
  if v_page is null or v_page < 1 or not exists (select 1 from job_files f where f.job_id = v_owner and f.kind = 'plan' and f.path = v_path union all select 1 from lead_files f where f.lead_id = v_owner and f.kind = 'plan' and f.path = v_path)
    then raise exception 'Choose the revised plan and its page. Upload the new plan to the job first if it isn''t listed.'; end if;
  if v_path = s.file_path and v_page = s.page then raise exception 'That is the same page. Choose the page of the new revision.'; end if;
  select * into t from takeoff_sheets where company_id = s.company_id and file_path = v_path and page = v_page;
  if found then
    if t.superseded or exists (select 1 from takeoff_marks where sheet_id = t.id) then raise exception 'That page already has measurements on it, so it can''t become the revision.'; end if;
    update takeoff_sheets set sheet_no = s.sheet_no, title = s.title, scale = s.scale, scale_label = s.scale_label, scale_method = s.scale_method, zones = s.zones, prev_sheet_id = s.id, rev_label = v_label, updated_name = my_name() where id = t.id;
    v_id := t.id;
  else
    insert into takeoff_sheets (company_id, job_id, lead_id, file_path, page, sheet_no, title, scale, scale_label, scale_method, zones, prev_sheet_id, rev_label, updated_name)
    values (s.company_id, s.job_id, s.lead_id, v_path, v_page, s.sheet_no, s.title, s.scale, s.scale_label, s.scale_method, s.zones, s.id, v_label, my_name()) returning id into v_id;
  end if;
  insert into takeoff_marks (company_id, sheet_id, item_id, kind, points, deduct, note, created_name)
  select m.company_id, v_id, m.item_id, m.kind, m.points, m.deduct, m.note, m.created_name from takeoff_marks m where m.sheet_id = s.id and m.status = '' order by m.created_at, m.id;
  update takeoff_sheets set superseded = true where id = s.id;
  return v_id;
end $$;

-- Take a revision back: the revised sheet and its marks go, and the sheet it replaced counts again.
create function public.takeoff_revise_undo(p_sheet uuid) returns uuid language plpgsql security definer set search_path = public as $$
declare s takeoff_sheets := _takeoff_sheet(p_sheet);
begin
  if s.prev_sheet_id is null then raise exception 'This sheet isn''t a revision of another.'; end if;
  if s.superseded then raise exception 'This sheet has a newer revision. Take that one back first.'; end if;
  delete from takeoff_sheets where id = s.id;
  update takeoff_sheets set superseded = false where id = s.prev_sheet_id;
  return s.prev_sheet_id;
end $$;

-- What has been measured on a job or a lead, for the estimate.
create function public.takeoff_totals(p_job uuid) returns jsonb language plpgsql stable security definer set search_path = public as $$
begin
  if _takeoff_access(p_job) is null then raise exception 'Not found.' using errcode = '42501'; end if;
  return (select coalesce(jsonb_agg(jsonb_build_object('item_id', x.item_id, 'name', x.name, 'kind', x.kind, 'qty', round(x.qty, 2), 'unit', x.unit, 'marks', x.marks, 'unscaled', x.unscaled, 'phase', x.material_phase) order by x.name), '[]') from _takeoff_totals(p_job) x);
end $$;

revoke execute on function public.takeoff_revise(uuid, jsonb), public.takeoff_revise_undo(uuid), public.takeoff_totals(uuid) from public, anon;
grant execute on function public.takeoff_revise(uuid, jsonb), public.takeoff_revise_undo(uuid), public.takeoff_totals(uuid) to authenticated, service_role;
