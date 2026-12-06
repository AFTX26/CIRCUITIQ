-- Subcontractor crews and piece-rate work orders.
-- A crew is a 1099 vendor. A work order pays square feet under roof x the crew's rate for the phase, plus approved
-- adders, less backcharges. Every status change goes through a function here; nobody writes work_orders directly.
-- A crew lead sees only their own crew's rows, and never the jobs table.

create table public.crews (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null default public.my_company() references public.companies(id) on delete cascade,
  name text not null check (length(trim(name)) > 0),
  legal_name text not null default '',
  contact_name text not null default '', phone text not null default '', email text not null default '',
  phases text[] not null default '{rough,trim}',
  status text not null default 'onboarding' check (status in ('onboarding','active','inactive')),
  agreement_signed_at timestamptz, agreement_signer text, agreement_text text,
  notes text not null default '',
  created_at timestamptz not null default now()
);
alter table public.profiles add constraint profiles_crew_fk foreign key (crew_id) references public.crews(id) on delete set null;
alter table public.invites add constraint invites_crew_fk foreign key (crew_id) references public.crews(id) on delete cascade;
select public._mk_policies('public.crews', '{owner,pm,scheduler,accounting}', '{owner,pm,accounting}');
create policy crew_own on public.crews for select to authenticated using (id = (select my_crew()));
-- The agreement stamp is set only by crew_sign_agreement.
create function public._crew_guard() returns trigger language plpgsql security definer set search_path = public as $$
begin
  if coalesce(current_setting('app.crew_sign', true), '') <> '1' then
    if tg_op = 'INSERT' then new.agreement_signed_at := null; new.agreement_signer := null; new.agreement_text := null;
    else new.agreement_signed_at := old.agreement_signed_at; new.agreement_signer := old.agreement_signer; new.agreement_text := old.agreement_text; end if;
  end if;
  return new;
end $$;
create trigger crew_guard before insert or update on public.crews for each row execute function public._crew_guard();

create table public.crew_members (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null default public.my_company() references public.companies(id) on delete cascade,
  crew_id uuid not null references public.crews(id) on delete cascade,
  name text not null check (length(trim(name)) > 0),
  license_type text not null default '', license_no text not null default '', license_expires date,
  active boolean not null default true
);
create index crew_members_crew on public.crew_members (crew_id);
select public._mk_policies('public.crew_members', '{owner,pm,scheduler,accounting}', '{owner,pm,accounting}');
create policy crew_own_read on public.crew_members for select to authenticated using (crew_id = (select my_crew()));
create policy crew_own_insert on public.crew_members for insert to authenticated with check (crew_id = (select my_crew()) and company_id = (select my_company()));
create policy crew_own_update on public.crew_members for update to authenticated using (crew_id = (select my_crew())) with check (crew_id = (select my_crew()) and company_id = (select my_company()));

create table public.crew_documents (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null default public.my_company() references public.companies(id) on delete cascade,
  crew_id uuid not null references public.crews(id) on delete cascade,
  kind text not null check (kind in ('w9','coi','license','other')),
  name text not null, path text not null,
  expires_on date,
  status text not null default 'submitted' check (status in ('submitted','approved','rejected')),
  review_note text not null default '',
  uploaded_by uuid default auth.uid(), reviewed_by uuid, reviewed_at timestamptz,
  created_at timestamptz not null default now()
);
create index crew_documents_crew on public.crew_documents (crew_id);
select public._mk_policies('public.crew_documents', '{owner,pm,scheduler,accounting}', '{owner,pm,accounting}');
create policy crew_own_read on public.crew_documents for select to authenticated using (crew_id = (select my_crew()));
-- A crew lead can hand in a document for their own crew; only the office approves it.
create policy crew_own_insert on public.crew_documents for insert to authenticated
  with check (crew_id = (select my_crew()) and company_id = (select my_company()) and status = 'submitted' and reviewed_by is null);
create function public._crew_doc_review() returns trigger language plpgsql security definer set search_path = public as $$
begin
  if new.status is distinct from old.status then new.reviewed_by := auth.uid(); new.reviewed_at := now(); end if;
  return new;
end $$;
create trigger crew_doc_review before update on public.crew_documents for each row execute function public._crew_doc_review();

-- What keeps a crew from being sent work or paid. Empty array = compliant.
create function public.crew_compliance(p_crew uuid) returns text[] language plpgsql stable security definer set search_path = public as $$
declare c crews; co companies; out text[] := '{}';
begin
  select * into c from crews where id = p_crew;
  if not found or (auth.uid() is not null and (c.company_id is distinct from my_company() or (my_role() = 'crew_lead' and p_crew is distinct from my_crew()) or my_role() in ('employee','estimator'))) then
    return array['Crew not found'];
  end if;
  select * into co from companies where id = c.company_id;
  if c.status = 'inactive' then out := array_append(out, 'Crew is inactive'::text); end if;
  if co.require_w9 and not exists (select 1 from crew_documents where crew_id = p_crew and kind = 'w9' and status = 'approved') then
    out := array_append(out, 'W-9 not on file'::text); end if;
  if co.require_agreement and c.agreement_signed_at is null then out := array_append(out, 'Master subcontract agreement not signed'::text); end if;
  if co.require_coi and not exists (select 1 from crew_documents where crew_id = p_crew and kind = 'coi' and status = 'approved' and expires_on >= current_date) then
    out := array_append(out, case when exists (select 1 from crew_documents where crew_id = p_crew and kind = 'coi' and status = 'approved')
      then 'Insurance certificate expired' else 'Insurance certificate not on file' end); end if;
  if co.require_licenses then
    if not exists (select 1 from crew_members where crew_id = p_crew and active) then out := array_append(out, 'No crew members with a license on file'::text);
    elsif exists (select 1 from crew_members where crew_id = p_crew and active and (license_no = '' or license_expires is null)) then out := array_append(out, 'A crew member has no license on file'::text);
    elsif exists (select 1 from crew_members where crew_id = p_crew and active and license_expires < current_date) then out := array_append(out, 'A crew member''s license has expired'::text);
    end if;
  end if;
  return out;
