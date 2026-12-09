-- 0060: one login, several companies. A person's profile is the company they are working in right now; their place
-- in each other company is parked in memberships and swapped in when they switch. Office roles only: a crew lead or
-- field employee belongs to one company.

create table public.memberships (
  user_id uuid not null references auth.users(id) on delete cascade,
  company_id uuid not null references public.companies(id) on delete cascade,
  role text not null check (role in ('owner','estimator','pm','scheduler','accounting')),
  full_name text not null default '', phone text not null default '', hourly_cost numeric(8,2) not null default 0,
  active boolean not null default true, notify_email boolean not null default true, notify_sms boolean not null default false,
  created_at timestamptz not null default now(),
  primary key (user_id, company_id)
);
create index memberships_company on public.memberships (company_id);
alter table public.memberships enable row level security;   -- reached only through the functions below
revoke all on public.memberships from anon, authenticated;

-- An owner who has switched to another company still counts as this company's owner.
create or replace function public._keep_an_owner() returns trigger language plpgsql security definer set search_path = public as $$
begin
  if current_setting('ciq.switching', true) = '1' then return new; end if;
  if old.role = 'owner' and old.active and (new.role <> 'owner' or not new.active)
     and not exists (select 1 from profiles where company_id = old.company_id and role = 'owner' and active and id <> old.id)
     and not exists (select 1 from memberships where company_id = old.company_id and role = 'owner' and active) then
    raise exception 'A company needs at least one active owner.';
  end if;
  return new;
end $$;

-- Notifications reach people who are away in another company too, filed under the company they are about.
create or replace function public._notify_roles(p_company uuid, p_roles text[], p_title text, p_body text, p_link text) returns void language sql security definer set search_path = public as $$
  insert into notifications (company_id, user_id, title, body, link)
  select company_id, id, p_title, coalesce(p_body, ''), coalesce(p_link, '') from profiles
  where company_id = p_company and active and role = any(p_roles) and id is distinct from auth.uid()
  union all
  select company_id, user_id, p_title, coalesce(p_body, ''), coalesce(p_link, '') from memberships
  where company_id = p_company and active and role = any(p_roles) and user_id is distinct from auth.uid();
$$;
create or replace function public._notify(p_user uuid, p_title text, p_body text, p_link text) returns void language sql security definer set search_path = public as $$
  insert into notifications (company_id, user_id, title, body, link)
  select case when exists (select 1 from memberships m where m.user_id = p_user and m.company_id = my_company() and m.active) then my_company() else p.company_id end,
    p.id, p_title, coalesce(p_body, ''), coalesce(p_link, '') from profiles p where p.id = p_user and p.active;
$$;
-- A person sees the notifications of the company they are in; the others wait until they switch.
drop policy own_read on public.notifications;
create policy own_read on public.notifications for select to authenticated using (user_id = auth.uid() and company_id = (select my_company()));

create function public._company_starter(v uuid) returns void language sql security definer set search_path = public as $$
  insert into lead_stages (company_id, name, position, color, is_won, is_lost) values
    (v, 'New lead', 0, '#5A667B', false, false), (v, 'Contacted', 1, '#1F6FEB', false, false), (v, 'Estimating', 2, '#6D4AD1', false, false),
    (v, 'Proposal sent', 3, '#B45309', false, false), (v, 'Won', 4, '#16803C', true, false), (v, 'Lost', 5, '#B42318', false, true);
  insert into cost_codes (company_id, code, name, kind) values
    (v, '100', 'Rough-in crew', 'sub'), (v, '110', 'Rough-in material', 'material'), (v, '120', 'Rough-in in-house labor', 'labor'),
    (v, '200', 'Trim crew', 'sub'), (v, '210', 'Trim material', 'material'), (v, '220', 'Trim in-house labor', 'labor'),
    (v, '300', 'Service and panel', 'material'), (v, '400', 'Permits and inspections', 'other'), (v, '900', 'Other', 'other');
  insert into checklist_templates (company_id, phase, items) values
    (v, 'rough', array['Boxes set to plan and at height', 'Home runs pulled and labeled', 'Panel and service made up', 'Nail plates installed', 'Site cleaned up', 'Ready for rough inspection']),
    (v, 'trim', array['Devices and plates installed', 'Fixtures and fans hung', 'Panel labeled', 'All circuits tested', 'Site cleaned up', 'Ready for final inspection']);
