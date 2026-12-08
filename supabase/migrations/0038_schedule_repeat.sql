-- Recurring assignments for in-house employees: put someone on a job for a run of days in one step (every weekday,
-- or chosen weekdays, between two dates). Each day is still its own scheduled day, so one can be moved, ticked done
-- or removed by itself; the days made together share a series, so the rest of a run can be removed at once.
alter table public.schedule_items add column series_id uuid;
create index schedule_items_series on public.schedule_items (series_id) where series_id is not null;

-- p: {employee_id, job_id, from, to, weekdays: [0..6, Sunday = 0], task, hours_planned, cost_code_id}
-- Returns {added, skipped, busy}: skipped = days the person already has this same task on this job; busy = days
-- added on which they were already scheduled somewhere (a warning, not a refusal).
create function public.schedule_repeat(p jsonb) returns jsonb language plpgsql security definer set search_path = public as $$
declare co uuid := my_company(); v_emp uuid := nullif(p->>'employee_id', '')::uuid; v_job uuid := nullif(p->>'job_id', '')::uuid; v_from date := nullif(p->>'from', '')::date; v_to date := coalesce(nullif(p->>'to', '')::date, nullif(p->>'from', '')::date);
  v_days int[]; v_task text := left(trim(coalesce(p->>'task', '')), 200); v_hours numeric := coalesce(nullif(p->>'hours_planned', '')::numeric, 8); v_series uuid := gen_random_uuid(); v_added int; v_all int; v_busy int;
begin
  perform _need('owner','pm','scheduler');
  if not exists (select 1 from profiles where id = v_emp and company_id = co and active and role in ('employee','owner','pm')) then raise exception 'Choose the employee.'; end if;
  if not exists (select 1 from jobs where id = v_job and company_id = co) then raise exception 'Choose the job.'; end if;
  if v_from is null then raise exception 'Pick the first day.'; end if;
  if v_to < v_from then raise exception 'The last day is before the first day.'; end if;
  if v_to - v_from > 183 then raise exception 'Schedule up to six months at a time.'; end if;
  if v_hours < 0 or v_hours > 24 then raise exception 'Hours for the day should be between 0 and 24.'; end if;
  v_days := case when jsonb_typeof(p->'weekdays') = 'array' and jsonb_array_length(p->'weekdays') > 0 then (select array_agg((x)::int) from jsonb_array_elements_text(p->'weekdays') x where x ~ '^[0-6]$') else '{1,2,3,4,5}'::int[] end;
  if v_days is null then raise exception 'Choose the days of the week.'; end if;
  select count(*) into v_all from generate_series(v_from, v_to, interval '1 day') g where extract(dow from g)::int = any (v_days);
  if v_all = 0 then raise exception 'None of the chosen weekdays fall between those dates.'; end if;
  select count(*) into v_busy from generate_series(v_from, v_to, interval '1 day') g where extract(dow from g)::int = any (v_days)
    and exists (select 1 from schedule_items s where s.employee_id = v_emp and s.work_date = g::date and not (s.job_id = v_job and s.task = v_task));
  insert into schedule_items (company_id, employee_id, job_id, work_date, task, cost_code_id, hours_planned, series_id)
  select co, v_emp, v_job, g::date, v_task, nullif(p->>'cost_code_id', '')::uuid, v_hours, case when v_all > 1 then v_series end
  from generate_series(v_from, v_to, interval '1 day') g where extract(dow from g)::int = any (v_days)
    and not exists (select 1 from schedule_items s where s.employee_id = v_emp and s.job_id = v_job and s.work_date = g::date and s.task = v_task);
  get diagnostics v_added = row_count;
  if v_added > 0 then perform _notify(v_emp, 'You''re scheduled', (select name from jobs where id = v_job) || ': ' || case when v_added = 1 then to_char(v_from, 'Dy Mon FMDD') else v_added || ' days from ' || to_char(v_from, 'Mon FMDD') || ' to ' || to_char(v_to, 'Mon FMDD') end || '.', '/field'); end if;
  return jsonb_build_object('added', v_added, 'skipped', v_all - v_added, 'busy', v_busy);
end $$;

-- Remove one scheduled day, or that day and the rest of its series (days already done stay).
create function public.schedule_remove(p_item uuid, p_rest boolean default false) returns int language plpgsql security definer set search_path = public as $$
declare s schedule_items; n int;
begin
  perform _need('owner','pm','scheduler');
  select * into s from schedule_items where id = p_item and company_id = my_company();
  if not found then raise exception 'That scheduled day wasn''t found.'; end if;
  if coalesce(p_rest, false) and s.series_id is not null then delete from schedule_items where series_id = s.series_id and company_id = s.company_id and work_date >= s.work_date and (not done or id = s.id);
  else delete from schedule_items where id = s.id; end if;
  get diagnostics n = row_count;
  return n;
end $$;

revoke execute on function public.schedule_repeat(jsonb), public.schedule_remove(uuid, boolean) from public, anon;
grant execute on function public.schedule_repeat(jsonb), public.schedule_remove(uuid, boolean) to authenticated, service_role;