end $$;

create function public.crew_sign_agreement(p_name text) returns void language plpgsql security definer set search_path = public as $$
declare v_crew uuid := my_crew(); v_text text;
begin
  if v_crew is null then raise exception 'Only a crew lead can sign the crew''s agreement.'; end if;
  if length(trim(coalesce(p_name, ''))) < 2 then raise exception 'Type your full legal name to sign.'; end if;
  select agreement_text into v_text from companies where id = my_company();
  if length(trim(v_text)) = 0 then raise exception 'The office hasn''t posted the agreement yet.'; end if;
  perform set_config('app.crew_sign', '1', true);
  update crews set agreement_signed_at = now(), agreement_signer = left(trim(p_name), 120), agreement_text = v_text where id = v_crew;
  perform set_config('app.crew_sign', '', true);
  perform _log(my_company(), 'crew', v_crew, 'agreement_signed', jsonb_build_object('signer', trim(p_name)));
  perform _notify_roles(my_company(), '{owner,accounting}', 'Agreement signed', trim(p_name) || ' signed the master subcontract agreement.', '/crews/' || v_crew);
end $$;

-- Moves a crew from onboarding to active once nothing blocks it.
create function public.crew_activate(p_crew uuid) returns void language plpgsql security definer set search_path = public as $$
declare b text[];
begin
  perform _need('owner','pm','accounting');
  b := crew_compliance(p_crew);
  if array_length(b, 1) > 0 then raise exception 'Not ready: %', array_to_string(b, '; '); end if;
  update crews set status = 'active' where id = p_crew and company_id = my_company();
end $$;

-- ---------- rates and adders ----------
create table public.crew_rates (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null default public.my_company() references public.companies(id) on delete cascade,
  crew_id uuid not null references public.crews(id) on delete cascade,
  phase text not null check (phase in ('rough','trim')),
  rate_per_sqft numeric(8,4) not null check (rate_per_sqft > 0),
  effective_on date not null default current_date,
  customer_id uuid references public.customers(id) on delete cascade,   -- optional override for one builder
  plan_name text,                                                       -- optional override for one plan
  created_by uuid default auth.uid(), created_at timestamptz not null default now()
);
create index crew_rates_crew on public.crew_rates (crew_id, phase, effective_on desc);
select public._mk_policies('public.crew_rates', '{owner,pm,accounting}', '{owner}');

-- The rate in force for a crew and phase on a day: the most specific override wins, then the latest effective date.
create function public._crew_rate_for(p_crew uuid, p_phase text, p_customer uuid, p_plan text, p_on date) returns numeric
language sql stable security definer set search_path = public as $$
  select rate_per_sqft from crew_rates
  where crew_id = p_crew and phase = p_phase and effective_on <= p_on
    and (customer_id is null or customer_id = p_customer)
    and (plan_name is null or plan_name = '' or lower(plan_name) = lower(coalesce(p_plan, '')))
  order by (customer_id is not null)::int + (coalesce(plan_name, '') <> '')::int desc, effective_on desc, created_at desc limit 1
$$;

create table public.adders (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null default public.my_company() references public.companies(id) on delete cascade,
  name text not null check (length(trim(name)) > 0),
  unit text not null default 'ea',
  price numeric(10,2) not null check (price >= 0),
  active boolean not null default true
);
select public._mk_policies('public.adders', '{owner,pm,scheduler,accounting,crew_lead}', '{owner}');

create table public.checklist_templates (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null default public.my_company() references public.companies(id) on delete cascade,
  phase text not null check (phase in ('rough','trim')),
  items text[] not null default '{}',
  unique (company_id, phase)
);
select public._mk_policies('public.checklist_templates', '{owner,pm,scheduler,accounting}', '{owner}');

-- ---------- work orders ----------
create table public.work_orders (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies(id) on delete cascade,
  number int not null,
  revision int not null default 1,
  job_id uuid not null references public.jobs(id) on delete restrict,
  crew_id uuid not null references public.crews(id) on delete restrict,
  phase text not null check (phase in ('rough','trim')),
  status text not null default 'draft' check (status in ('draft','sent','accepted','date_proposed','declined','expired','scheduled','complete','rework','invoiced','paid','void')),
  -- what the crew needs to know, copied from the job so the crew never reads the job itself
  job_number int not null, job_name text not null, address text not null default '', city text not null default '',
  subdivision text not null default '', lot text not null default '', builder_name text not null default '', plan_name text not null default '',
  scope text not null default '',
  checklist jsonb not null default '[]',                 -- [{item, done}]
  -- pay, always calculated
  sqft numeric(10,2) not null check (sqft > 0),
  rate numeric(8,4) not null check (rate > 0),
  base_amount numeric(12,2) not null,
  adders_amount numeric(12,2) not null default 0,
  backcharge_amount numeric(12,2) not null default 0,
  total_amount numeric(12,2) not null,
  holdback_pct numeric(5,2) not null default 0,
  holdback_amount numeric(12,2) not null default 0,
  holdback_released_at timestamptz,
  -- dates
  target_start date, target_end date,
  scheduled_start date, scheduled_end date,
  proposed_start date, response_note text not null default '',
  sent_at timestamptz, expires_at timestamptz, responded_at timestamptz,
  accepted_at timestamptz, accepted_by uuid, accepted_name text,
  completed_at timestamptz, completed_note text not null default '',
  rework_count int not null default 0, rework_reason text not null default '',
  approved_at timestamptz, approved_by uuid,
  created_by uuid default auth.uid(), created_at timestamptz not null default now(),
  unique (company_id, number)
);
create index work_orders_job on public.work_orders (job_id);
create index work_orders_crew on public.work_orders (crew_id, status);
alter table public.inspections add constraint inspections_wo_fk foreign key (work_order_id) references public.work_orders(id) on delete set null;
alter table public.work_orders enable row level security;
create policy office_read on public.work_orders for select to authenticated
  using (company_id = (select my_company()) and (select my_role()) in ('owner','pm','scheduler','accounting'));