$$;

-- The companies this person belongs to, how many unread notifications wait in each, and any invitation waiting.
create function public.my_companies() returns jsonb language sql stable security definer set search_path = public as $$
  select jsonb_build_object(
    'companies', (select coalesce(jsonb_agg(jsonb_build_object('id', x.company_id, 'name', c.name, 'role', x.role, 'current', x.cur, 'active', x.active,
        'unread', (select count(*) from notifications n where n.user_id = auth.uid() and n.company_id = x.company_id and n.read_at is null)) order by x.cur desc, c.name), '[]')
      from (select company_id, role, active, true as cur from profiles where id = auth.uid() union all select company_id, role, active, false from memberships where user_id = auth.uid()) x join companies c on c.id = x.company_id),
    'invite', (select jsonb_build_object('company', c.name, 'role', i.role) from invites i join companies c on c.id = i.company_id
      where i.accepted_at is null and i.email = lower(auth.jwt()->>'email') and exists (select 1 from profiles where id = auth.uid()) limit 1))
$$;

create function public.company_switch(p_company uuid) returns void language plpgsql security definer set search_path = public as $$
declare p profiles; m memberships;
begin
  select * into p from profiles where id = auth.uid() for update;
  if not found then raise exception 'Sign in first.'; end if;
  if p.company_id = p_company then return; end if;
  select * into m from memberships where user_id = auth.uid() and company_id = p_company for update;
  if not found then raise exception 'You don''t belong to that company.'; end if;
  if not m.active then raise exception 'Your login for that company is turned off. Ask its owner.'; end if;
  if p.role in ('employee','crew_lead') then raise exception 'Field logins belong to one company.'; end if;
  if exists (select 1 from time_entries where employee_id = auth.uid() and clock_out is null) then raise exception 'Clock out before switching companies.'; end if;
  perform set_config('ciq.switching', '1', true); perform set_config('ciq.no_audit', '1', true);
  delete from memberships where user_id = auth.uid() and company_id = p_company;
  insert into memberships (user_id, company_id, role, full_name, phone, hourly_cost, active, notify_email, notify_sms)
  values (p.id, p.company_id, p.role, p.full_name, p.phone, p.hourly_cost, p.active, p.notify_email, p.notify_sms);
  update profiles set company_id = m.company_id, role = m.role, full_name = coalesce(nullif(m.full_name, ''), p.full_name), phone = coalesce(nullif(m.phone, ''), p.phone), hourly_cost = m.hourly_cost, crew_id = null,
    active = true, notify_email = m.notify_email, notify_sms = m.notify_sms where id = p.id;
  perform set_config('ciq.switching', '', true); perform set_config('ciq.no_audit', '', true);
end $$;

-- An owner starts another company and stays where they are until they switch to it.
create function public.company_create(p_name text) returns uuid language plpgsql security definer set search_path = public as $$
declare p profiles; v uuid;
begin
  select * into p from profiles where id = auth.uid() and active;
  if not found or p.role <> 'owner' then raise exception 'Only an owner can start another company.'; end if;
  if length(trim(coalesce(p_name, ''))) < 2 then raise exception 'Enter the company''s name.'; end if;
  if (select count(*) from memberships where user_id = auth.uid()) >= 20 then raise exception 'That is the most companies one login can hold.'; end if;
  insert into companies (name, email) values (left(trim(p_name), 120), p.email) returning id into v;
  insert into memberships (user_id, company_id, role, full_name, phone) values (p.id, v, 'owner', p.full_name, p.phone);
  perform _company_starter(v);
  return v;
end $$;

