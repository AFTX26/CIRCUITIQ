-- Open work orders. From a job, an admin offers a piece of work to several crews or individuals (or all of them):
-- a rough-in or trim priced from the rate table, or anything else for a flat amount. Each one offered sees the
-- pay and accepts (with the date and time they would start) or declines. The admin awards it to one who accepted;
-- that creates the work order, scheduled with the winner, and closes the offer. Past its deadline an offer alerts
-- the admin who made it and stays open until it is awarded or withdrawn.
alter table public.work_orders drop constraint work_orders_phase_check;
alter table public.work_orders add constraint work_orders_phase_check check (phase in ('rough','trim','other'));

create table public.wo_offers (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies(id) on delete cascade,
  job_id uuid not null references public.jobs(id) on delete cascade,
  phase text not null check (phase in ('rough','trim','other')),
  title text not null check (length(trim(title)) > 0), scope text not null default '',
  amount numeric(12,2) check (amount is null or amount > 0),
  target_start date, deadline timestamptz, alerted_at timestamptz,
  status text not null default 'open' check (status in ('open','awarded','withdrawn')),
  work_order_id uuid references public.work_orders(id) on delete set null,
  created_by uuid default auth.uid(), created_name text not null default '', created_at timestamptz not null default now(),
  check ((phase = 'other') = (amount is not null))
);
create index wo_offers_job on public.wo_offers (job_id);
create index wo_offers_company on public.wo_offers (company_id, status);
create index wo_offers_wo on public.wo_offers (work_order_id);
create table public.wo_offer_crews (
  offer_id uuid not null references public.wo_offers(id) on delete cascade,
  crew_id uuid not null references public.crews(id) on delete cascade,
  response text check (response in ('accepted','declined')), start_at timestamptz, note text not null default '', responded_at timestamptz, responded_name text,
  primary key (offer_id, crew_id)
);
create index wo_offer_crews_crew on public.wo_offer_crews (crew_id);
alter table public.wo_offers enable row level security;        -- no policies: read and written through the functions below
alter table public.wo_offer_crews enable row level security;

-- What an offer would pay a crew: the flat amount, or the job's square feet at the crew's own rate or the company bracket.
create function public._offer_pay(o public.wo_offers, p_crew uuid) returns numeric language sql stable security definer set search_path = public as $$
  select case when o.phase = 'other' then o.amount else round(j.sqft_under_roof * coalesce(
      (select rate_per_sqft from crew_rates r where r.crew_id = p_crew and r.phase = o.phase and r.effective_on <= current_date and (r.customer_id is null or r.customer_id = j.customer_id)
         and (r.plan_name is null or r.plan_name = '' or lower(r.plan_name) = lower(coalesce(j.plan_name, '')))
       order by (r.customer_id is not null)::int + (coalesce(r.plan_name, '') <> '')::int desc, r.effective_on desc, r.created_at desc limit 1),
      _tier_rate(o.company_id, o.phase, j.sqft_under_roof, current_date)), 2) end
  from jobs j where j.id = o.job_id
$$;

create function public.wo_offer_create(p_job uuid, p jsonb) returns uuid language plpgsql security definer set search_path = public as $$
declare j jobs; v_phase text := coalesce(p->>'phase', 'other'); v_title text := left(trim(coalesce(p->>'title', '')), 120); v_id uuid; v_crews uuid[]; n int;
begin
  perform _need('owner','pm','scheduler');
  select * into j from jobs where id = p_job and company_id = my_company();
  if not found then raise exception 'Job not found.'; end if;
  if v_phase not in ('rough','trim','other') then raise exception 'Choose rough-in, trim or other work.'; end if;
  if v_phase <> 'other' and j.sqft_under_roof <= 0 then raise exception 'Enter the job''s square feet under roof first; rough-in and trim pay by the square foot.'; end if;
  if v_phase <> 'other' and exists (select 1 from work_orders where job_id = p_job and phase = v_phase and status <> 'void') then raise exception 'This house already has a work order for that phase.'; end if;
  if v_phase = 'other' and coalesce((p->>'amount')::numeric, 0) <= 0 then raise exception 'Enter what the work pays.'; end if;
  if length(v_title) = 0 then v_title := case v_phase when 'rough' then 'Rough-in' when 'trim' then 'Trim' else '' end; end if;
  if length(v_title) = 0 then raise exception 'Say what the work is.'; end if;
  select array_agg(c.id) into v_crews from crews c where c.company_id = j.company_id and c.status <> 'inactive' and (v_phase = 'other' or v_phase = any(c.phases))
    and (jsonb_typeof(p->'crews') is distinct from 'array' or jsonb_array_length(p->'crews') = 0 or c.id::text in (select jsonb_array_elements_text(p->'crews')));
  n := coalesce(array_length(v_crews, 1), 0);
  if n = 0 then raise exception 'Nobody to offer it to. Choose at least one crew or individual who does this kind of work.'; end if;
  insert into wo_offers (company_id, job_id, phase, title, scope, amount, target_start, deadline, created_name)
  values (j.company_id, p_job, v_phase, v_title, left(trim(coalesce(p->>'scope', '')), 8000), case when v_phase = 'other' then (p->>'amount')::numeric end,
    nullif(p->>'target_start', '')::date, nullif(p->>'deadline', '')::timestamptz, my_name())
  returning id into v_id;
  insert into wo_offer_crews (offer_id, crew_id) select v_id, unnest(v_crews);
  insert into notifications (company_id, user_id, title, body, link)
  select j.company_id, pr.id, 'Work offered: ' || v_title, j.name || case when j.address <> '' then ' at ' || j.address else '' end || '. Open it to see the pay and accept or decline.', '/crew'
  from profiles pr where pr.company_id = j.company_id and pr.active and pr.role = 'crew_lead' and pr.crew_id = any(v_crews);
  perform _log(j.company_id, 'job', p_job, 'work_offered', jsonb_build_object('title', v_title, 'to', n));
  return v_id;
