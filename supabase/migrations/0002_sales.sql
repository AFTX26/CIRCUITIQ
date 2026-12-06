-- Sales: customers, the lead pipeline, assemblies, estimates with takeoff quantities, and proposals a customer
-- opens and signs from a link (no account).

create table public.customers (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null default public.my_company() references public.companies(id) on delete cascade,
  name text not null check (length(trim(name)) > 0),
  kind text not null default 'builder' check (kind in ('builder','general_contractor','property_manager','homeowner','commercial')),
  phone text not null default '', email text not null default '', address text not null default '',
  notes text not null default '',
  active boolean not null default true,
  created_at timestamptz not null default now()
);
select public._mk_policies('public.customers', '{owner,estimator,pm,scheduler,accounting}', '{owner,estimator,pm}');

create table public.contacts (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null default public.my_company() references public.companies(id) on delete cascade,
  customer_id uuid not null references public.customers(id) on delete cascade,
  name text not null, title text not null default '', phone text not null default '', email text not null default ''
);
select public._mk_policies('public.contacts', '{owner,estimator,pm,scheduler,accounting}', '{owner,estimator,pm}');

create table public.lead_stages (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null default public.my_company() references public.companies(id) on delete cascade,
  name text not null, position int not null default 0, color text not null default '#5A667B',
  is_won boolean not null default false, is_lost boolean not null default false
);
select public._mk_policies('public.lead_stages', '{owner,estimator,pm,scheduler,accounting}', '{owner}');

create table public.leads (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null default public.my_company() references public.companies(id) on delete cascade,
  customer_id uuid references public.customers(id) on delete set null,
  stage_id uuid references public.lead_stages(id) on delete set null,
  title text not null check (length(trim(title)) > 0),
  address text not null default '', city text not null default '', plan_name text not null default '',
  source text not null default '',
  est_value numeric(12,2) not null default 0,
  estimator_id uuid references public.profiles(id) on delete set null,
  next_follow_up date,
  lost_reason text not null default '',
  notes text not null default '',
  created_at timestamptz not null default now(), closed_at timestamptz
);
create index leads_company on public.leads (company_id, stage_id);
select public._mk_policies('public.leads', '{owner,estimator,pm,scheduler,accounting}', '{owner,estimator,pm}');

-- An assembly is one installed thing priced as a unit: its material cost and the labor hours to install it.
create table public.assemblies (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null default public.my_company() references public.companies(id) on delete cascade,
  name text not null check (length(trim(name)) > 0),
  category text not null default '',
  phase text not null default 'rough' check (phase in ('rough','trim','service','other')),
  unit text not null default 'ea',
  material_cost numeric(12,2) not null default 0 check (material_cost >= 0),
  labor_hours numeric(8,3) not null default 0 check (labor_hours >= 0),
  cost_code_id uuid references public.cost_codes(id) on delete set null,
  active boolean not null default true
);
select public._mk_policies('public.assemblies', '{owner,estimator,pm,scheduler,accounting}', '{owner,estimator}');

create table public.scope_library (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null default public.my_company() references public.companies(id) on delete cascade,
  kind text not null check (kind in ('inclusion','exclusion')),
  body text not null check (length(trim(body)) > 0),
  position int not null default 0
);
select public._mk_policies('public.scope_library', '{owner,estimator,pm,scheduler,accounting}', '{owner,estimator}');

create table public.estimates (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null default public.my_company() references public.companies(id) on delete cascade,
  lead_id uuid references public.leads(id) on delete set null,
  customer_id uuid references public.customers(id) on delete set null,
  job_id uuid,                                            -- set when the signed estimate becomes a job
  name text not null check (length(trim(name)) > 0),
  version int not null default 1,
  status text not null default 'draft' check (status in ('draft','sent','accepted','declined','superseded')),
  address text not null default '', city text not null default '', plan_name text not null default '',
  -- takeoff: square feet under roof, by area
  sqft_living numeric(10,2) not null default 0 check (sqft_living >= 0),
  sqft_garage numeric(10,2) not null default 0 check (sqft_garage >= 0),
  sqft_porch numeric(10,2) not null default 0 check (sqft_porch >= 0),
  sqft_patio numeric(10,2) not null default 0 check (sqft_patio >= 0),
  sqft_other numeric(10,2) not null default 0 check (sqft_other >= 0),
  sqft_under_roof numeric(10,2) generated always as (sqft_living + sqft_garage + sqft_porch + sqft_patio + sqft_other) stored,
  -- bid recap settings
  labor_rate numeric(8,2) not null default 0 check (labor_rate >= 0),
  burden_pct numeric(5,2) not null default 0 check (burden_pct between 0 and 200),
  overhead_pct numeric(5,2) not null default 0 check (overhead_pct between 0 and 200),
  profit_pct numeric(5,2) not null default 0 check (profit_pct between 0 and 200),
  tax_pct numeric(5,3) not null default 0 check (tax_pct between 0 and 25),
  permit_fee numeric(12,2) not null default 0 check (permit_fee >= 0),
  inclusions text not null default '', exclusions text not null default '', notes text not null default '',
  totals jsonb not null default '{}',
  total numeric(14,2) not null default 0,
  created_by uuid default auth.uid(),
  created_at timestamptz not null default now(), sent_at timestamptz, accepted_at timestamptz
);
create index estimates_company on public.estimates (company_id, status);
select public._mk_policies('public.estimates', '{owner,estimator,pm,accounting}', '{owner,estimator}');