-- A crew sees its own orders once they've been sent. Drafts are the office's.
create policy crew_read on public.work_orders for select to authenticated
  using (crew_id = (select my_crew()) and status <> 'draft');

create table public.work_order_adders (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies(id) on delete cascade,
  work_order_id uuid not null references public.work_orders(id) on delete cascade,
  adder_id uuid references public.adders(id) on delete set null,
  name text not null, unit text not null default 'ea',
  qty numeric(10,2) not null check (qty > 0),
  unit_price numeric(10,2) not null check (unit_price >= 0),
  amount numeric(12,2) not null,
  status text not null default 'approved' check (status in ('requested','approved','rejected')),
  note text not null default '',
  requested_by uuid default auth.uid(), decided_by uuid, decided_at timestamptz,
  created_at timestamptz not null default now()
);
create index wo_adders_wo on public.work_order_adders (work_order_id);
create table public.work_order_backcharges (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies(id) on delete cascade,
  work_order_id uuid not null references public.work_orders(id) on delete cascade,
  amount numeric(12,2) not null check (amount > 0),
  reason text not null check (length(trim(reason)) > 0),
  approved_by uuid default auth.uid(), approved_name text not null default '',
  created_at timestamptz not null default now()
);
create index wo_backcharges_wo on public.work_order_backcharges (work_order_id);
create table public.work_order_files (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null default public.my_company() references public.companies(id) on delete cascade,
  work_order_id uuid not null references public.work_orders(id) on delete cascade,
  kind text not null default 'photo' check (kind in ('plan','photo','doc')),
  name text not null, path text not null, size bigint not null default 0,
  uploaded_by uuid default auth.uid(), created_at timestamptz not null default now()
);
create index wo_files_wo on public.work_order_files (work_order_id);

-- The job's status follows its work orders forward (never backward, and never out of closed or canceled):
-- rough-in sent -> rough-in, trim sent -> trim, trim approved -> final.
create function public._wo_job_status() returns trigger language plpgsql security definer set search_path = public as $$
declare v_to text; v_rank int;
begin
  if new.status = old.status then return null; end if;
  v_to := case when new.phase = 'trim' and new.status in ('invoiced','paid') then 'final'
               when new.phase = 'trim' and new.status in ('sent','accepted','date_proposed','scheduled','complete','rework') then 'trim'
               when new.phase = 'rough' and new.status in ('sent','accepted','date_proposed','scheduled','complete','rework','invoiced','paid') then 'rough_in' end;
  if v_to is null then return null; end if;
  v_rank := array_position(array['pre_construction','rough_in','trim','final'], v_to);
  update jobs set status = v_to where id = new.job_id and array_position(array['pre_construction','rough_in','trim','final'], status) < v_rank;
  return null;
end $$;
create trigger wo_job_status after update of status on public.work_orders for each row execute function public._wo_job_status();

-- Can the signed-in person see this work order? (also used by the storage rules)
create function public._can_see_wo(p_wo uuid) returns boolean language sql stable security definer set search_path = public as $$
  select exists (select 1 from work_orders w where w.id = p_wo and (
    (w.company_id = my_company() and my_role() in ('owner','pm','scheduler','accounting'))
    or (w.crew_id = my_crew() and w.status <> 'draft')))
$$;
alter table public.work_order_adders enable row level security;
create policy wo_read on public.work_order_adders for select to authenticated using (public._can_see_wo(work_order_id));
alter table public.work_order_backcharges enable row level security;
create policy wo_read on public.work_order_backcharges for select to authenticated using (public._can_see_wo(work_order_id));
alter table public.work_order_files enable row level security;
create policy wo_read on public.work_order_files for select to authenticated using (public._can_see_wo(work_order_id));
create policy wo_insert on public.work_order_files for insert to authenticated
  with check (company_id = (select my_company()) and public._can_see_wo(work_order_id) and ((select my_role()) in ('owner','pm','scheduler') or kind = 'photo'));
create policy wo_delete on public.work_order_files for delete to authenticated
  using (public._can_see_wo(work_order_id) and ((select my_role()) in ('owner','pm','scheduler') or uploaded_by = auth.uid()));
-- A crew lead reads the history of their own work orders.
create policy crew_wo_history on public.activity for select to authenticated
  using (entity = 'work_order' and (select my_crew()) is not null and public._can_see_wo(entity_id));

create function public._wo_recalc(p_id uuid) returns void language plpgsql security definer set search_path = public as $$
begin
  update work_orders w set
    base_amount = round(w.sqft * w.rate, 2),
    adders_amount = coalesce((select sum(amount) from work_order_adders a where a.work_order_id = w.id and a.status = 'approved'), 0),
    backcharge_amount = coalesce((select sum(amount) from work_order_backcharges b where b.work_order_id = w.id), 0)
  where w.id = p_id;
  update work_orders w set total_amount = w.base_amount + w.adders_amount - w.backcharge_amount where w.id = p_id;
  update work_orders w set holdback_amount = case when w.holdback_released_at is null then greatest(round(w.total_amount * w.holdback_pct / 100, 2), 0) else w.holdback_amount end where w.id = p_id;
