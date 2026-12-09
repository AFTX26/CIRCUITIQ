-- 0059: the time clock keeps working with no signal. The phone records the tap and sends it when it is back online,
-- with the time of the tap. The server takes that time only if it is in the last three days and not in the future.

alter table public.time_entries add column sent_late boolean not null default false;

drop function public.clock_in(uuid, text, uuid, double precision, double precision);
drop function public.clock_out(text, double precision, double precision);

create function public._clock_at(p_at timestamptz) returns timestamptz language plpgsql stable set search_path = public as $$
begin
  if p_at is null then return now(); end if;
  if p_at > now() + interval '2 minutes' then raise exception 'That time is in the future. Check the clock on your phone.'; end if;
  if p_at < now() - interval '72 hours' then raise exception 'That was more than three days ago. Give the office your hours.'; end if;
  return least(p_at, now());
end $$;

create function public.clock_in(p_job uuid, p_phase text, p_cost_code uuid default null, p_lat double precision default null, p_lng double precision default null, p_at timestamptz default null) returns uuid
language plpgsql security definer set search_path = public as $$
declare v uuid; v_at timestamptz := _clock_at(p_at);
begin
  perform _need('employee','owner','pm');
  if exists (select 1 from time_entries where employee_id = auth.uid() and clock_out is null) then raise exception 'You''re already clocked in. Clock out first.'; end if;
  if exists (select 1 from time_entries where employee_id = auth.uid() and clock_out > v_at) then raise exception 'You have time recorded after that already.'; end if;
  if not exists (select 1 from jobs where id = p_job and company_id = my_company() and status not in ('closed','canceled')) then raise exception 'Pick an open job.'; end if;
  insert into time_entries (company_id, employee_id, job_id, phase, cost_code_id, lat_in, lng_in, clock_in, sent_late)
  values (my_company(), auth.uid(), p_job, coalesce(nullif(p_phase, ''), 'rough'), p_cost_code, p_lat, p_lng, v_at, v_at < now() - interval '5 minutes') returning id into v;
  return v;
end $$;
create function public.clock_out(p_note text default '', p_lat double precision default null, p_lng double precision default null, p_at timestamptz default null) returns uuid
language plpgsql security definer set search_path = public as $$
declare v uuid; v_at timestamptz := _clock_at(p_at);
begin
  if exists (select 1 from time_entries where employee_id = auth.uid() and clock_out is null and clock_in >= v_at) then raise exception 'That is before you clocked in.'; end if;
  update time_entries set clock_out = v_at, lat_out = p_lat, lng_out = p_lng, note = left(trim(coalesce(p_note, '')), 500), sent_late = sent_late or v_at < now() - interval '5 minutes'
  where employee_id = auth.uid() and clock_out is null returning id into v;
  if v is null then raise exception 'You''re not clocked in.'; end if;
  return v;
end $$;
revoke execute on function public._clock_at(timestamptz), public.clock_in(uuid, text, uuid, double precision, double precision, timestamptz), public.clock_out(text, double precision, double precision, timestamptz) from public, anon, authenticated;
grant execute on function public.clock_in(uuid, text, uuid, double precision, double precision, timestamptz), public.clock_out(text, double precision, double precision, timestamptz) to authenticated, service_role;
