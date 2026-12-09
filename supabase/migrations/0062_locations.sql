-- 0062: where the clocked-in employees are. Off until the owner turns it on. While it is on, the field app sends
-- the phone's position every few minutes, only while the person is clocked in and has the app open. One position
-- per person is kept (the latest), and it is erased when they clock out. No history is stored.

alter table public.companies add column share_locations boolean not null default false;

create table public.user_locations (
  user_id uuid primary key references auth.users(id) on delete cascade,
  company_id uuid not null references public.companies(id) on delete cascade,
  lat double precision not null check (lat between -90 and 90), lng double precision not null check (lng between -180 and 180),
  accuracy_m int, at timestamptz not null default now()
);
create index user_locations_company on public.user_locations (company_id);
alter table public.user_locations enable row level security;   -- reached only through the functions below
revoke all on public.user_locations from anon, authenticated;

create function public._location_clear() returns trigger language plpgsql security definer set search_path = public as $$
begin
  if tg_op = 'DELETE' then delete from user_locations where user_id = old.employee_id; return old; end if;
  if new.clock_out is not null then delete from user_locations where user_id = new.employee_id; end if;
  return new;
end $$;
create trigger location_clear after update of clock_out or delete on public.time_entries for each row execute function public._location_clear();
-- Turning the setting off erases what was kept.
create function public._location_off() returns trigger language plpgsql security definer set search_path = public as $$
begin
  if not new.share_locations then delete from user_locations where company_id = new.id; end if;
  return new;
end $$;
create trigger location_off after update of share_locations on public.companies for each row execute function public._location_off();

-- From the field app. Says false (and keeps nothing) when sharing is off or the person isn't clocked in.
create function public.location_ping(p_lat double precision, p_lng double precision, p_accuracy double precision default null) returns boolean language plpgsql security definer set search_path = public as $$
declare co uuid := my_company();
begin
  if co is null or p_lat is null or p_lng is null or p_lat not between -90 and 90 or p_lng not between -180 and 180 then return false; end if;
  if not (select share_locations from companies where id = co) then return false; end if;
  if not exists (select 1 from time_entries where employee_id = auth.uid() and company_id = co and clock_out is null) then return false; end if;
  insert into user_locations (user_id, company_id, lat, lng, accuracy_m, at) values (auth.uid(), co, p_lat, p_lng, least(greatest(round(p_accuracy)::int, 0), 100000), now())
  on conflict (user_id) do update set company_id = excluded.company_id, lat = excluded.lat, lng = excluded.lng, accuracy_m = excluded.accuracy_m, at = now();
  return true;
end $$;

-- Everyone clocked in right now: their job, and their latest position (or, without one, where they clocked in).
create function public.locations_live() returns jsonb language plpgsql stable security definer set search_path = public as $$
declare co uuid := my_company();
begin
  perform _need('owner','pm','scheduler');
  return jsonb_build_object('sharing', (select share_locations from companies where id = co),
    'people', (select coalesce(jsonb_agg(jsonb_build_object('user_id', p.id, 'name', coalesce(nullif(p.full_name, ''), p.email), 'phone', p.phone, 'clock_in', e.clock_in, 'phase', e.phase,
        'job_id', j.id, 'job', 'J-' || j.number || ' ' || j.name, 'address', concat_ws(', ', nullif(j.address, ''), nullif(j.city, '')),
        'lat', coalesce(u.lat, e.lat_in), 'lng', coalesce(u.lng, e.lng_in), 'accuracy_m', u.accuracy_m,
        'source', case when u.user_id is not null then 'live' when e.lat_in is not null then 'clock_in' end, 'at', coalesce(u.at, e.clock_in)) order by p.full_name), '[]')
      from time_entries e join profiles p on p.id = e.employee_id join jobs j on j.id = e.job_id left join user_locations u on u.user_id = e.employee_id and u.company_id = co
      where e.company_id = co and e.clock_out is null));
end $$;

revoke execute on function public._location_clear(), public._location_off(), public.location_ping(double precision, double precision, double precision), public.locations_live() from public, anon, authenticated;
grant execute on function public.location_ping(double precision, double precision, double precision), public.locations_live() to authenticated, service_role;