end $$;

create function public._wo_lead(p_crew uuid) returns setof uuid language sql stable security definer set search_path = public as
$$ select id from profiles where crew_id = p_crew and role = 'crew_lead' and active $$;
create function public._wo_tell_crew(w public.work_orders, p_title text, p_body text) returns void language plpgsql security definer set search_path = public as $$
declare u uuid;
begin
  for u in select * from _wo_lead(w.crew_id) loop perform _notify(u, p_title, p_body, '/crew/work-orders/' || w.id); end loop;
end $$;
create function public._wo_tell_office(w public.work_orders, p_title text, p_body text) returns void language plpgsql security definer set search_path = public as $$
begin
  perform _notify_roles(w.company_id, '{owner,pm,scheduler}', p_title, p_body, '/work-orders/' || w.id);
end $$;
create function public._wo_label(w public.work_orders) returns text language sql immutable as
$$ select 'WO-' || w.number || ' ' || case w.phase when 'rough' then 'rough-in' else 'trim' end || ', ' || w.address $$;

-- Office: load a work order in the caller's company, or fail.
create function public._wo_office(p_id uuid, variadic roles text[]) returns public.work_orders language plpgsql security definer set search_path = public as $$
declare w work_orders;
begin
  perform _need(variadic roles);
  select * into w from work_orders where id = p_id and company_id = my_company() for update;
  if not found then raise exception 'Work order not found.'; end if;
  return w;
end $$;
-- Crew lead: load one of their own crew's work orders, or fail. Marks it expired first if its time ran out.
create function public._wo_crew(p_id uuid) returns public.work_orders language plpgsql security definer set search_path = public as $$
declare w work_orders;
begin
  if my_crew() is null then raise exception 'Only a crew lead can do that.' using errcode = '42501'; end if;
  select * into w from work_orders where id = p_id and crew_id = my_crew() and status <> 'draft' for update;
  if not found then raise exception 'Work order not found.'; end if;
  return w;
end $$;

create function public.wo_create(p_job uuid, p_crew uuid, p_phase text, p_target_start date default null, p_target_end date default null, p_scope text default '')
returns uuid language plpgsql security definer set search_path = public as $$
declare j jobs; c crews; co companies; b text[]; v_rate numeric; v_id uuid; v_items jsonb; v_builder text;
begin
  perform _need('owner','pm','scheduler');
  select * into j from jobs where id = p_job and company_id = my_company() for update;
  if not found then raise exception 'Job not found.'; end if;
  select * into c from crews where id = p_crew and company_id = my_company();
  if not found then raise exception 'Crew not found.'; end if;
  if p_phase not in ('rough','trim') then raise exception 'Choose rough-in or trim.'; end if;
  if j.status in ('closed','canceled') then raise exception 'This job is %.', j.status; end if;
  if exists (select 1 from work_orders where job_id = p_job and phase = p_phase and status <> 'void') then
    raise exception 'This house already has an open % work order. Void or reassign that one first.', case p_phase when 'rough' then 'rough-in' else 'trim' end;
  end if;
  b := crew_compliance(p_crew);
  if array_length(b, 1) > 0 then raise exception '% can''t be sent work yet: %', c.name, array_to_string(b, '; '); end if;
  if j.sqft_under_roof <= 0 then raise exception 'Enter the job''s square feet under roof first.'; end if;
  if p_target_end is not null and p_target_start is not null and p_target_end < p_target_start then raise exception 'The end date is before the start date.'; end if;
  v_rate := _crew_rate_for(p_crew, p_phase, j.customer_id, j.plan_name, current_date);
  if v_rate is null then raise exception '% has no % rate set. Add one under Crews > Rates.', c.name, case p_phase when 'rough' then 'rough-in' else 'trim' end; end if;
  select * into co from companies where id = j.company_id;
  select coalesce(jsonb_agg(jsonb_build_object('item', i, 'done', false)), '[]') into v_items
    from (select unnest(items) i from checklist_templates where company_id = j.company_id and phase = p_phase) x;
  select name into v_builder from customers where id = j.customer_id;
  insert into work_orders (company_id, number, job_id, crew_id, phase, job_number, job_name, address, city, subdivision, lot, builder_name, plan_name, scope, checklist,
    sqft, rate, base_amount, total_amount, holdback_pct, holdback_amount, target_start, target_end)
  values (j.company_id, _next_no(j.company_id, 'work_order'), j.id, c.id, p_phase, j.number, j.name, j.address, j.city, j.subdivision, j.lot, coalesce(v_builder, ''), j.plan_name,
    left(trim(coalesce(p_scope, '')), 8000), v_items, j.sqft_under_roof, v_rate, round(j.sqft_under_roof * v_rate, 2), round(j.sqft_under_roof * v_rate, 2),
    co.holdback_pct, round(round(j.sqft_under_roof * v_rate, 2) * co.holdback_pct / 100, 2), p_target_start, coalesce(p_target_end, p_target_start))
  returning id into v_id;
  if j.sqft_locked_at is null then
    perform set_config('app.sqft_revise', '1', true);
    update jobs set sqft_locked_at = now() where id = j.id;
    perform set_config('app.sqft_revise', '', true);
  end if;
  perform _log(j.company_id, 'work_order', v_id, 'created', jsonb_build_object('crew', c.name, 'sqft', j.sqft_under_roof, 'rate', v_rate));
  return v_id;