end $$;

-- The office: a job's offers (or every open one) with each response. A crew: the open offers made to it, with its pay.
-- An office call also sends the one-time alert for offers past their deadline.
create function public.wo_offer_list(p_job uuid default null) returns jsonb language plpgsql security definer set search_path = public as $$
declare v_office boolean := has_role('owner','pm','scheduler','accounting'); v_money boolean := has_role('owner','pm','accounting'); o wo_offers;
begin
  if my_company() is null then raise exception 'Not available.' using errcode = '42501'; end if;
  if v_office then
    for o in select * from wo_offers where company_id = my_company() and status = 'open' and deadline < now() and alerted_at is null loop
      update wo_offers set alerted_at = now() where id = o.id;
      insert into notifications (company_id, user_id, title, body, link) select o.company_id, o.created_by, 'No one awarded yet: ' || o.title,
        'The deadline passed. ' || (select count(*) from wo_offer_crews where offer_id = o.id and response = 'accepted') || ' accepted so far. It stays open until you award or withdraw it.', '/jobs/' || o.job_id || '?tab=schedule'
      where o.created_by is not null;
    end loop;
    return (select coalesce(jsonb_agg(jsonb_build_object('id', o2.id, 'job_id', o2.job_id, 'job', j.name, 'phase', o2.phase, 'title', o2.title, 'scope', o2.scope, 'amount', case when v_money or has_role('scheduler') then o2.amount end,
        'target_start', o2.target_start, 'deadline', o2.deadline, 'status', o2.status, 'work_order_id', o2.work_order_id, 'by', o2.created_name, 'at', o2.created_at,
        'crews', (select jsonb_agg(jsonb_build_object('crew_id', c.id, 'crew', c.name, 'response', oc.response, 'start_at', oc.start_at, 'note', oc.note, 'pay', _offer_pay(o2, c.id)) order by oc.responded_at nulls last, c.name)
                  from wo_offer_crews oc join crews c on c.id = oc.crew_id where oc.offer_id = o2.id)) order by o2.created_at desc), '[]')
      from wo_offers o2 join jobs j on j.id = o2.job_id where o2.company_id = my_company() and (o2.job_id = p_job or (p_job is null and o2.status = 'open')));
  end if;
  return (select coalesce(jsonb_agg(jsonb_build_object('id', o2.id, 'job', j.name, 'address', j.address, 'city', j.city, 'phase', o2.phase, 'title', o2.title, 'scope', o2.scope, 'pay', _offer_pay(o2, oc.crew_id),
      'sqft', case when o2.phase <> 'other' then j.sqft_under_roof end, 'target_start', o2.target_start, 'deadline', o2.deadline, 'response', oc.response, 'start_at', oc.start_at) order by o2.created_at desc), '[]')
    from wo_offers o2 join jobs j on j.id = o2.job_id join wo_offer_crews oc on oc.offer_id = o2.id
    where o2.company_id = my_company() and o2.status = 'open' and oc.crew_id = my_crew() and my_role() = 'crew_lead');
end $$;

create function public.wo_offer_respond(p_offer uuid, p_accept boolean, p_start timestamptz default null, p_note text default '') returns void language plpgsql security definer set search_path = public as $$
declare o wo_offers;
begin
  select o2.* into o from wo_offers o2 join wo_offer_crews oc on oc.offer_id = o2.id where o2.id = p_offer and o2.company_id = my_company() and oc.crew_id = my_crew() and my_role() = 'crew_lead';
  if not found then raise exception 'That work wasn''t offered to you.' using errcode = '42501'; end if;
  if o.status <> 'open' then raise exception 'This work is no longer open.'; end if;
  if p_accept and p_start is null then raise exception 'Give the date and time you would start.'; end if;
  update wo_offer_crews set response = case when p_accept then 'accepted' else 'declined' end, start_at = case when p_accept then p_start end, note = left(trim(coalesce(p_note, '')), 500),
    responded_at = now(), responded_name = my_name() where offer_id = p_offer and crew_id = my_crew();
  insert into notifications (company_id, user_id, title, body, link)
  select o.company_id, o.created_by, (select name from crews where id = my_crew()) || case when p_accept then ' accepted: ' else ' declined: ' end || o.title,
    case when p_accept then 'They can start ' || to_char(p_start at time zone 'America/Chicago', 'Dy Mon FMDD, FMHH12:MI AM') || '. Award it from the job.' else 'No action needed.' end, '/jobs/' || o.job_id || '?tab=schedule'
  where o.created_by is not null;