create table public.estimate_lines (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null default public.my_company() references public.companies(id) on delete cascade,
  estimate_id uuid not null references public.estimates(id) on delete cascade,
  position int not null default 0,
  assembly_id uuid references public.assemblies(id) on delete set null,
  description text not null default '',
  phase text not null default 'rough' check (phase in ('rough','trim','service','other')),
  cost_code_id uuid references public.cost_codes(id) on delete set null,
  qty numeric(12,2) not null default 0 check (qty >= 0),
  unit text not null default 'ea',
  material_cost numeric(12,2) not null default 0 check (material_cost >= 0),
  labor_hours numeric(8,3) not null default 0 check (labor_hours >= 0),
  kind text not null default 'base' check (kind in ('base','alternate','allowance')),
  included boolean not null default true                  -- an alternate counts in the total only when included
);
create index estimate_lines_estimate on public.estimate_lines (estimate_id, position);
select public._mk_policies('public.estimate_lines', '{owner,estimator,pm,accounting}', '{owner,estimator}');

-- Bid recap, worked out by the database so the stored total can't drift from the lines. src/lib/estimate.js mirrors
-- this for the live preview while typing.
--   material = sum(qty x material cost)          labor = sum(qty x hours) x labor rate
--   direct   = material + sales tax on material + labor + burden on labor + permit fee
--   total    = direct + overhead on direct + profit on (direct + overhead)
create function public._estimate_totals(p_id uuid) returns jsonb language plpgsql stable security definer set search_path = public as $$
declare e estimates; m numeric; h numeric; l numeric; b numeric; tx numeric; d numeric; o numeric; p numeric; t numeric; ph jsonb;
begin
  select * into e from estimates where id = p_id;
  select coalesce(sum(round(qty * material_cost, 2)), 0), coalesce(sum(qty * labor_hours), 0) into m, h
  from estimate_lines where estimate_id = p_id and included;
  l := round(h * e.labor_rate, 2);
  b := round(l * e.burden_pct / 100, 2);
  tx := round(m * e.tax_pct / 100, 2);
  d := m + tx + l + b + e.permit_fee;
  o := round(d * e.overhead_pct / 100, 2);
  p := round((d + o) * e.profit_pct / 100, 2);
  t := d + o + p;
  select coalesce(jsonb_object_agg(phase, jsonb_build_object('material', mat, 'hours', hrs)), '{}') into ph from (
    select phase, sum(round(qty * material_cost, 2)) mat, sum(qty * labor_hours) hrs from estimate_lines where estimate_id = p_id and included group by phase) x;
  return jsonb_build_object('material', m, 'labor_hours', round(h, 2), 'labor', l, 'burden', b, 'tax', tx, 'permit', e.permit_fee,
    'direct', d, 'overhead', o, 'profit', p, 'total', t,
    'per_sqft', case when e.sqft_under_roof > 0 then round(t / e.sqft_under_roof, 2) else 0 end, 'by_phase', ph);
end $$;

create function public._estimate_refresh() returns trigger language plpgsql security definer set search_path = public as $$
declare v_id uuid := coalesce(new.estimate_id, old.estimate_id); j jsonb;
begin
  j := _estimate_totals(v_id);
  update estimates set totals = j, total = (j->>'total')::numeric where id = v_id;
  return null;
end $$;
create trigger estimate_lines_total after insert or update or delete on public.estimate_lines
  for each row execute function public._estimate_refresh();

create function public._estimate_self_refresh() returns trigger language plpgsql security definer set search_path = public as $$
declare j jsonb;
begin
  j := _estimate_totals(new.id);
  update estimates set totals = j, total = (j->>'total')::numeric where id = new.id and (totals is distinct from j);
  return null;
