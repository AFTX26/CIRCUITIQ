-- Core: companies, people and roles, invitations, notifications, the activity log, cost codes.
-- Every table carries company_id; row-level security scopes every read and write to the signed-in person's company
-- and role. Business rules that must not be skipped live in security definer functions, not in the browser.
create extension if not exists pgcrypto;

create table public.platform (
  id boolean primary key default true check (id),
  open_signup boolean not null default false           -- false: only the first company can sign itself up
);
insert into public.platform default values;
alter table public.platform enable row level security;

create table public.companies (
  id uuid primary key default gen_random_uuid(),
  name text not null check (length(trim(name)) > 0),
  phone text not null default '', email text not null default '', address text not null default '',
  license_no text not null default '',
  timezone text not null default 'America/Chicago',
  -- crew work orders and pay
  sqft_definition text not null default 'Everything under the roofline: living area, garage, covered porches and covered patios.',
  response_window_hours int not null default 48 check (response_window_hours between 1 and 720),
  holdback_pct numeric(5,2) not null default 0 check (holdback_pct between 0 and 50),
  require_photos_on_complete boolean not null default false,
  pay_cycle text not null default 'weekly' check (pay_cycle in ('weekly','biweekly','semimonthly','monthly')),
  -- subcontractor compliance
  require_w9 boolean not null default true,
  require_agreement boolean not null default true,
  require_coi boolean not null default true,
  require_licenses boolean not null default true,
  reminder_days int not null default 30 check (reminder_days between 1 and 120),
  ten99_threshold numeric(10,2) not null default 2000,
  agreement_text text not null default '',
  waiver_text text not null default '',
  -- sales
  proposal_terms text not null default '',
  default_labor_rate numeric(8,2) not null default 0,
  default_burden_pct numeric(5,2) not null default 0,
  default_overhead_pct numeric(5,2) not null default 0,
  default_profit_pct numeric(5,2) not null default 0,
  default_tax_pct numeric(5,3) not null default 0,
  created_at timestamptz not null default now()
);

create table public.profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  company_id uuid not null references public.companies(id),
  role text not null check (role in ('owner','estimator','pm','scheduler','accounting','employee','crew_lead')),
  full_name text not null default '',
  email text not null default '',
  phone text not null default '',
  crew_id uuid,                                           -- set for crew leads (foreign key added with crews)
  hourly_cost numeric(8,2) not null default 0,            -- loaded hourly cost, for job costing of in-house labor
  active boolean not null default true,
  created_at timestamptz not null default now()
);
create index profiles_company on public.profiles (company_id);

-- Who is asking. security definer so the policies below can read profiles without recursing into profiles' own policy.
create function public.my_company() returns uuid language sql stable security definer set search_path = public as
$$ select company_id from profiles where id = auth.uid() and active $$;
create function public.my_role() returns text language sql stable security definer set search_path = public as
$$ select role from profiles where id = auth.uid() and active $$;
create function public.my_crew() returns uuid language sql stable security definer set search_path = public as
$$ select crew_id from profiles where id = auth.uid() and active and role = 'crew_lead' $$;
create function public.my_name() returns text language sql stable security definer set search_path = public as
$$ select coalesce(nullif(full_name, ''), email) from profiles where id = auth.uid() $$;
create function public.has_role(variadic roles text[]) returns boolean language sql stable security definer set search_path = public as
$$ select coalesce((select role = any(roles) from profiles where id = auth.uid() and active), false) $$;
-- Raises unless the caller holds one of the roles; used at the top of every office function.
create function public._need(variadic roles text[]) returns void language plpgsql stable security definer set search_path = public as $$
begin
  if not has_role(variadic roles) then raise exception 'You don''t have permission to do that.' using errcode = '42501'; end if;
end $$;

-- Migration-time helper: turn on row-level security for a table and add the standard company + role policies.
-- read_roles may read; write_roles (null = nobody, writes go through functions) may insert, update and delete.
create function public._mk_policies(t regclass, read_roles text[], write_roles text[]) returns void language plpgsql as $$
begin
  execute format('alter table %s enable row level security', t);
  execute format('create policy office_read on %s for select to authenticated using (company_id = (select my_company()) and (select my_role()) = any(%L))', t, read_roles);
  if write_roles is not null then
    execute format('create policy office_insert on %s for insert to authenticated with check (company_id = (select my_company()) and (select my_role()) = any(%L))', t, write_roles);
    execute format('create policy office_update on %s for update to authenticated using (company_id = (select my_company()) and (select my_role()) = any(%L)) with check (company_id = (select my_company()))', t, write_roles);
    execute format('create policy office_delete on %s for delete to authenticated using (company_id = (select my_company()) and (select my_role()) = any(%L))', t, write_roles);
  end if;
