-- Photos by room. The person doing the pre-work walk marks each room on the plan. Whoever does the work then taps a
-- room and takes its photos: before starting each day, at the end of each day, and when the work order is finished.
-- A work order on a job with rooms can't be marked complete until every room has a completion photo for it.
alter table public.walk_marks drop constraint walk_marks_kind_check;
alter table public.walk_marks add constraint walk_marks_kind_check check (kind in ('device','change','issue','photo','area','length','scale','room'));
alter table public.walk_marks drop constraint walk_marks_tag_check;
alter table public.walk_marks add constraint walk_marks_tag_check check (tag in ('','arrival','progress','complete','living','garage','porch','patio','other'));
alter table public.walk_marks add column room_id uuid references public.walk_marks(id) on delete cascade;
create index walk_marks_room on public.walk_marks (room_id);

create function public.room_save(p_job uuid, p jsonb) returns uuid language plpgsql security definer set search_path = public as $$
declare v_lead boolean := not exists (select 1 from jobs where id = p_job); v_file uuid := nullif(p->>'file_id', '')::uuid; v_name text := left(trim(coalesce(p->>'name', '')), 60); v_id uuid;
begin
  if _walk_access(p_job) is null then raise exception 'Job not found.' using errcode = '42501'; end if;
  if length(v_name) = 0 then raise exception 'Name the room.'; end if;
  if v_file is not null and not exists (select 1 from job_files f where f.id = v_file and f.job_id = p_job and f.kind = 'plan')
     and not (v_lead and exists (select 1 from lead_files f where f.id = v_file and f.lead_id = p_job and f.kind = 'plan')) then raise exception 'That plan isn''t on this job.'; end if;
  insert into walk_marks (company_id, job_id, lead_id, file_id, lead_file_id, page, x, y, kind, label, created_name)
  values (my_company(), case when v_lead then null else p_job end, case when v_lead then p_job end, case when v_lead then null else v_file end, case when v_lead then v_file end,
    coalesce((p->>'page')::int, 1), (p->>'x')::numeric, (p->>'y')::numeric, 'room', v_name, my_name())
  returning id into v_id;
  return v_id;
end $$;

-- A photo of one room: arrival (before starting that day), progress (end of that day) or complete (the work order is finished).
create function public.room_photo(p_room uuid, p_tag text, p_work_order uuid, p_path text, p_thumb text) returns uuid language plpgsql security definer set search_path = public as $$
declare r walk_marks; v_access text; v_id uuid;
begin
  select * into r from walk_marks where id = p_room and kind = 'room' and company_id = my_company() and job_id is not null;
  if found then v_access := _walk_access(r.job_id); end if;
  if v_access is null then raise exception 'That room isn''t on a job you can open.' using errcode = '42501'; end if;
  if p_tag not in ('arrival','progress','complete') then raise exception 'Say when the photo was taken.'; end if;
  if p_thumb is null or p_thumb not like 'data:image/%' or length(p_thumb) >= 200000 then raise exception 'Take the photo first.'; end if;
  if p_path is not null and p_path not like r.company_id::text || '/%' then raise exception 'That photo isn''t in this company''s files.'; end if;
  if p_work_order is not null and not exists (select 1 from work_orders w where w.id = p_work_order and w.job_id = r.job_id and (v_access <> 'crew' or w.crew_id = my_crew())) then raise exception 'That work order isn''t on this job.'; end if;
  if v_access = 'crew' and p_work_order is null then raise exception 'Open the room from your work order.'; end if;
  insert into walk_marks (company_id, job_id, file_id, page, kind, tag, label, photo_path, photo_thumb, work_order_id, room_id, created_name)
  values (r.company_id, r.job_id, r.file_id, r.page, 'photo', p_tag, r.label, p_path, p_thumb, p_work_order, r.id, my_name())
  returning id into v_id;
  return v_id;
end $$;

-- Every room on the job with what has been photographed: today's before and end-of-day photos, and completion photos
-- (for one work order when given).
create function public.room_status(p_job uuid, p_work_order uuid default null) returns jsonb language plpgsql stable security definer set search_path = public as $$
declare v_today date := (now() at time zone 'America/Chicago')::date;
begin
  if _walk_access(p_job) is null then raise exception 'Job not found.' using errcode = '42501'; end if;
  return (select coalesce(jsonb_agg(jsonb_build_object('id', r.id, 'name', r.label, 'file_id', coalesce(r.file_id, r.lead_file_id), 'page', r.page, 'x', r.x, 'y', r.y, 'by', r.created_name, 'mine', r.created_by = auth.uid(),
      'photos', (select coalesce(jsonb_agg(jsonb_build_object('id', ph.id, 'tag', ph.tag, 'thumb', ph.photo_thumb, 'path', ph.photo_path, 'by', ph.created_name, 'at', ph.created_at,
          'today', (ph.created_at at time zone 'America/Chicago')::date = v_today) order by ph.created_at desc), '[]')
        from walk_marks ph where ph.room_id = r.id and (p_work_order is null or ph.work_order_id = p_work_order))) order by r.created_at, r.id), '[]')
    from walk_marks r where r.kind = 'room' and (r.job_id = p_job or (r.lead_id = p_job and r.job_id is null)));
end $$;

create function public._wo_rooms_done() returns trigger language plpgsql security definer set search_path = public as $$
declare n int;
begin
  select count(*) into n from walk_marks r where r.kind = 'room' and r.job_id = new.job_id
    and not exists (select 1 from walk_marks ph where ph.room_id = r.id and ph.tag = 'complete' and ph.work_order_id = new.id);
  if n > 0 then raise exception 'Every room needs a completion photo first (% to go). Open the plan and take them room by room.', n; end if;
  return new;
end $$;
create trigger wo_rooms_done before update of status on public.work_orders for each row when (new.status = 'complete' and old.status is distinct from 'complete') execute function public._wo_rooms_done();

revoke execute on function public._wo_rooms_done() from public, anon, authenticated;
revoke execute on function public.room_save(uuid, jsonb), public.room_photo(uuid, text, uuid, text, text), public.room_status(uuid, uuid) from public, anon;
grant execute on function public.room_save(uuid, jsonb), public.room_photo(uuid, text, uuid, text, text), public.room_status(uuid, uuid) to authenticated, service_role;
