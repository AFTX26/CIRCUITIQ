-- Crew pay by house size. The company keeps one table of rates per square foot under roof, by bracket, for rough-in
-- and for trim; the bracket a house falls in sets the rate for the whole house. A crew with its own rate (Crews,
-- Rates) is paid that instead. The table can change over time: rows carry the date they take effect, and the
-- latest set in force on the day a work order is priced is the one used.
create table public.crew_rate_tiers (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null default public.my_company() references public.companies(id) on delete cascade,
  phase text not null check (phase in ('rough','trim')),
  over_sqft numeric(10,2) not null default 0 check (over_sqft >= 0),      -- the bracket covers houses larger than this (0 = from the first square foot)
  rate_per_sqft numeric(8,4) not null check (rate_per_sqft > 0),
  effective_on date not null default current_date,
  created_at timestamptz not null default now(),
  unique (company_id, phase, effective_on, over_sqft)
);
alter table public.crew_rate_tiers enable row level security;
create policy read on public.crew_rate_tiers for select to authenticated using (company_id = (select my_company()) and (select my_role()) in ('owner','pm','accounting'));
create policy ins on public.crew_rate_tiers for insert to authenticated with check (company_id = (select my_company()) and (select my_role()) = 'owner');
create policy upd on public.crew_rate_tiers for update to authenticated using (company_id = (select my_company()) and (select my_role()) = 'owner') with check (company_id = (select my_company()));
create policy del on public.crew_rate_tiers for delete to authenticated using (company_id = (select my_company()) and (select my_role()) = 'owner');

insert into public.crew_rate_tiers (company_id, phase, over_sqft, rate_per_sqft, effective_on)
select c.id, x.phase, x.over_sqft, x.rate, date '2026-01-01' from public.companies c,
  (values ('rough', 0, 1.05), ('rough', 2500, 0.95), ('rough', 5000, 0.80), ('trim', 0, 0.95), ('trim', 2500, 0.85), ('trim', 5000, 0.75)) x(phase, over_sqft, rate);

-- A new company starts with the same table, to edit.
create function public._company_tiers() returns trigger language plpgsql security definer set search_path = public as $$
begin
  insert into crew_rate_tiers (company_id, phase, over_sqft, rate_per_sqft, effective_on)
  select new.id, x.phase, x.over_sqft, x.rate, current_date from
    (values ('rough', 0, 1.05), ('rough', 2500, 0.95), ('rough', 5000, 0.80), ('trim', 0, 0.95), ('trim', 2500, 0.85), ('trim', 5000, 0.75)) x(phase, over_sqft, rate);
  return null;
end $$;
create trigger company_tiers after insert on public.companies for each row execute function public._company_tiers();

-- The company rate for a house of this size on a day.
create function public._tier_rate(p_company uuid, p_phase text, p_sqft numeric, p_on date) returns numeric language sql stable security definer set search_path = public as $$
  select rate_per_sqft from crew_rate_tiers t
  where company_id = p_company and phase = p_phase and (over_sqft = 0 or over_sqft < p_sqft)
    and effective_on = (select max(effective_on) from crew_rate_tiers where company_id = p_company and phase = p_phase and effective_on <= p_on)
  order by over_sqft desc limit 1
$$;

-- A crew's own rate if it has one; otherwise the company table says there is a rate (the work order's size picks
-- the bracket, in the trigger below).
create or replace function public._crew_rate_for(p_crew uuid, p_phase text, p_customer uuid, p_plan text, p_on date) returns numeric
language sql stable security definer set search_path = public as $$
  select coalesce((select rate_per_sqft from crew_rates
    where crew_id = p_crew and phase = p_phase and effective_on <= p_on
      and (customer_id is null or customer_id = p_customer)
      and (plan_name is null or plan_name = '' or lower(plan_name) = lower(coalesce(p_plan, '')))
    order by (customer_id is not null)::int + (coalesce(plan_name, '') <> '')::int desc, effective_on desc, created_at desc limit 1),
    (select _tier_rate(c.company_id, p_phase, 0, p_on) from crews c where c.id = p_crew))
$$;

-- A work order for a crew without its own rate is priced from the company table at the house's size: when it is
-- created, when it goes to another crew, and when the square footage is revised.
create function public._wo_tier_rate() returns trigger language plpgsql security definer set search_path = public as $$
declare j jobs; v numeric;
begin
  select * into j from jobs where id = new.job_id;
  if exists (select 1 from crew_rates where crew_id = new.crew_id and phase = new.phase and effective_on <= current_date
      and (customer_id is null or customer_id = j.customer_id) and (plan_name is null or plan_name = '' or lower(plan_name) = lower(coalesce(j.plan_name, '')))) then
    return new;
  end if;
  v := _tier_rate(new.company_id, new.phase, new.sqft, current_date);
  if v is null then return new; end if;
  new.rate := v;
  if tg_op = 'INSERT' then
    new.base_amount := round(new.sqft * v, 2); new.total_amount := new.base_amount; new.holdback_amount := round(new.base_amount * new.holdback_pct / 100, 2);
  end if;
  return new;
end $$;
create trigger wo_tier_rate before insert or update of sqft, crew_id on public.work_orders for each row execute function public._wo_tier_rate();

revoke execute on function public._tier_rate(uuid, text, numeric, date), public._wo_tier_rate(), public._company_tiers() from public, anon, authenticated;
revoke all on public.crew_rate_tiers from anon;