end $$;

alter table public.companies enable row level security;
create policy own_company on public.companies for select to authenticated using (id = (select my_company()));
create policy owner_update on public.companies for update to authenticated
  using (id = (select my_company()) and (select my_role()) = 'owner') with check (id = (select my_company()));

alter table public.profiles enable row level security;
-- Office staff see everyone in the company; field employees and crew leads see only themselves.
create policy read_profiles on public.profiles for select to authenticated
  using (id = auth.uid() or (company_id = (select my_company()) and (select my_role()) in ('owner','estimator','pm','scheduler','accounting')));
create policy owner_update_profiles on public.profiles for update to authenticated
  using (company_id = (select my_company()) and (select my_role()) = 'owner') with check (company_id = (select my_company()));

-- A company always keeps at least one active owner.
create function public._keep_an_owner() returns trigger language plpgsql security definer set search_path = public as $$
begin
  if old.role = 'owner' and old.active and (new.role <> 'owner' or not new.active)
     and not exists (select 1 from profiles where company_id = old.company_id and role = 'owner' and active and id <> old.id) then
    raise exception 'A company needs at least one active owner.';
  end if;
  return new;
end $$;
create trigger keep_an_owner before update on public.profiles for each row execute function public._keep_an_owner();

create function public.profile_update_self(p_name text, p_phone text) returns void language plpgsql security definer set search_path = public as $$
begin
  update profiles set full_name = left(trim(coalesce(p_name, '')), 120), phone = left(trim(coalesce(p_phone, '')), 40) where id = auth.uid();
end $$;

-- Per-company running numbers (jobs, work orders, invoices...).
create table public.counters (company_id uuid not null references public.companies(id) on delete cascade, key text not null, value int not null default 0, primary key (company_id, key));
alter table public.counters enable row level security;
create function public._next_no(p_company uuid, p_key text) returns int language plpgsql security definer set search_path = public as $$
declare v int;
begin
  insert into counters (company_id, key, value) values (p_company, p_key, 1)
  on conflict (company_id, key) do update set value = counters.value + 1 returning value into v;
  return v;
end $$;

-- ---------- notifications ----------
create table public.notifications (
  id bigint generated always as identity primary key,
  company_id uuid not null references public.companies(id) on delete cascade,
  user_id uuid not null references public.profiles(id) on delete cascade,
  title text not null, body text not null default '', link text not null default '',
  read_at timestamptz, emailed_at timestamptz, texted_at timestamptz,
  created_at timestamptz not null default now()
);
create index notifications_user on public.notifications (user_id, created_at desc);
alter table public.notifications enable row level security;
create policy own_read on public.notifications for select to authenticated using (user_id = auth.uid());
create policy own_update on public.notifications for update to authenticated using (user_id = auth.uid()) with check (user_id = auth.uid());

create function public._notify(p_user uuid, p_title text, p_body text, p_link text) returns void language sql security definer set search_path = public as $$
  insert into notifications (company_id, user_id, title, body, link)
  select company_id, id, p_title, coalesce(p_body, ''), coalesce(p_link, '') from profiles where id = p_user and active;
$$;
create function public._notify_roles(p_company uuid, p_roles text[], p_title text, p_body text, p_link text) returns void language sql security definer set search_path = public as $$
  insert into notifications (company_id, user_id, title, body, link)
  select company_id, id, p_title, coalesce(p_body, ''), coalesce(p_link, '') from profiles
  where company_id = p_company and active and role = any(p_roles) and id is distinct from auth.uid();
$$;

