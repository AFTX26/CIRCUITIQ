-- A project starts as a lead and becomes a job. The lead has its own page: plans and files, site visits, a log of
-- notes, calls and emails, estimates, and contracts. Everything follows it into the job when it is converted.
-- An estimate started from a job becomes that job's contract when the customer signs the proposal. A contract is
-- written on a lead or a job (from a template or from scratch), sent for signature like a proposal, and kept
-- exactly as it was signed. Signed documents show the signature that was drawn.

-- ---------- the lead's page ----------
create table public.lead_files (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null default public.my_company() references public.companies(id) on delete cascade,
  lead_id uuid not null references public.leads(id) on delete cascade,
  kind text not null default 'plan' check (kind in ('plan','photo','doc')),
  name text not null, path text not null, size bigint not null default 0,
  uploaded_by uuid default auth.uid(), created_at timestamptz not null default now()
);
create index lead_files_lead on public.lead_files (lead_id);
create index lead_files_company on public.lead_files (company_id);
alter table public.lead_files enable row level security;
create policy read on public.lead_files for select to authenticated using (company_id = (select my_company()) and (select my_role()) in ('owner','estimator','pm','scheduler','accounting'));
create policy ins on public.lead_files for insert to authenticated with check (company_id = (select my_company()) and (select my_role()) in ('owner','estimator','pm') and exists (select 1 from leads l where l.id = lead_id));
create policy del on public.lead_files for delete to authenticated using (company_id = (select my_company()) and (select my_role()) in ('owner','estimator','pm'));

create table public.lead_visits (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null default public.my_company() references public.companies(id) on delete cascade,
  lead_id uuid not null references public.leads(id) on delete cascade,
  kind text not null default 'site_visit' check (kind in ('site_visit','walkthrough','meeting','call')),
  at timestamptz not null, assigned_to uuid references public.profiles(id) on delete set null,
  notes text not null default '', done boolean not null default false, outcome text not null default '',
  created_by uuid default auth.uid(), created_at timestamptz not null default now()
);
create index lead_visits_lead on public.lead_visits (lead_id);
create index lead_visits_company on public.lead_visits (company_id, at);
create index lead_visits_who on public.lead_visits (assigned_to);
alter table public.lead_visits enable row level security;
create policy read on public.lead_visits for select to authenticated using (company_id = (select my_company()) and (select my_role()) in ('owner','estimator','pm','scheduler','accounting'));
create policy ins on public.lead_visits for insert to authenticated with check (company_id = (select my_company()) and (select my_role()) in ('owner','estimator','pm') and exists (select 1 from leads l where l.id = lead_id));
create policy upd on public.lead_visits for update to authenticated using (company_id = (select my_company()) and (select my_role()) in ('owner','estimator','pm')) with check (company_id = (select my_company()) and exists (select 1 from leads l where l.id = lead_id));
create policy del on public.lead_visits for delete to authenticated using (company_id = (select my_company()) and (select my_role()) in ('owner','estimator','pm'));

-- The person a visit is assigned to is told (in the app, and by email or text if they have those on).
create function public._lead_visit_tell() returns trigger language plpgsql security definer set search_path = public as $$
begin
  if new.assigned_to is not null and new.assigned_to is distinct from auth.uid() then
    insert into notifications (company_id, user_id, title, body, link)
    select new.company_id, new.assigned_to, initcap(replace(new.kind, '_', ' ')) || ': ' || l.title,
      to_char(new.at at time zone 'America/Chicago', 'Dy Mon FMDD, FMHH12:MI AM') || case when l.address <> '' then ' at ' || l.address else '' end, '/leads/' || l.id
    from leads l where l.id = new.lead_id and exists (select 1 from profiles p where p.id = new.assigned_to and p.company_id = new.company_id and p.active);
  end if;
  return null;
end $$;
create trigger lead_visit_tell after insert on public.lead_visits for each row execute function public._lead_visit_tell();