end $$;

create function public.wo_update_draft(p_id uuid, p_target_start date, p_target_end date, p_scope text) returns void
language plpgsql security definer set search_path = public as $$
declare w work_orders := _wo_office(p_id, 'owner','pm','scheduler');
begin
  if w.status not in ('draft','declined','expired') then raise exception 'Only an order that hasn''t been accepted can be edited. Reschedule it instead.'; end if;
  if p_target_end is not null and p_target_start is not null and p_target_end < p_target_start then raise exception 'The end date is before the start date.'; end if;
  update work_orders set target_start = p_target_start, target_end = coalesce(p_target_end, p_target_start), scope = left(trim(coalesce(p_scope, '')), 8000) where id = p_id;
end $$;

create function public.wo_send(p_id uuid) returns void language plpgsql security definer set search_path = public as $$
declare w work_orders := _wo_office(p_id, 'owner','pm','scheduler'); b text[]; v_hours int;
begin
  if w.status not in ('draft','declined','expired') then raise exception 'This work order was already sent (it is %).', replace(w.status, '_', ' '); end if;
  b := crew_compliance(w.crew_id);
  if array_length(b, 1) > 0 then raise exception 'This crew can''t be sent work: %', array_to_string(b, '; '); end if;
  if not exists (select 1 from job_phases where job_id = w.job_id and phase = w.phase and ready) then
    raise exception 'The house isn''t marked ready for %. Mark it ready on the job first.', case w.phase when 'rough' then 'rough-in' else 'trim' end;
  end if;
  if not exists (select 1 from _wo_lead(w.crew_id)) then raise exception 'This crew has no crew lead login yet. Invite the crew lead under Settings > People.'; end if;
  select response_window_hours into v_hours from companies where id = w.company_id;
  update work_orders set status = 'sent', sent_at = now(), expires_at = now() + make_interval(hours => v_hours), responded_at = null, response_note = '',
    proposed_start = null, accepted_at = null, accepted_by = null, accepted_name = null, scheduled_start = null, scheduled_end = null where id = p_id returning * into w;
  perform _log(w.company_id, 'work_order', p_id, 'sent', jsonb_build_object('expires_at', w.expires_at, 'revision', w.revision));
  perform _wo_tell_crew(w, 'New work order: ' || _wo_label(w), 'Respond by ' || to_char(w.expires_at at time zone (select timezone from companies where id = w.company_id), 'Mon FMDD, FMHH12:MI AM') || '.');
end $$;

-- Crew lead answers: accept, decline, or propose another start date.
create function public.wo_respond(p_id uuid, p_action text, p_proposed_start date default null, p_note text default '') returns text
language plpgsql security definer set search_path = public as $$
declare w work_orders := _wo_crew(p_id); v_note text := left(trim(coalesce(p_note, '')), 1000);
begin
  if w.status = 'sent' and w.expires_at < now() then
    update work_orders set status = 'expired' where id = p_id;
    perform _log(w.company_id, 'work_order', p_id, 'expired', '{}');
    perform _wo_tell_office(w, 'No answer: ' || _wo_label(w), 'The crew didn''t respond in time. Send it again or to another crew.');
    return 'expired';
  end if;
  if w.status <> 'sent' then raise exception 'This work order isn''t waiting for an answer (it is %).', replace(w.status, '_', ' '); end if;
  if p_action = 'accept' then
    update work_orders set responded_at = now(), response_note = v_note, accepted_at = now(), accepted_by = auth.uid(), accepted_name = my_name(),
      status = case when target_start is not null then 'scheduled' else 'accepted' end,
      scheduled_start = target_start, scheduled_end = coalesce(target_end, target_start) where id = p_id returning * into w;
    perform _log(w.company_id, 'work_order', p_id, 'accepted', jsonb_build_object('by', w.accepted_name, 'total', w.total_amount, 'revision', w.revision));
    perform _wo_tell_office(w, 'Accepted: ' || _wo_label(w), w.accepted_name || ' accepted the work order.');
  elsif p_action = 'decline' then
    update work_orders set status = 'declined', responded_at = now(), response_note = v_note where id = p_id returning * into w;
    perform _log(w.company_id, 'work_order', p_id, 'declined', jsonb_build_object('note', v_note));
    perform _wo_tell_office(w, 'Declined: ' || _wo_label(w), coalesce(nullif(v_note, ''), 'No reason given.') || ' Send it to another crew.');
  elsif p_action = 'propose' then
    if p_proposed_start is null or p_proposed_start < current_date then raise exception 'Pick the start date you can do.'; end if;
    update work_orders set status = 'date_proposed', responded_at = now(), response_note = v_note, proposed_start = p_proposed_start where id = p_id returning * into w;
    perform _log(w.company_id, 'work_order', p_id, 'date_proposed', jsonb_build_object('date', p_proposed_start, 'note', v_note));
    perform _wo_tell_office(w, 'New date proposed: ' || _wo_label(w), 'The crew can start ' || to_char(p_proposed_start, 'Mon FMDD') || '. Confirm or decline the date.');
  else
    raise exception 'Choose accept, decline or propose a date.';
  end if;
  return w.status;
end $$;