end $$;
create trigger estimate_settings_total after update of labor_rate, burden_pct, overhead_pct, profit_pct, tax_pct, permit_fee,
  sqft_living, sqft_garage, sqft_porch, sqft_patio, sqft_other on public.estimates
  for each row execute function public._estimate_self_refresh();

-- A sent or accepted estimate is a record of what the customer was shown: it can't be edited. Revise it instead.
create function public._estimate_lock() returns trigger language plpgsql security definer set search_path = public as $$
declare s text;
begin
  if tg_table_name = 'estimate_lines' then
    select status into s from estimates where id = coalesce(new.estimate_id, old.estimate_id);
    if s is not null and s <> 'draft' then raise exception 'This estimate was sent. Make a new version to change it.'; end if;
  elsif old.status <> 'draft' and coalesce(current_setting('app.estimate_unlock', true), '') <> '1'
     and (to_jsonb(new) - '{status,sent_at,accepted_at,job_id,totals,total,sqft_under_roof}'::text[]) is distinct from (to_jsonb(old) - '{status,sent_at,accepted_at,job_id,totals,total,sqft_under_roof}'::text[]) then
    raise exception 'This estimate was sent. Make a new version to change it.';
  end if;
  return coalesce(new, old);
end $$;
create trigger estimate_lock before update on public.estimates for each row execute function public._estimate_lock();
create trigger estimate_lines_lock before insert or update or delete on public.estimate_lines for each row execute function public._estimate_lock();

-- New draft copied from an estimate; the old one is marked superseded unless it was accepted.
create function public.estimate_revise(p_id uuid) returns uuid language plpgsql security definer set search_path = public as $$
declare e estimates; v_new uuid;
begin
  perform _need('owner','estimator');
  select * into e from estimates where id = p_id and company_id = my_company();
  if not found then raise exception 'Estimate not found.'; end if;
  insert into estimates (company_id, lead_id, customer_id, name, version, address, city, plan_name, sqft_living, sqft_garage, sqft_porch, sqft_patio, sqft_other,
    labor_rate, burden_pct, overhead_pct, profit_pct, tax_pct, permit_fee, inclusions, exclusions, notes)
  values (e.company_id, e.lead_id, e.customer_id, e.name, e.version + 1, e.address, e.city, e.plan_name, e.sqft_living, e.sqft_garage, e.sqft_porch, e.sqft_patio, e.sqft_other,
    e.labor_rate, e.burden_pct, e.overhead_pct, e.profit_pct, e.tax_pct, e.permit_fee, e.inclusions, e.exclusions, e.notes)
  returning id into v_new;
  insert into estimate_lines (company_id, estimate_id, position, assembly_id, description, phase, cost_code_id, qty, unit, material_cost, labor_hours, kind, included)
  select company_id, v_new, position, assembly_id, description, phase, cost_code_id, qty, unit, material_cost, labor_hours, kind, included
  from estimate_lines where estimate_id = p_id;
  if e.status in ('draft','sent','declined') then
    update estimates set status = 'superseded' where id = p_id;
    update sign_links set revoked_at = now() where kind = 'proposal' and ref_id = p_id and signed_at is null;
  end if;
  return v_new;
end $$;

-- ---------- signing links (proposals and change orders) ----------
-- The customer opens /sign/<token>; they never get database access. The token is the only key, the snapshot is exactly
-- what they were shown, and the two functions below are the only things a visitor can call.
create table public.sign_links (
  token text primary key default encode(gen_random_bytes(24), 'hex'),
  company_id uuid not null references public.companies(id) on delete cascade,
  kind text not null check (kind in ('proposal','change_order')),
  ref_id uuid not null,
  snapshot jsonb not null,
  created_by uuid default auth.uid(), created_at timestamptz not null default now(),
  expires_at timestamptz not null default now() + interval '60 days',
  viewed_at timestamptz, signed_at timestamptz, revoked_at timestamptz,
  decision text check (decision in ('accepted','declined')),
  signer_name text, signer_title text, signature text, signer_ip text
);
create index sign_links_ref on public.sign_links (kind, ref_id);
select public._mk_policies('public.sign_links', '{owner,estimator,pm,accounting}', null);

