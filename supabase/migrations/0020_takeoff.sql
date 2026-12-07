-- Plan takeoff. On a sheet of a lead's or a job's plan: set the sheet's scale, trace areas (living, garage, porch,
-- patio, other: together the square feet under roof) and measure runs. Each is stored with the walkthrough marks,
-- so it is tied to the same plan and sheet and follows a lead into its job. A sheet's scale is real feet per PDF
-- point; points are fractions of the sheet, so zoom never changes a measurement.
alter table public.walk_marks drop constraint walk_marks_kind_check;
alter table public.walk_marks add constraint walk_marks_kind_check check (kind in ('device','change','issue','photo','area','length','scale'));
alter table public.walk_marks drop constraint walk_marks_tag_check;
alter table public.walk_marks add constraint walk_marks_tag_check check (tag in ('','arrival','progress','living','garage','porch','patio','other'));
alter table public.walk_marks add column points jsonb;

create function public.takeoff_get(p_job uuid) returns jsonb language plpgsql stable security definer set search_path = public as $$
declare v_lead boolean := not exists (select 1 from jobs where id = p_job);
begin
  if _walk_access(p_job) is distinct from 'office' then raise exception 'Job not found.' using errcode = '42501'; end if;
  return (select coalesce(jsonb_agg(jsonb_build_object('id', m.id, 'file_id', coalesce(m.file_id, m.lead_file_id), 'page', m.page, 'kind', m.kind, 'tag', m.tag, 'label', m.label,
      'qty', m.qty, 'points', m.points, 'by', m.created_name) order by m.created_at, m.id), '[]')
    from walk_marks m where (m.job_id = p_job or (v_lead and m.lead_id = p_job)) and m.kind in ('area','length','scale'));
end $$;

-- One measurement, or a sheet's scale (kind scale: qty is feet per PDF point, kept in points.fpp; setting it replaces the sheet's last one).
create function public.takeoff_save(p_job uuid, p jsonb) returns uuid language plpgsql security definer set search_path = public as $$
declare co uuid := my_company(); v_lead boolean := not exists (select 1 from jobs where id = p_job); v_kind text := p->>'kind'; v_file uuid := nullif(p->>'file_id', '')::uuid;
  v_page int := coalesce((p->>'page')::int, 1); v_qty numeric := (p->>'qty')::numeric; v_tag text := coalesce(p->>'tag', ''); v_id uuid;
begin
  perform _need('owner','estimator','pm');
  if _walk_access(p_job) is null then raise exception 'Job not found.' using errcode = '42501'; end if;
  if v_kind not in ('area','length','scale') then raise exception 'Unknown kind of measurement.'; end if;
  if v_file is null or (not exists (select 1 from job_files f where f.id = v_file and f.job_id = p_job and f.kind = 'plan')
     and not (v_lead and exists (select 1 from lead_files f where f.id = v_file and f.lead_id = p_job and f.kind = 'plan'))) then raise exception 'That plan isn''t on this job.'; end if;
  if v_qty is null or v_qty <= 0 then raise exception 'Nothing was measured.'; end if;
  if v_kind = 'area' and v_tag not in ('living','garage','porch','patio','other') then raise exception 'Say what kind of area it is.'; end if;
  if v_kind <> 'area' then v_tag := ''; end if;
  if v_kind <> 'scale' and (jsonb_typeof(p->'points') is distinct from 'array' or jsonb_array_length(p->'points') < 2 or length((p->'points')::text) > 20000) then raise exception 'Trace it on the sheet first.'; end if;
  if v_kind = 'scale' then
    delete from walk_marks where kind = 'scale' and page = v_page and (file_id = v_file or lead_file_id = v_file);
  end if;
  insert into walk_marks (company_id, job_id, lead_id, file_id, lead_file_id, page, kind, tag, label, qty, points, created_name)
  values (co, case when v_lead then null else p_job end, case when v_lead then p_job end, case when v_lead then null else v_file end, case when v_lead then v_file end,
    v_page, v_kind, v_tag, left(trim(coalesce(p->>'label', '')), 120), case when v_kind = 'scale' then 1 else round(v_qty, 2) end, case when v_kind = 'scale' then jsonb_build_object('fpp', v_qty) else p->'points' end, my_name())
  returning id into v_id;
  return v_id;
end $$;

revoke execute on function public.takeoff_get(uuid), public.takeoff_save(uuid, jsonb) from public, anon;
grant execute on function public.takeoff_get(uuid), public.takeoff_save(uuid, jsonb) to authenticated, service_role;