-- Office answers a proposed date: confirm it (the order is scheduled on that date, which the crew offered), or
-- turn it down, which puts the order back in front of the crew with the office's dates.
create function public.wo_confirm_date(p_id uuid, p_ok boolean, p_days int default null) returns void language plpgsql security definer set search_path = public as $$
declare w work_orders := _wo_office(p_id, 'owner','pm','scheduler'); v_len int; v_hours int;
begin
  if w.status <> 'date_proposed' then raise exception 'No date is waiting to be confirmed.'; end if;
  if p_ok then
    v_len := coalesce(p_days, case when w.target_start is not null then w.target_end - w.target_start else 0 end, 0);
    update work_orders set status = 'scheduled', scheduled_start = proposed_start, scheduled_end = proposed_start + greatest(v_len, 0),
      accepted_at = responded_at, accepted_by = (select id from _wo_lead(w.crew_id) limit 1), accepted_name = (select full_name from profiles where id in (select * from _wo_lead(w.crew_id)) limit 1)
      where id = p_id returning * into w;
    perform _log(w.company_id, 'work_order', p_id, 'date_confirmed', jsonb_build_object('start', w.scheduled_start));
    perform _wo_tell_crew(w, 'Date confirmed: ' || _wo_label(w), 'You''re scheduled to start ' || to_char(w.scheduled_start, 'Mon FMDD') || '.');
  else
    select response_window_hours into v_hours from companies where id = w.company_id;
    update work_orders set status = 'sent', proposed_start = null, sent_at = now(), expires_at = now() + make_interval(hours => v_hours) where id = p_id returning * into w;
    perform _log(w.company_id, 'work_order', p_id, 'date_not_confirmed', '{}');
    perform _wo_tell_crew(w, 'Date not available: ' || _wo_label(w), 'The office couldn''t use the date you offered. Please answer the work order again.');
  end if;
end $$;

create function public.wo_schedule(p_id uuid, p_start date, p_end date default null) returns void language plpgsql security definer set search_path = public as $$
declare w work_orders := _wo_office(p_id, 'owner','pm','scheduler');
begin
  if w.status not in ('accepted','scheduled') then raise exception 'A work order goes on the calendar only after the crew accepts it (this one is %).', replace(w.status, '_', ' '); end if;
  if p_start is null then raise exception 'Pick a start date.'; end if;
  if p_end is not null and p_end < p_start then raise exception 'The end date is before the start date.'; end if;
  update work_orders set status = 'scheduled', scheduled_start = p_start, scheduled_end = coalesce(p_end, p_start) where id = p_id returning * into w;
  perform _log(w.company_id, 'work_order', p_id, 'scheduled', jsonb_build_object('start', p_start, 'end', coalesce(p_end, p_start)));
  perform _wo_tell_crew(w, 'Scheduled: ' || _wo_label(w), 'Start ' || to_char(p_start, 'Mon FMDD') || '.');
end $$;

-- Give the order to another crew: new rate, new revision, back to draft to be sent.
create function public.wo_reassign(p_id uuid, p_crew uuid) returns void language plpgsql security definer set search_path = public as $$
declare w work_orders := _wo_office(p_id, 'owner','pm','scheduler'); c crews; j jobs; b text[]; v_rate numeric; v_old work_orders;
begin
  if w.status not in ('draft','sent','declined','expired','date_proposed','accepted','scheduled') then raise exception 'This work order is % and can''t be reassigned.', replace(w.status, '_', ' '); end if;
  if p_crew = w.crew_id then raise exception 'That crew already has this work order.'; end if;
  select * into c from crews where id = p_crew and company_id = my_company();
  if not found then raise exception 'Crew not found.'; end if;
  b := crew_compliance(p_crew);
  if array_length(b, 1) > 0 then raise exception '% can''t be sent work yet: %', c.name, array_to_string(b, '; '); end if;
  select * into j from jobs where id = w.job_id;
  v_rate := _crew_rate_for(p_crew, w.phase, j.customer_id, j.plan_name, current_date);
  if v_rate is null then raise exception '% has no rate set for this phase.', c.name; end if;
  v_old := w;
  delete from work_order_adders where work_order_id = p_id and status = 'requested';
  update work_orders set crew_id = p_crew, rate = v_rate, revision = revision + 1, status = 'draft', sent_at = null, expires_at = null, responded_at = null, response_note = '',
    proposed_start = null, accepted_at = null, accepted_by = null, accepted_name = null, scheduled_start = null, scheduled_end = null where id = p_id;
  perform _wo_recalc(p_id);
  perform _log(w.company_id, 'work_order', p_id, 'reassigned', jsonb_build_object('to', c.name, 'rate', v_rate));
  if v_old.status in ('accepted','scheduled','date_proposed','sent') then
    perform _wo_tell_crew(v_old, 'Work order withdrawn: ' || _wo_label(v_old), 'The office reassigned this work order.');
  end if;
end $$;

create function public.wo_void(p_id uuid, p_reason text) returns void language plpgsql security definer set search_path = public as $$
declare w work_orders := _wo_office(p_id, 'owner','pm');
begin
  if w.status in ('invoiced','paid','void') then raise exception 'This work order is % and can''t be voided.', w.status; end if;
  update work_orders set status = 'void' where id = p_id;
  perform _log(w.company_id, 'work_order', p_id, 'voided', jsonb_build_object('reason', coalesce(p_reason, '')));
  if w.status <> 'draft' then perform _wo_tell_crew(w, 'Work order canceled: ' || _wo_label(w), coalesce(nullif(trim(p_reason), ''), 'The office canceled this work order.')); end if;
end $$;

-- Crew lead ticks checklist items as the work goes.
create function public.wo_checklist(p_id uuid, p_checklist jsonb) returns void language plpgsql security definer set search_path = public as $$
declare w work_orders := _wo_crew(p_id); v jsonb;
begin
  if w.status not in ('scheduled','rework') then raise exception 'The checklist opens once the work is scheduled.'; end if;
  -- keep the office's items and order; take only the done flags from the crew
  select coalesce(jsonb_agg(jsonb_build_object('item', o.x->>'item', 'done', coalesce((p_checklist->(o.i::int - 1)->>'done')::boolean, false)) order by o.i), '[]')
    into v from jsonb_array_elements(w.checklist) with ordinality o(x, i);
  update work_orders set checklist = v where id = p_id;