-- The lead's log: a note, a call, an email, a text or a meeting, each with who wrote it and when.
create function public.lead_log(p_lead uuid, p_kind text, p_text text) returns void language plpgsql security definer set search_path = public as $$
begin
  perform _need('owner','estimator','pm','scheduler','accounting');
  if not exists (select 1 from leads where id = p_lead and company_id = my_company()) then raise exception 'Lead not found.'; end if;
  if p_kind not in ('note','call','email','text','meeting') then raise exception 'Unknown kind of entry.'; end if;
  if length(trim(coalesce(p_text, ''))) = 0 then raise exception 'Write what happened first.'; end if;
  perform _log(my_company(), 'lead', p_lead, p_kind, jsonb_build_object('text', left(trim(p_text), 4000)));
end $$;

-- A lead becomes a job without a signed proposal (a builder's verbal go-ahead, a service call). With a signed
-- proposal the job is created from that estimate instead, so the price and budget carry over.
create function public.lead_to_job(p_lead uuid) returns uuid language plpgsql security definer set search_path = public as $$
declare l leads; v uuid;
begin
  perform _need('owner','pm','estimator');
  select * into l from leads where id = p_lead and company_id = my_company() for update;
  if not found then raise exception 'Lead not found.'; end if;
  if exists (select 1 from jobs where lead_id = l.id) then raise exception 'This lead is already a job.'; end if;
  if exists (select 1 from estimates where lead_id = l.id and status = 'accepted') then raise exception 'This lead has a signed proposal. Create the job from that estimate so the price and budget carry over.'; end if;
  insert into jobs (company_id, customer_id, lead_id, name, address, city, plan_name) values (l.company_id, l.customer_id, l.id, l.title, l.address, l.city, l.plan_name) returning id into v;
  update leads set stage_id = coalesce((select id from lead_stages where company_id = l.company_id and is_won order by position limit 1), stage_id), closed_at = coalesce(closed_at, now()) where id = l.id;
  perform _log(l.company_id, 'job', v, 'created', jsonb_build_object('from_lead', l.id));
  return v;
end $$;

-- A job made from a lead starts with the lead's plans and files.
create function public._job_from_lead() returns trigger language plpgsql security definer set search_path = public as $$
begin
  if new.lead_id is not null then
    insert into job_files (company_id, job_id, kind, name, path, size, uploaded_by)
    select f.company_id, new.id, f.kind, f.name, f.path, f.size, f.uploaded_by from lead_files f where f.lead_id = new.lead_id and f.company_id = new.company_id;
  end if;
  return null;
end $$;
create trigger job_from_lead after insert on public.jobs for each row execute function public._job_from_lead();

-- Files under <company>/leads/<lead>: the office reads them, sales roles write them, and once the lead is a job the
-- people working that job can open them (they are its plans).
create or replace function public._file_ok(p_name text, p_write boolean) returns boolean language plpgsql stable security definer set search_path = public as $$
declare f text[] := storage.foldername(p_name); v_role text := my_role();
begin
  if v_role is null or array_length(f, 1) < 3 or f[1] <> my_company()::text then return false; end if;
  if f[2] = 'jobs' then
    return (v_role in ('owner','estimator','pm','scheduler','accounting','employee') and exists (select 1 from jobs where id::text = f[3] and company_id = my_company()))
        or (v_role = 'crew_lead' and not p_write and exists (select 1 from work_orders w where w.job_id::text = f[3] and w.crew_id = my_crew() and w.status not in ('draft','void')));
  elsif f[2] = 'leads' then
    return (v_role in ('owner','estimator','pm') or (not p_write and v_role in ('scheduler','accounting'))) and exists (select 1 from leads where id::text = f[3] and company_id = my_company())
        or (not p_write and v_role in ('employee','crew_lead') and exists (select 1 from jobs j where j.lead_id::text = f[3] and j.company_id = my_company()
              and (v_role = 'employee' or exists (select 1 from work_orders w where w.job_id = j.id and w.crew_id = my_crew() and w.status not in ('draft','void')))));
  elsif f[2] = 'wo' then
    return exists (select 1 from work_orders w where w.id::text = f[3] and _can_see_wo(w.id));
  elsif f[2] = 'crews' then
    return (v_role in ('owner','pm','scheduler','accounting') and exists (select 1 from crews where id::text = f[3] and company_id = my_company()))
        or (v_role = 'crew_lead' and f[3] = my_crew()::text);
  end if;
  return false;
end $$;

-- ---------- an estimate written for a job ----------
create function public.estimate_start_for_job(p_job uuid) returns uuid language plpgsql security definer set search_path = public as $$
declare j jobs; c companies; v uuid;
begin
  perform _need('owner','estimator');
  select * into j from jobs where id = p_job and company_id = my_company();
  if not found then raise exception 'Job not found.'; end if;
  if j.estimate_id is not null then raise exception 'This job already has a signed estimate. Price added work with a change order.'; end if;
  select * into c from companies where id = j.company_id;
  insert into estimates (company_id, customer_id, lead_id, job_id, name, address, city, plan_name, sqft_living, sqft_garage, sqft_porch, sqft_patio, sqft_other,
    labor_rate, burden_pct, overhead_pct, profit_pct, tax_pct)
  values (j.company_id, j.customer_id, j.lead_id, j.id, j.name, j.address, j.city, j.plan_name, j.sqft_living, j.sqft_garage, j.sqft_porch, j.sqft_patio, j.sqft_other,
    c.default_labor_rate, c.default_burden_pct, c.default_overhead_pct, c.default_profit_pct, c.default_tax_pct)
  returning id into v;
  return v;
end $$;

-- The accepted estimate becomes the contract of the job it was written for: contract amount (plus any change orders
-- already approved), square footage unless a work order has locked it, and the budget. Returns why not, or null.
create function public._job_take_estimate(p_estimate uuid) returns text language plpgsql security definer set search_path = public as $$
declare e estimates; j jobs;
begin
  select * into e from estimates where id = p_estimate for update;
  if e.job_id is null then return 'This estimate wasn''t written for a job.'; end if;
  select * into j from jobs where id = e.job_id and company_id = e.company_id for update;
  if j.id is null then return 'Job not found.'; end if;
  if e.status <> 'accepted' then return 'The proposal has to be accepted first.'; end if;
  if j.estimate_id = e.id then return null; end if;
  if j.estimate_id is not null then return 'This job already has a signed estimate.'; end if;
  update jobs set estimate_id = e.id, customer_id = coalesce(customer_id, e.customer_id), plan_name = case when plan_name = '' then e.plan_name else plan_name end,
    contract_amount = e.total + coalesce((select sum(amount) from change_orders where job_id = j.id and status = 'approved'), 0) where id = j.id;
  if j.sqft_locked_at is null then
    update jobs set sqft_living = e.sqft_living, sqft_garage = e.sqft_garage, sqft_porch = e.sqft_porch, sqft_patio = e.sqft_patio, sqft_other = e.sqft_other where id = j.id;
  end if;
  insert into job_budget_lines (company_id, job_id, phase, cost_code_id, description, labor_hours, labor_amount, material_amount)
  select e.company_id, j.id, l.phase, l.cost_code_id, coalesce(max(cc.name), initcap(l.phase)),
         sum(l.qty * l.labor_hours), round(sum(l.qty * l.labor_hours) * e.labor_rate * (1 + e.burden_pct / 100), 2),
         round(sum(round(l.qty * l.material_cost, 2)) * (1 + e.tax_pct / 100), 2)
  from estimate_lines l left join cost_codes cc on cc.id = l.cost_code_id
  where l.estimate_id = e.id and l.included group by l.phase, l.cost_code_id;
  if e.permit_fee > 0 then
    insert into job_budget_lines (company_id, job_id, phase, description, other_amount) values (e.company_id, j.id, 'other', 'Permits', e.permit_fee);
  end if;
  perform _log(e.company_id, 'job', j.id, 'contract_set', jsonb_build_object('from_estimate', e.id, 'contract', e.total));
  return null;
end $$;

-- ---------- contracts ----------
create table public.contract_templates (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null default public.my_company() references public.companies(id) on delete cascade,
  name text not null check (length(trim(name)) > 0), body text not null default '',
  active boolean not null default true, created_at timestamptz not null default now()
);
create index contract_templates_company on public.contract_templates (company_id);
alter table public.contract_templates enable row level security;
create policy read on public.contract_templates for select to authenticated using (company_id = (select my_company()) and (select my_role()) in ('owner','estimator','pm','accounting'));
create policy ins on public.contract_templates for insert to authenticated with check (company_id = (select my_company()) and (select my_role()) = 'owner');
create policy upd on public.contract_templates for update to authenticated using (company_id = (select my_company()) and (select my_role()) = 'owner') with check (company_id = (select my_company()));
create policy del on public.contract_templates for delete to authenticated using (company_id = (select my_company()) and (select my_role()) = 'owner');

create table public.contracts (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null default public.my_company() references public.companies(id) on delete cascade,
  job_id uuid references public.jobs(id) on delete cascade,
  lead_id uuid references public.leads(id) on delete cascade,
  check (job_id is not null or lead_id is not null),
  number int not null default 0,
  title text not null check (length(trim(title)) > 0), body text not null default '',
  status text not null default 'draft' check (status in ('draft','sent','signed','declined','void')),
  signed_at timestamptz, signed_by_name text,
  created_by uuid default auth.uid(), created_at timestamptz not null default now()
);
create index contracts_job on public.contracts (job_id);
create index contracts_lead on public.contracts (lead_id);
create index contracts_company on public.contracts (company_id);
alter table public.contracts enable row level security;
create policy read on public.contracts for select to authenticated using (company_id = (select my_company()) and (select my_role()) in ('owner','estimator','pm','accounting'));
create policy ins on public.contracts for insert to authenticated with check (company_id = (select my_company()) and (select my_role()) in ('owner','pm','estimator'));
create policy upd on public.contracts for update to authenticated using (company_id = (select my_company()) and (select my_role()) in ('owner','pm','estimator')) with check (company_id = (select my_company()));
create policy del on public.contracts for delete to authenticated using (company_id = (select my_company()) and (select my_role()) in ('owner','pm','estimator'));

-- A contract belongs to a project: a lead, the job it became, or both (one on a job carries the job's lead, so the
-- project's contracts are numbered together). Its wording is free while it is a draft and frozen once sent. It
-- moves forward only through contract_send and the customer's signature; anyone who may write it may void it.
create function public._contract_guard() returns trigger language plpgsql security definer set search_path = public as $$
begin
  if tg_op = 'INSERT' then
    if new.job_id is not null then
      if not exists (select 1 from jobs where id = new.job_id and company_id = new.company_id) then raise exception 'Job not found.'; end if;
      new.lead_id := (select lead_id from jobs where id = new.job_id);
    elsif not exists (select 1 from leads where id = new.lead_id and company_id = new.company_id) then raise exception 'Lead not found.';
    end if;
    new.number := coalesce((select max(number) from contracts where job_id = new.job_id or lead_id = new.lead_id), 0) + 1;
    new.status := 'draft'; new.signed_at := null; new.signed_by_name := null;
    return new;
  end if;
  if coalesce(current_setting('app.contract_decide', true), '') = '1' then return coalesce(new, old); end if;
  if tg_op = 'DELETE' then
    if old.status <> 'draft' then raise exception 'Only a draft contract can be deleted. Void it instead.'; end if;
    return old;
  end if;
  new.number := old.number; new.job_id := old.job_id; new.lead_id := old.lead_id; new.signed_at := old.signed_at; new.signed_by_name := old.signed_by_name;
  if new.status <> old.status and (new.status <> 'void' or old.status = 'signed') then
    raise exception 'Use Send for signature to move a contract forward. A signed contract stays as it is.';
  end if;
  if old.status <> 'draft' and (new.title <> old.title or new.body <> old.body) then
    raise exception 'This contract was %, so its wording can''t change. Void it and write a new one.', old.status;
  end if;
  if new.status = 'void' and old.status <> 'void' then
    update sign_links set revoked_at = now() where kind = 'contract' and ref_id = old.id and signed_at is null and revoked_at is null;
  end if;
  return new;
end $$;
create trigger contract_guard before insert or update or delete on public.contracts for each row
  when (coalesce(current_setting('app.demo_clear', true), '') <> '1') execute function public._contract_guard();

alter table public.sign_links drop constraint sign_links_kind_check;
alter table public.sign_links add constraint sign_links_kind_check check (kind in ('proposal','change_order','co_report','contract'));

create function public.contract_send(p_id uuid) returns text language plpgsql security definer set search_path = public as $$
declare k contracts; j jobs; l leads; c companies; v_token text;
begin
  perform _need('owner','pm','estimator');
  select * into k from contracts where id = p_id and company_id = my_company();
  if not found then raise exception 'Contract not found.'; end if;
  if k.status not in ('draft','sent') then raise exception 'This contract is %.', k.status; end if;
  if length(trim(k.body)) < 20 then raise exception 'Write the contract before sending it.'; end if;
  if k.body ~ '\{\{[a-z_ ]+\}\}' then raise exception 'Fill in the blanks still marked with {{ }} before sending.'; end if;
  select * into j from jobs where id = k.job_id; select * into l from leads where id = k.lead_id; select * into c from companies where id = k.company_id;
  update sign_links set revoked_at = now() where kind = 'contract' and ref_id = k.id and signed_at is null and revoked_at is null;
  insert into sign_links (company_id, kind, ref_id, snapshot) values (k.company_id, 'contract', k.id, jsonb_build_object(
    'title', k.title, 'number', k.number, 'body', k.body, 'job', coalesce(j.name, l.title), 'address', coalesce(j.address, l.address),
    'customer', (select name from customers where id = coalesce(j.customer_id, l.customer_id)),
    'sent_by', my_name(), 'sent_at', now(),
    'company', jsonb_build_object('name', c.name, 'phone', c.phone, 'email', c.email, 'address', c.address, 'license_no', c.license_no)))
  returning token into v_token;
  perform set_config('app.contract_decide', '1', true);
  update contracts set status = 'sent' where id = k.id;
  perform set_config('app.contract_decide', '', true);
  perform _log(k.company_id, case when k.job_id is not null then 'job' else 'lead' end, coalesce(k.job_id, k.lead_id), 'contract_sent', jsonb_build_object('number', k.number, 'title', k.title));
  return v_token;
end $$;

-- What a signature does: a proposal for a job (or for a lead that has since become a job) sets that job's
-- contract; a contract is marked signed or declined.
create or replace function public._sign_effect(p_kind text, p_ref uuid, p_company uuid, p_decision text, p_name text) returns void
language plpgsql security definer set search_path = public as $$
declare e estimates; co change_orders; k contracts; v_job uuid;
begin
  if p_kind = 'proposal' then
    update estimates set status = p_decision, accepted_at = case when p_decision = 'accepted' then now() end where id = p_ref returning * into e;
    if p_decision = 'accepted' and e.lead_id is not null then
      update leads set stage_id = coalesce((select id from lead_stages where company_id = p_company and is_won order by position limit 1), stage_id), closed_at = now() where id = e.lead_id;
    end if;
    insert into activity (company_id, entity, entity_id, action, detail, actor_name) values (p_company, 'estimate', p_ref, 'proposal_' || p_decision, jsonb_build_object('signer', p_name), p_name);
    perform _notify_roles(p_company, '{owner,estimator}', 'Proposal ' || p_decision || ': ' || e.name, p_name || ' ' || p_decision || ' the proposal.', '/estimates/' || p_ref);
    if p_decision = 'accepted' then
      v_job := e.job_id;
      if v_job is null and e.lead_id is not null then
        select id into v_job from jobs where lead_id = e.lead_id and company_id = p_company and estimate_id is null order by created_at limit 1;
        if v_job is not null then update estimates set job_id = v_job where id = e.id; end if;
      end if;
      if v_job is not null then perform _job_take_estimate(e.id); end if;
    end if;
  elsif p_kind = 'change_order' then
    perform _co_decide(p_ref, p_decision, p_name);
    select * into co from change_orders where id = p_ref;
    perform _notify_roles(p_company, '{owner,pm}', 'Change order ' || co.number || ' ' || co.status, p_name || ' responded to "' || co.title || '".', '/jobs/' || co.job_id);
  elsif p_kind = 'contract' then
    perform set_config('app.contract_decide', '1', true);
    update contracts set status = case when p_decision = 'accepted' then 'signed' else 'declined' end,
      signed_at = case when p_decision = 'accepted' then now() end, signed_by_name = p_name
    where id = p_ref and status = 'sent' returning * into k;
    perform set_config('app.contract_decide', '', true);
    if k.id is null then raise exception 'This contract can no longer be signed.'; end if;
    insert into activity (company_id, entity, entity_id, action, detail, actor_name)
    values (p_company, case when k.job_id is not null then 'job' else 'lead' end, coalesce(k.job_id, k.lead_id), 'contract_' || k.status, jsonb_build_object('number', k.number, 'title', k.title, 'by', p_name), p_name);
    perform _notify_roles(p_company, '{owner,pm,estimator}', 'Contract ' || k.status || ': ' || k.title, p_name || case when k.status = 'signed' then ' signed it.' else ' declined it.' end,
      case when k.job_id is not null then '/jobs/' || k.job_id else '/leads/' || k.lead_id end || '?tab=contracts');
  end if;
end $$;

-- Only a completion report is view-only; everything else on a link can be signed.
create or replace function public.sign_submit(p_token text, p_decision text, p_name text, p_title text, p_signature text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare s sign_links; v_ip text;
begin
  select * into s from sign_links where token = p_token for update;
  if not found then raise exception 'This link isn''t valid.'; end if;
  if s.kind = 'co_report' then raise exception 'This link is for viewing only.'; end if;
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

-- A signed document shows its signature.
create or replace function public.sign_get(p_token text) returns jsonb language plpgsql security definer set search_path = public as $$
declare s sign_links;
begin
  select * into s from sign_links where token = p_token;
  if not found then return jsonb_build_object('state', 'missing'); end if;
  if s.viewed_at is null then update sign_links set viewed_at = now() where token = p_token; end if;
  return jsonb_build_object('kind', s.kind, 'snapshot', s.snapshot,
    'state', case when s.signed_at is not null then s.decision when s.revoked_at is not null then 'revoked' when s.expires_at < now() then 'expired' else 'open' end,
    'signer_name', s.signer_name, 'signer_title', s.signer_title, 'signed_at', s.signed_at, 'signature', s.signature);
end $$;

revoke execute on function public._job_take_estimate(uuid), public._contract_guard(), public._lead_visit_tell(), public._job_from_lead() from public, anon, authenticated;
revoke execute on function public.estimate_start_for_job(uuid), public.contract_send(uuid), public.lead_log(uuid, text, text), public.lead_to_job(uuid) from public, anon;
grant execute on function public.estimate_start_for_job(uuid), public.contract_send(uuid), public.lead_log(uuid, text, text), public.lead_to_job(uuid) to authenticated, service_role;
revoke all on public.contract_templates, public.contracts, public.lead_files, public.lead_visits from anon;