-- ---------- activity log ----------
create table public.activity (
  id bigint generated always as identity primary key,
  company_id uuid not null references public.companies(id) on delete cascade,
  entity text not null, entity_id uuid not null,
  action text not null, detail jsonb not null default '{}',
  actor_id uuid, actor_name text not null default '',
  at timestamptz not null default now()
);
create index activity_entity on public.activity (entity, entity_id, at desc);
alter table public.activity enable row level security;
-- Work order history carries crew pay, so the estimator doesn't read it.
create policy office_read on public.activity for select to authenticated
  using (company_id = (select my_company()) and (select my_role()) in ('owner','estimator','pm','scheduler','accounting')
         and (entity <> 'work_order' or (select my_role()) <> 'estimator'));
create function public._log(p_company uuid, p_entity text, p_id uuid, p_action text, p_detail jsonb default '{}') returns void language sql security definer set search_path = public as $$
  insert into activity (company_id, entity, entity_id, action, detail, actor_id, actor_name)
  values (p_company, p_entity, p_id, p_action, coalesce(p_detail, '{}'), auth.uid(), coalesce(my_name(), 'System'));
$$;
create function public.note_add(p_entity text, p_id uuid, p_text text) returns void language plpgsql security definer set search_path = public as $$
begin
  perform _need('owner','estimator','pm','scheduler','accounting');
  if p_entity not in ('lead','customer','job','crew','estimate') then raise exception 'Notes aren''t kept on that.'; end if;
  if length(trim(coalesce(p_text, ''))) = 0 then raise exception 'Write a note first.'; end if;
  perform _log(my_company(), p_entity, p_id, 'note', jsonb_build_object('text', left(trim(p_text), 4000)));
end $$;

-- ---------- cost codes ----------
create table public.cost_codes (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null default public.my_company() references public.companies(id) on delete cascade,
  code text not null, name text not null,
  kind text not null default 'other' check (kind in ('labor','material','sub','other')),
  active boolean not null default true,
  unique (company_id, code)
);
select public._mk_policies('public.cost_codes', '{owner,estimator,pm,scheduler,accounting,employee}', '{owner}');

-- ---------- invitations ----------
-- The owner invites a person by email with a role. When that person signs up with the same (confirmed) email, they
-- join the company with that role. Nobody picks their own company or role.
create table public.invites (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null default public.my_company() references public.companies(id) on delete cascade,
  email text not null check (email = lower(email) and position('@' in email) > 1),
  role text not null check (role in ('owner','estimator','pm','scheduler','accounting','employee','crew_lead')),
  full_name text not null default '',
  crew_id uuid,
  hourly_cost numeric(8,2) not null default 0,
  invited_by uuid default auth.uid(),
  created_at timestamptz not null default now(),
  accepted_at timestamptz,
  check (role <> 'crew_lead' or crew_id is not null)
);
create unique index invites_open_email on public.invites (email) where accepted_at is null;
select public._mk_policies('public.invites', '{owner}', '{owner}');

-- Does the signed-in person have an invitation waiting? (shown on the first screen after sign-up)
create function public.invite_waiting() returns jsonb language sql stable security definer set search_path = public as $$
  select jsonb_build_object('company', c.name, 'role', i.role)
  from invites i join companies c on c.id = i.company_id
  where i.accepted_at is null and i.email = lower(auth.jwt()->>'email') limit 1
$$;

create function public.invite_accept() returns uuid language plpgsql security definer set search_path = public as $$
declare i invites; v_email text := lower(auth.jwt()->>'email');
begin
  if auth.uid() is null then raise exception 'Sign in first.'; end if;
  if exists (select 1 from profiles where id = auth.uid()) then raise exception 'You already belong to a company.'; end if;
  if not exists (select 1 from auth.users where id = auth.uid() and email_confirmed_at is not null and lower(email) = v_email) then
    raise exception 'Confirm your email address first (check your inbox for the link).';
  end if;
  select * into i from invites where email = v_email and accepted_at is null for update;
  if not found then raise exception 'No invitation is waiting for %.', v_email; end if;
  insert into profiles (id, company_id, role, full_name, email, crew_id, hourly_cost)
  values (auth.uid(), i.company_id, i.role, i.full_name, v_email, case when i.role = 'crew_lead' then i.crew_id end, i.hourly_cost);
  update invites set accepted_at = now() where id = i.id;
  perform _log(i.company_id, 'profile', auth.uid(), 'joined', jsonb_build_object('role', i.role));
  return i.company_id;
end $$;