end $$;

create function public.wo_complete(p_id uuid, p_note text default '') returns void language plpgsql security definer set search_path = public as $$
declare w work_orders := _wo_crew(p_id); co companies;
begin
  if w.status not in ('scheduled','rework') then raise exception 'Only scheduled work can be marked complete (this order is %).', replace(w.status, '_', ' '); end if;
  if exists (select 1 from jsonb_array_elements(w.checklist) x where not coalesce((x->>'done')::boolean, false)) then
    raise exception 'Finish the checklist first.'; end if;
  select * into co from companies where id = w.company_id;
  if co.require_photos_on_complete and not exists (select 1 from work_order_files where work_order_id = p_id and kind = 'photo'
       and created_at >= coalesce((select max(at) from activity where entity = 'work_order' and entity_id = p_id and action = 'rework'), '-infinity')) then
    raise exception 'Add at least one photo of the finished work.'; end if;
  update work_orders set status = 'complete', completed_at = now(), completed_note = left(trim(coalesce(p_note, '')), 2000) where id = p_id returning * into w;
  perform _log(w.company_id, 'work_order', p_id, 'completed', jsonb_build_object('note', w.completed_note));
  perform _wo_tell_office(w, 'Ready for approval: ' || _wo_label(w), 'The crew marked the work complete.');
end $$;

create function public.wo_rework(p_id uuid, p_reason text) returns void language plpgsql security definer set search_path = public as $$
declare w work_orders := _wo_office(p_id, 'owner','pm'); v jsonb;
begin
  if w.status <> 'complete' then raise exception 'Only completed work waiting for approval can be sent back.'; end if;
  if length(trim(coalesce(p_reason, ''))) = 0 then raise exception 'Say what needs to be fixed.'; end if;
  update work_orders set status = 'rework', rework_count = rework_count + 1, rework_reason = left(trim(p_reason), 2000) where id = p_id returning * into w;
  perform _log(w.company_id, 'work_order', p_id, 'rework', jsonb_build_object('reason', w.rework_reason));
  perform _wo_tell_crew(w, 'Rework needed: ' || _wo_label(w), w.rework_reason);
end $$;

-- ---------- adders and backcharges ----------
create function public._wo_money_open(w public.work_orders) returns void language plpgsql as $$
begin
  if w.status in ('paid','void') then raise exception 'This work order is % and its pay can''t change.', w.status; end if;
end $$;

create function public.wo_adder_add(p_id uuid, p_adder uuid, p_qty numeric, p_note text default '') returns void language plpgsql security definer set search_path = public as $$
declare w work_orders := _wo_office(p_id, 'owner','pm'); a adders;
begin
  perform _wo_money_open(w);
  select * into a from adders where id = p_adder and company_id = w.company_id and active;
  if not found then raise exception 'Adder not found.'; end if;
  if coalesce(p_qty, 0) <= 0 then raise exception 'Enter a quantity.'; end if;
  insert into work_order_adders (company_id, work_order_id, adder_id, name, unit, qty, unit_price, amount, status, note, decided_by, decided_at)
  values (w.company_id, p_id, a.id, a.name, a.unit, p_qty, a.price, round(p_qty * a.price, 2), 'approved', left(coalesce(p_note, ''), 500), auth.uid(), now());
  perform _wo_recalc(p_id); perform _wo_invoice_sync(p_id);
  perform _log(w.company_id, 'work_order', p_id, 'adder_added', jsonb_build_object('name', a.name, 'qty', p_qty, 'amount', round(p_qty * a.price, 2)));
end $$;

-- Crew lead asks for an extra found on site; it adds to the pay only when the office approves it.
create function public.wo_adder_request(p_id uuid, p_adder uuid, p_qty numeric, p_note text default '') returns void language plpgsql security definer set search_path = public as $$
declare w work_orders := _wo_crew(p_id); a adders;
begin
  if w.status not in ('accepted','scheduled','rework','complete') then raise exception 'Extras can be requested once the work order is accepted and before it''s approved.'; end if;
  select * into a from adders where id = p_adder and company_id = w.company_id and active;
  if not found then raise exception 'Adder not found.'; end if;
  if coalesce(p_qty, 0) <= 0 then raise exception 'Enter a quantity.'; end if;
  insert into work_order_adders (company_id, work_order_id, adder_id, name, unit, qty, unit_price, amount, status, note)
  values (w.company_id, p_id, a.id, a.name, a.unit, p_qty, a.price, round(p_qty * a.price, 2), 'requested', left(coalesce(p_note, ''), 500));
  perform _log(w.company_id, 'work_order', p_id, 'adder_requested', jsonb_build_object('name', a.name, 'qty', p_qty));
  perform _wo_tell_office(w, 'Extra requested: ' || _wo_label(w), a.name || ' x ' || p_qty || '. ' || coalesce(p_note, ''));
end $$;