-- Accepting an invitation: a new person joins; someone who already works in a company gets a second one to switch to.
create or replace function public.invite_accept() returns uuid language plpgsql security definer set search_path = public as $$
declare i invites; p profiles; v_email text := lower(auth.jwt()->>'email');
begin
  if auth.uid() is null then raise exception 'Sign in first.'; end if;
  if not exists (select 1 from auth.users where id = auth.uid() and email_confirmed_at is not null and lower(email) = v_email) then
    raise exception 'Confirm your email address first (check your inbox for the link).';
  end if;
  select * into i from invites where email = v_email and accepted_at is null order by created_at for update;
  if not found then raise exception 'No invitation is waiting for %.', v_email; end if;
  select * into p from profiles where id = auth.uid();
  if p.id is not null then
    if p.company_id = i.company_id or exists (select 1 from memberships where user_id = auth.uid() and company_id = i.company_id) then update invites set accepted_at = now() where id = i.id; return i.company_id; end if;
    if i.role in ('employee','crew_lead') or p.role in ('employee','crew_lead') then raise exception 'A field login belongs to one company. Ask % to invite a different email address.', (select name from companies where id = i.company_id); end if;
    insert into memberships (user_id, company_id, role, full_name, phone, hourly_cost) values (auth.uid(), i.company_id, i.role, coalesce(nullif(i.full_name, ''), p.full_name), p.phone, i.hourly_cost);
  else
    insert into profiles (id, company_id, role, full_name, email, crew_id, hourly_cost)
    values (auth.uid(), i.company_id, i.role, i.full_name, v_email, case when i.role = 'crew_lead' then i.crew_id end, i.hourly_cost);
  end if;
  update invites set accepted_at = now() where id = i.id;
  perform _log(i.company_id, 'profile', auth.uid(), 'joined', jsonb_build_object('role', i.role));
  return i.company_id;
end $$;

-- People of this company who are working in another one right now. The owner can turn their login here off or on.
create function public.company_away() returns jsonb language plpgsql stable security definer set search_path = public as $$
begin
  perform _need('owner');
  return (select coalesce(jsonb_agg(jsonb_build_object('user_id', m.user_id, 'full_name', coalesce(nullif(m.full_name, ''), p.full_name), 'email', p.email, 'role', m.role, 'active', m.active) order by m.full_name), '[]')
    from memberships m join profiles p on p.id = m.user_id where m.company_id = my_company());
end $$;
create function public.company_away_set(p_user uuid, p_active boolean) returns void language plpgsql security definer set search_path = public as $$
declare m memberships;
begin
  perform _need('owner');
  select * into m from memberships where user_id = p_user and company_id = my_company() for update;
  if not found then raise exception 'That person isn''t away from this company.'; end if;
  if not p_active and m.role = 'owner' and m.active and not exists (select 1 from profiles where company_id = m.company_id and role = 'owner' and active)
    and not exists (select 1 from memberships where company_id = m.company_id and role = 'owner' and active and user_id <> p_user) then raise exception 'A company needs at least one active owner.'; end if;
  update memberships set active = coalesce(p_active, false) where user_id = p_user and company_id = m.company_id;
end $$;

create or replace function public.company_bootstrap(p_company text, p_name text) returns uuid language plpgsql security definer set search_path = public as $$
declare v uuid; v_email text := lower(auth.jwt()->>'email');
begin
  if auth.uid() is null then raise exception 'Sign in first.'; end if;
  if exists (select 1 from profiles where id = auth.uid()) then raise exception 'You already belong to a company.'; end if;
  if exists (select 1 from invites where email = v_email and accepted_at is null) then raise exception 'You have an invitation waiting. Accept it instead.'; end if;
  perform 1 from platform for update;
  if exists (select 1 from companies) and not (select open_signup from platform) then
    raise exception 'New accounts are by invitation. Ask your company''s owner to invite %.', v_email;
  end if;
  if length(trim(coalesce(p_company, ''))) = 0 then raise exception 'Enter your company name.'; end if;
  insert into companies (name, email) values (trim(p_company), v_email) returning id into v;
  insert into profiles (id, company_id, role, full_name, email) values (auth.uid(), v, 'owner', trim(coalesce(p_name, '')), v_email);
  perform _company_starter(v);
  return v;
end $$;

revoke execute on function public._company_starter(uuid), public.my_companies(), public.company_switch(uuid), public.company_create(text), public.company_away(), public.company_away_set(uuid, boolean) from public, anon, authenticated;
grant execute on function public.my_companies(), public.company_switch(uuid), public.company_create(text), public.company_away(), public.company_away_set(uuid, boolean) to authenticated, service_role;