end $$;

-- Award to one who accepted: the work order is created and scheduled with them, the offer closes, everyone is told.
create function public.wo_offer_award(p_offer uuid, p_crew uuid) returns uuid language plpgsql security definer set search_path = public as $$
declare o wo_offers; oc wo_offer_crews; j jobs; c crews; co companies; v_wo uuid; b text[]; v_builder text; v_day date;
begin
  perform _need('owner','pm','scheduler');
  select * into o from wo_offers where id = p_offer and company_id = my_company() for update;
  if not found then raise exception 'Offer not found.'; end if;
  if o.status <> 'open' then raise exception 'This offer is already %.', o.status; end if;
  select * into oc from wo_offer_crews where offer_id = p_offer and crew_id = p_crew;
  if not found or oc.response is distinct from 'accepted' then raise exception 'Award it to someone who accepted.'; end if;
  select * into j from jobs where id = o.job_id; select * into c from crews where id = p_crew; select * into co from companies where id = o.company_id;
  v_day := (oc.start_at at time zone 'America/Chicago')::date;
  if o.phase <> 'other' then
    v_wo := wo_create(o.job_id, p_crew, o.phase, v_day, v_day, o.scope);
  else
    b := crew_compliance(p_crew);
    if array_length(b, 1) > 0 then raise exception '% can''t be sent work yet: %', c.name, array_to_string(b, '; '); end if;
    select name into v_builder from customers where id = j.customer_id;
    insert into work_orders (company_id, number, job_id, crew_id, phase, job_number, job_name, address, city, subdivision, lot, builder_name, plan_name, scope, checklist,
      sqft, rate, base_amount, total_amount, holdback_pct, holdback_amount, target_start, target_end)
    values (j.company_id, _next_no(j.company_id, 'work_order'), j.id, c.id, 'other', j.number, j.name, j.address, j.city, j.subdivision, j.lot, coalesce(v_builder, ''), j.plan_name,
      o.title || case when o.scope <> '' then E'\n\n' || o.scope else '' end, '[]', 1, o.amount, o.amount, o.amount, co.holdback_pct, round(o.amount * co.holdback_pct / 100, 2), v_day, v_day)
    returning id into v_wo;
  end if;
  update work_orders set status = 'scheduled', sent_at = now(), responded_at = oc.responded_at, accepted_at = oc.responded_at, accepted_name = oc.responded_name, scheduled_start = v_day, scheduled_end = v_day where id = v_wo;
  update wo_offers set status = 'awarded', work_order_id = v_wo where id = p_offer;
  insert into notifications (company_id, user_id, title, body, link)
  select o.company_id, pr.id, case when pr.crew_id = p_crew then 'You got it: ' else 'Went to someone else: ' end || o.title,
    case when pr.crew_id = p_crew then j.name || ', starting ' || to_char(v_day, 'Dy Mon FMDD') || '. It is on your schedule.' else j.name || ' was awarded to another crew.' end, case when pr.crew_id = p_crew then '/crew/work-orders/' || v_wo else '/crew' end
  from profiles pr join wo_offer_crews x on x.crew_id = pr.crew_id and x.offer_id = p_offer where pr.active and pr.role = 'crew_lead' and (pr.crew_id = p_crew or x.response = 'accepted');
  perform _log(o.company_id, 'work_order', v_wo, 'awarded', jsonb_build_object('crew', c.name, 'offer', o.title));
  return v_wo;
end $$;

create function public.wo_offer_withdraw(p_offer uuid) returns void language plpgsql security definer set search_path = public as $$
begin
  perform _need('owner','pm','scheduler');
  update wo_offers set status = 'withdrawn' where id = p_offer and company_id = my_company() and status = 'open';
  if not found then raise exception 'Only an open offer can be withdrawn.'; end if;
end $$;

revoke execute on function public._offer_pay(public.wo_offers, uuid) from public, anon, authenticated;
revoke execute on function public.wo_offer_create(uuid, jsonb), public.wo_offer_list(uuid), public.wo_offer_respond(uuid, boolean, timestamptz, text), public.wo_offer_award(uuid, uuid), public.wo_offer_withdraw(uuid) from public, anon;
grant execute on function public.wo_offer_create(uuid, jsonb), public.wo_offer_list(uuid), public.wo_offer_respond(uuid, boolean, timestamptz, text), public.wo_offer_award(uuid, uuid), public.wo_offer_withdraw(uuid) to authenticated, service_role;
revoke all on public.wo_offers, public.wo_offer_crews from anon, authenticated;