create function public.wo_adder_decide(p_adder_row uuid, p_approve boolean) returns void language plpgsql security definer set search_path = public as $$
declare r work_order_adders; w work_orders;
begin
  perform _need('owner','pm');
  select * into r from work_order_adders where id = p_adder_row and company_id = my_company() for update;
  if not found or r.status <> 'requested' then raise exception 'That request was already decided.'; end if;
  select * into w from work_orders where id = r.work_order_id for update;
  perform _wo_money_open(w);
  update work_order_adders set status = case when p_approve then 'approved' else 'rejected' end, decided_by = auth.uid(), decided_at = now() where id = r.id;
  perform _wo_recalc(w.id); perform _wo_invoice_sync(w.id);
  perform _log(w.company_id, 'work_order', w.id, case when p_approve then 'adder_approved' else 'adder_rejected' end, jsonb_build_object('name', r.name, 'amount', r.amount));
  perform _wo_tell_crew(w, case when p_approve then 'Extra approved: ' else 'Extra not approved: ' end || _wo_label(w), r.name || ' x ' || r.qty);
end $$;

create function public.wo_backcharge(p_id uuid, p_amount numeric, p_reason text) returns void language plpgsql security definer set search_path = public as $$
declare w work_orders := _wo_office(p_id, 'owner','pm');
begin
  perform _wo_money_open(w);
  if w.status = 'draft' then raise exception 'Send the work order before backcharging it.'; end if;
  if coalesce(p_amount, 0) <= 0 then raise exception 'Enter the backcharge amount.'; end if;
  if length(trim(coalesce(p_reason, ''))) = 0 then raise exception 'Give the reason for the backcharge.'; end if;
  if p_amount > w.total_amount then raise exception 'A backcharge can''t be more than what the work order pays.'; end if;
  insert into work_order_backcharges (company_id, work_order_id, amount, reason, approved_name) values (w.company_id, p_id, round(p_amount, 2), left(trim(p_reason), 1000), my_name());
  perform _wo_recalc(p_id); perform _wo_invoice_sync(p_id);
  perform _log(w.company_id, 'work_order', p_id, 'backcharged', jsonb_build_object('amount', round(p_amount, 2), 'reason', trim(p_reason)));
  perform _wo_tell_crew(w, 'Backcharge: ' || _wo_label(w), '$' || to_char(round(p_amount, 2), 'FM999,990.00') || '. ' || trim(p_reason));
end $$;

-- ---------- square footage revision ----------
-- A plan change after the first work order: the job's square footage changes, every work order not yet completed is
-- re-priced at its own rate, and any the crew had seen goes back to the crew to accept again.
create function public.job_revise_sqft(p_job uuid, p_living numeric, p_garage numeric, p_porch numeric, p_patio numeric, p_other numeric, p_reason text)
returns int language plpgsql security definer set search_path = public as $$
declare j jobs; w work_orders; n int := 0; v_hours int; v_sqft numeric;
begin
  perform _need('owner','pm');
  select * into j from jobs where id = p_job and company_id = my_company() for update;
  if not found then raise exception 'Job not found.'; end if;
  if length(trim(coalesce(p_reason, ''))) = 0 then raise exception 'Say why the square footage changed (for example, the plan revision).'; end if;
  perform set_config('app.sqft_revise', '1', true);
  update jobs set sqft_living = coalesce(p_living, 0), sqft_garage = coalesce(p_garage, 0), sqft_porch = coalesce(p_porch, 0), sqft_patio = coalesce(p_patio, 0), sqft_other = coalesce(p_other, 0)
    where id = p_job returning sqft_under_roof into v_sqft;
  perform set_config('app.sqft_revise', '', true);
  if v_sqft <= 0 then raise exception 'Square feet under roof must be more than zero.'; end if;
  select response_window_hours into v_hours from companies where id = j.company_id;
  for w in select * from work_orders where job_id = p_job and status in ('draft','sent','accepted','date_proposed','scheduled','declined','expired') for update loop
    update work_orders set sqft = v_sqft, revision = revision + 1,
      status = case when w.status in ('draft','declined','expired') then w.status else 'sent' end,
      sent_at = case when w.status in ('draft','declined','expired') then sent_at else now() end,
      expires_at = case when w.status in ('draft','declined','expired') then expires_at else now() + make_interval(hours => v_hours) end,
      target_start = coalesce(w.scheduled_start, w.target_start), target_end = coalesce(w.scheduled_end, w.target_end),
      responded_at = null, proposed_start = null, accepted_at = null, accepted_by = null, accepted_name = null, scheduled_start = null, scheduled_end = null
    where id = w.id;
    perform _wo_recalc(w.id);
    perform _log(j.company_id, 'work_order', w.id, 'revised', jsonb_build_object('sqft_was', w.sqft, 'sqft', v_sqft, 'reason', trim(p_reason)));
    if w.status not in ('draft','declined','expired') then
      perform _wo_tell_crew(w, 'Revised work order: WO-' || w.number, 'The plan changed to ' || v_sqft || ' sq ft. Please review and accept it again.');
    end if;
    n := n + 1;
  end loop;
  perform _log(j.company_id, 'job', p_job, 'sqft_revised', jsonb_build_object('was', j.sqft_under_roof, 'now', v_sqft, 'reason', trim(p_reason), 'work_orders_revised', n));
  return n;
end $$;

-- Sent orders nobody answered in time. Run on a schedule (0009) and when the office opens the crew board.
create function public.wo_expire_due() returns int language plpgsql security definer set search_path = public as $$
declare w work_orders; n int := 0;
begin
  for w in select * from work_orders where status = 'sent' and expires_at < now()
           and (auth.uid() is null or company_id = my_company()) for update skip locked loop
    update work_orders set status = 'expired' where id = w.id;
    insert into activity (company_id, entity, entity_id, action, actor_name) values (w.company_id, 'work_order', w.id, 'expired', 'System');
    perform _wo_tell_office(w, 'No answer: ' || _wo_label(w), 'The crew didn''t respond in time. Send it again or to another crew.');
    n := n + 1;
  end loop;
  return n;
end $$;