create function public.proposal_publish(p_estimate uuid) returns text language plpgsql security definer set search_path = public as $$
declare e estimates; c companies; v_token text; v_lines jsonb; v_customer jsonb;
begin
  perform _need('owner','estimator');
  select * into e from estimates where id = p_estimate and company_id = my_company();
  if not found then raise exception 'Estimate not found.'; end if;
  if e.status not in ('draft','sent') then raise exception 'This estimate is % and can''t be sent.', e.status; end if;
  if e.total <= 0 then raise exception 'Add lines to the estimate before sending it.'; end if;
  select * into c from companies where id = e.company_id;
  select coalesce(jsonb_agg(jsonb_build_object('description', description, 'phase', phase, 'qty', qty, 'unit', unit, 'kind', kind, 'included', included) order by position), '[]')
    into v_lines from estimate_lines where estimate_id = e.id;
  select to_jsonb(x) into v_customer from (select name, address, email, phone from customers where id = e.customer_id) x;
  update sign_links set revoked_at = now() where kind = 'proposal' and ref_id = e.id and signed_at is null and revoked_at is null;
  insert into sign_links (company_id, kind, ref_id, snapshot) values (e.company_id, 'proposal', e.id, jsonb_build_object(
    'title', e.name, 'version', e.version, 'address', e.address, 'city', e.city, 'plan_name', e.plan_name,
    'sqft_under_roof', e.sqft_under_roof, 'total', e.total, 'per_sqft', e.totals->'per_sqft',
    'inclusions', e.inclusions, 'exclusions', e.exclusions, 'terms', c.proposal_terms, 'lines', v_lines, 'customer', v_customer,
    'company', jsonb_build_object('name', c.name, 'phone', c.phone, 'email', c.email, 'address', c.address, 'license_no', c.license_no)))
  returning token into v_token;
  update estimates set status = 'sent', sent_at = now() where id = e.id;
  perform _log(e.company_id, 'estimate', e.id, 'proposal_sent', jsonb_build_object('total', e.total));
  return v_token;
end $$;

create function public.sign_get(p_token text) returns jsonb language plpgsql security definer set search_path = public as $$
declare s sign_links;
begin
  select * into s from sign_links where token = p_token;
  if not found then return jsonb_build_object('state', 'missing'); end if;
  if s.viewed_at is null then update sign_links set viewed_at = now() where token = p_token; end if;
  return jsonb_build_object('kind', s.kind, 'snapshot', s.snapshot,
    'state', case when s.signed_at is not null then s.decision when s.revoked_at is not null then 'revoked' when s.expires_at < now() then 'expired' else 'open' end,
    'signer_name', s.signer_name, 'signed_at', s.signed_at);
end $$;

create function public.sign_submit(p_token text, p_decision text, p_name text, p_title text, p_signature text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare s sign_links; v_ip text;
begin
  select * into s from sign_links where token = p_token for update;
  if not found then raise exception 'This link isn''t valid.'; end if;
  if s.signed_at is not null then raise exception 'This was already %.', s.decision; end if;
  if s.revoked_at is not null or s.expires_at < now() then raise exception 'This link is no longer open. Ask for a new one.'; end if;
  if p_decision not in ('accepted','declined') then raise exception 'Choose accept or decline.'; end if;
  if length(trim(coalesce(p_name, ''))) < 2 then raise exception 'Type your full name.'; end if;
  if p_decision = 'accepted' and (p_signature is null or p_signature not like 'data:image/png;base64,%' or length(p_signature) > 400000) then
    raise exception 'Draw your signature to accept.';
  end if;
  begin v_ip := split_part(current_setting('request.headers', true)::json->>'x-forwarded-for', ',', 1); exception when others then v_ip := null; end;
  update sign_links set signed_at = now(), decision = p_decision, signer_name = left(trim(p_name), 120), signer_title = left(trim(coalesce(p_title, '')), 120),
    signature = case when p_decision = 'accepted' then p_signature end, signer_ip = v_ip where token = p_token;
  perform _sign_effect(s.kind, s.ref_id, s.company_id, p_decision, left(trim(p_name), 120));
  return jsonb_build_object('state', p_decision);
end $$;

-- What a signature does to the thing signed. Change orders are added to this in 0003.
create function public._sign_effect(p_kind text, p_ref uuid, p_company uuid, p_decision text, p_name text) returns void
language plpgsql security definer set search_path = public as $$
declare e estimates;
begin
  if p_kind = 'proposal' then
    update estimates set status = p_decision, accepted_at = case when p_decision = 'accepted' then now() end where id = p_ref returning * into e;
    if p_decision = 'accepted' and e.lead_id is not null then
      update leads set stage_id = coalesce((select id from lead_stages where company_id = p_company and is_won order by position limit 1), stage_id), closed_at = now() where id = e.lead_id;
    end if;
    insert into activity (company_id, entity, entity_id, action, detail, actor_name) values (p_company, 'estimate', p_ref, 'proposal_' || p_decision, jsonb_build_object('signer', p_name), p_name);
    perform _notify_roles(p_company, '{owner,estimator}', 'Proposal ' || p_decision || ': ' || e.name, p_name || ' ' || p_decision || ' the proposal.', '/estimates/' || p_ref);
  end if;
end $$;
