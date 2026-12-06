-- Sample data: one click fills a company with a builder's worth of houses at every stage (lead, estimate, signed job,
-- work orders from "sent" to "paid", crew pay, builder billing, costs), and one click takes it all out again.
-- Office steps go through the same functions the app uses. Crew-side steps (accept, complete, confirm pay) are written
-- directly, because the sample crews have no logins. Every row the loader creates is listed in demo_rows.

create table public.demo_rows (
  company_id uuid not null references public.companies(id) on delete cascade,
  tbl text not null, id uuid not null, primary key (tbl, id)
);
create index demo_rows_company on public.demo_rows (company_id);
alter table public.demo_rows enable row level security;   -- no policies: only the functions below touch it

create function public._demo_mark(p_tbl text, p_id uuid) returns uuid language plpgsql security definer set search_path = public as $$
begin
  insert into demo_rows (company_id, tbl, id) values (my_company(), p_tbl, p_id) on conflict do nothing;
  return p_id;
end $$;

-- One house: lead, priced estimate, signed proposal, job. Quantities scale with the square footage.
create function public._demo_house(p_cust uuid, p_name text, p_address text, p_city text, p_sub text, p_lot text, p_plan text,
  p_living numeric, p_garage numeric, p_porch numeric, p_patio numeric, p_signer text, p_start date, p_sign boolean default true) returns uuid
language plpgsql security definer set search_path = public as $$
declare v_lead uuid; v_est uuid; v_job uuid; v_tok text; k numeric := (p_living + p_garage + p_porch + p_patio) / 2550.0;
  sig constant text := 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';
begin
  insert into leads (customer_id, title, address, city, plan_name, source, est_value, stage_id)
  values (p_cust, p_name, p_address, p_city, p_plan, 'Builder bid list', round(4.2 * (p_living + p_garage + p_porch + p_patio), -2),
    (select id from lead_stages where company_id = my_company() and not is_won and not is_lost order by position desc limit 1))
  returning id into v_lead;
  perform _demo_mark('leads', v_lead);
  insert into estimates (lead_id, customer_id, name, address, city, plan_name, sqft_living, sqft_garage, sqft_porch, sqft_patio,
    labor_rate, burden_pct, overhead_pct, profit_pct, tax_pct, permit_fee, inclusions, exclusions)
  values (v_lead, p_cust, p_name, p_address, p_city, p_plan, p_living, p_garage, p_porch, p_patio, 38, 22, 10, 12, 8.25, 185,
    'Rough-in, service and trim per plan. Devices and plates in white. Permit and inspections.',
    'Light fixtures, fans and appliances supplied by the builder. Low-voltage beyond the drops listed. Trenching.')
  returning id into v_est;
  perform _demo_mark('estimates', v_est);
  insert into estimate_lines (estimate_id, position, assembly_id, description, phase, cost_code_id, qty, unit, material_cost, labor_hours)
  select v_est, row_number() over (order by a.phase, a.name), a.id, a.name, a.phase, a.cost_code_id,
    case when a.name like '200A%' then 1 else greatest(round(q.qty * k), 1) end, a.unit, a.material_cost, a.labor_hours
  from assemblies a join demo_rows d on d.tbl = 'assemblies' and d.id = a.id and d.company_id = a.company_id
  join (values ('Receptacle box and wire, rough', 72), ('Switch box and wire, rough', 38), ('Recessed can housing, rough', 34), ('Fan-rated ceiling box, rough', 6),
    ('240V appliance circuit, rough', 5), ('200A service and panel', 1), ('Low-voltage drop (data/TV)', 10), ('Device and plate, trim', 110),
    ('Recessed trim and lamp', 34), ('Light fixture hang (builder supplied)', 14), ('Ceiling fan hang', 6), ('Smoke/CO detector', 8)) q(name, qty) on q.name = a.name
  where a.company_id = my_company();
  if not p_sign then return v_est; end if;
  v_tok := proposal_publish(v_est);
  perform sign_submit(v_tok, 'accepted', p_signer, 'Purchasing', sig);
  v_job := job_create_from_estimate(v_est);
  update jobs set subdivision = p_sub, lot = p_lot, start_date = p_start, pm_id = auth.uid() where id = v_job;
  insert into permits (job_id, kind, number, authority, status, applied_on, issued_on, fee)
  values (v_job, 'Electrical', 'E-' || to_char(p_start, 'YY') || '-' || lpad((1000 + (random() * 8000)::int)::text, 5, '0'), 'City of ' || p_city, 'issued', p_start - 12, p_start - 5, 185);
  return _demo_mark('jobs', v_job);
end $$;

-- One crew work order, taken as far as p_upto: draft, sent, proposed, declined, scheduled, complete, invoiced or confirmed.
create function public._demo_wo(p_job uuid, p_crew uuid, p_phase text, p_start date, p_upto text, p_lead text) returns uuid
language plpgsql security definer set search_path = public as $$
declare v uuid; v_ins uuid; v_inv uuid; co uuid := my_company();
begin
  update job_phases set ready = true, ready_note = 'Builder confirmed the house is ready.' where job_id = p_job and phase = p_phase;
  v := wo_create(p_job, p_crew, p_phase, p_start, p_start + case p_phase when 'rough' then 3 else 1 end,
    case p_phase when 'rough' then 'Rough-in per plan and the builder''s electrical spec. Service and panel by our own crew.'
      else 'Trim-out per plan. Builder-supplied fixtures and fans are in the garage.' end);
  if p_upto = 'draft' then return v; end if;
  -- wo_send needs a crew lead login to notify; the sample crews have none, so the send is written directly.
  update work_orders set status = 'sent', sent_at = now(), expires_at = now() + make_interval(hours => (select response_window_hours from companies where id = co)) where id = v;
  perform _log(co, 'work_order', v, 'sent', '{}');
  if p_upto = 'sent' then return v; end if;
  if p_upto = 'proposed' then
    update work_orders set status = 'date_proposed', responded_at = now(), response_note = 'Finishing another house first.', proposed_start = p_start + 4 where id = v;
    perform _log(co, 'work_order', v, 'date_proposed', jsonb_build_object('date', p_start + 4, 'note', 'Finishing another house first.'));
    return v;
  elsif p_upto = 'declined' then
    update work_orders set status = 'declined', responded_at = now(), response_note = 'Booked solid that week.' where id = v;
    perform _log(co, 'work_order', v, 'declined', jsonb_build_object('note', 'Booked solid that week.'));
    return v;
  end if;
  update work_orders set status = 'scheduled', responded_at = now(), accepted_at = now(), accepted_name = p_lead,
    scheduled_start = target_start, scheduled_end = target_end where id = v;
  perform _log(co, 'work_order', v, 'accepted', jsonb_build_object('by', p_lead));
  if p_upto = 'scheduled' then return v; end if;
  update work_orders set status = 'complete', completed_note = 'Done and cleaned up. Ready for inspection.',
    completed_at = least(now(), (target_end + time '15:30') at time zone 'America/Chicago'),
    checklist = (select coalesce(jsonb_agg(x || '{"done":true}'::jsonb), '[]') from jsonb_array_elements(checklist) x) where id = v;
  perform _log(co, 'work_order', v, 'completed', jsonb_build_object('note', 'Done and cleaned up. Ready for inspection.'));
  if p_upto = 'complete' then return v; end if;
  insert into inspections (job_id, kind, scheduled_for, result, inspector)
  values (p_job, case p_phase when 'rough' then 'rough' else 'final' end, least(current_date, p_start + 5), 'passed', 'City inspector') returning id into v_ins;
  v_inv := wo_approve(v, v_ins);
  if p_upto = 'invoiced' then return v; end if;
  update crew_invoices set status = 'confirmed', confirmed_at = now(), waiver_name = p_lead, waiver_signed_at = now(),
    waiver_text = 'Sample conditional waiver and release on progress payment. Replace with your attorney''s wording under Settings.' where id = v_inv;
  return v;
end $$;

create function public.demo_status() returns jsonb language sql stable security definer set search_path = public as $$
  select jsonb_build_object('loaded', count(*) > 0, 'jobs', count(*) filter (where tbl = 'jobs'), 'crews', count(*) filter (where tbl = 'crews'))
  from demo_rows where company_id = my_company() and has_role('owner','estimator','pm','scheduler','accounting')
$$;

create function public.demo_load() returns jsonb language plpgsql security definer set search_path = public as $$
declare co uuid := my_company(); me uuid := auth.uid(); d date := current_date;
  b1 uuid; b2 uuid; h1 uuid; r1 uuid; r2 uuid; r3 uuid; t1 uuid; ja uuid; jb uuid; jc uuid; jd uuid; je uuid; jf uuid; jg uuid; jh uuid;
  w uuid; v uuid; j jsonb; cc record;
begin
  perform _need('owner');
  if exists (select 1 from demo_rows where company_id = co) then raise exception 'Sample data is already loaded. Remove it first to load a fresh set.'; end if;

  -- builders, contacts
  insert into customers (name, kind, phone, email, address, notes) values ('Bluebonnet Homes', 'builder', '(972) 555-0142', 'purchasing@bluebonnet.example', '4100 Preston Rd, Frisco, TX', 'Production builder. Pays net 10 from invoice.') returning id into b1;
  insert into customers (name, kind, phone, email, address, notes) values ('Lone Star Custom Builders', 'builder', '(214) 555-0177', 'office@lonestarcustom.example', '812 Main St, Celina, TX', 'Custom homes, 8 to 10 starts a year.') returning id into b2;
  insert into customers (name, kind, phone, email, address) values ('Dana and Chris Whitfield', 'homeowner', '(469) 555-0119', 'whitfield@family.example', '2207 Elm Hollow Dr, McKinney, TX') returning id into h1;
  perform _demo_mark('customers', b1); perform _demo_mark('customers', b2); perform _demo_mark('customers', h1);
  insert into contacts (customer_id, name, title, phone, email) values
    (b1, 'Bo Builder', 'Purchasing manager', '(972) 555-0143', 'bo@bluebonnet.example'), (b1, 'Sandy Ortiz', 'Superintendent, Sage Meadow', '(972) 555-0158', 'sandy@bluebonnet.example'),
    (b2, 'Wade Harlan', 'Owner', '(214) 555-0177', 'wade@lonestarcustom.example');

  -- price book and extras
  for cc in select * from (values
    ('Receptacle box and wire, rough', 'rough', 6.50, 0.30, '110'), ('Switch box and wire, rough', 'rough', 5.75, 0.28, '110'),
    ('Recessed can housing, rough', 'rough', 11.00, 0.35, '110'), ('Fan-rated ceiling box, rough', 'rough', 14.50, 0.45, '110'),
    ('240V appliance circuit, rough', 'rough', 68.00, 1.50, '110'), ('Low-voltage drop (data/TV)', 'rough', 9.00, 0.25, '110'),
    ('200A service and panel', 'service', 1150.00, 9.00, '300'), ('Device and plate, trim', 'trim', 3.25, 0.12, '210'),
    ('Recessed trim and lamp', 'trim', 9.50, 0.15, '210'), ('Light fixture hang (builder supplied)', 'trim', 2.00, 0.50, '210'),
    ('Ceiling fan hang', 'trim', 4.00, 0.90, '210'), ('Smoke/CO detector', 'trim', 24.00, 0.25, '210')) x(name, phase, mat, hrs, code) loop
    insert into assemblies (name, category, phase, unit, material_cost, labor_hours, cost_code_id)
    values (cc.name, 'Residential', cc.phase, 'ea', cc.mat, cc.hrs, (select id from cost_codes where company_id = co and code = cc.code)) returning id into v;
    perform _demo_mark('assemblies', v);
  end loop;
  for cc in select * from (values ('Extra recessed can', 'ea', 14.00), ('Extra 240V circuit', 'ea', 85.00), ('Fan brace added after rough', 'ea', 22.00), ('Extra exterior GFCI', 'ea', 28.00)) x(name, unit, price) loop
    insert into adders (name, unit, price) values (cc.name, cc.unit, cc.price) returning id into v; perform _demo_mark('adders', v);
  end loop;

  -- crews: two rough-in, one trim (all onboarded), and one still onboarding
  insert into crews (name, legal_name, contact_name, phone, email, phases, notes) values ('Rough Riders Electric', 'Rough Riders Electric LLC', 'Lou Medina', '(469) 555-0101', 'lou@roughriders.example', '{rough}', 'Four-man crew. Strong on two-story plans.') returning id into r1;
  insert into crews (name, legal_name, contact_name, phone, email, phases) values ('Trinity Rough-In', 'Trinity Rough-In LLC', 'Marcus Bell', '(972) 555-0110', 'marcus@trinityroughin.example', '{rough}') returning id into r2;
  insert into crews (name, legal_name, contact_name, phone, email, phases) values ('Lone Star Trim', 'Lone Star Trim Co.', 'Lee Tran', '(214) 555-0122', 'lee@lonestartrim.example', '{trim}') returning id into t1;
  insert into crews (name, legal_name, contact_name, phone, email, phases, notes) values ('Hill Country Electric', 'Hill Country Electric LLC', 'Jesse Ruiz', '(512) 555-0133', 'jesse@hillcountryelectric.example', '{rough,trim}', 'New crew. Waiting on their insurance certificate and signed agreement.') returning id into r3;
  perform _demo_mark('crews', r1); perform _demo_mark('crews', r2); perform _demo_mark('crews', t1); perform _demo_mark('crews', r3);
  insert into crew_members (crew_id, name, license_type, license_no, license_expires) values
    (r1, 'Lou Medina', 'Journeyman', 'J-104482', d + 410), (r1, 'Rafa Soto', 'Apprentice', 'A-221904', d + 280), (r2, 'Marcus Bell', 'Journeyman', 'J-098117', d + 195),
    (t1, 'Lee Tran', 'Journeyman', 'J-112350', d + 330), (t1, 'Kim Tran', 'Apprentice', 'A-230417', d + 150), (r3, 'Jesse Ruiz', 'Master', 'M-045520', d + 500);
  insert into crew_documents (crew_id, kind, name, path, expires_on, status) values
    (r1, 'w9', 'W-9 (sample).pdf', co || '/crews/' || r1 || '/sample-w9.pdf', null, 'approved'), (r1, 'coi', 'Certificate of insurance (sample).pdf', co || '/crews/' || r1 || '/sample-coi.pdf', d + 240, 'approved'),
    (r2, 'w9', 'W-9 (sample).pdf', co || '/crews/' || r2 || '/sample-w9.pdf', null, 'approved'), (r2, 'coi', 'Certificate of insurance (sample).pdf', co || '/crews/' || r2 || '/sample-coi.pdf', d + 120, 'approved'),
    (t1, 'w9', 'W-9 (sample).pdf', co || '/crews/' || t1 || '/sample-w9.pdf', null, 'approved'), (t1, 'coi', 'Certificate of insurance (sample).pdf', co || '/crews/' || t1 || '/sample-coi.pdf', d + 21, 'approved'),
    (r3, 'w9', 'W-9 (sample).pdf', co || '/crews/' || r3 || '/sample-w9.pdf', null, 'approved'), (r3, 'coi', 'Certificate of insurance (sample).pdf', co || '/crews/' || r3 || '/sample-coi.pdf', d + 300, 'submitted');
  perform set_config('app.crew_sign', '1', true);
  update crews c set agreement_signed_at = now() - interval '60 days', agreement_signer = c.contact_name,
    agreement_text = 'Sample master subcontract agreement. Replace with your attorney''s wording under Settings.' where id in (r1, r2, t1);
  perform set_config('app.crew_sign', '', true);
  update crews set status = 'active' where id in (r1, r2, t1);
  insert into crew_rates (crew_id, phase, rate_per_sqft, effective_on) values (r1, 'rough', 0.85, d - 400), (r2, 'rough', 0.82, d - 400), (t1, 'trim', 0.45, d - 400),
    (r3, 'rough', 0.80, d - 30), (r3, 'trim', 0.42, d - 30);
  insert into crew_rates (crew_id, phase, rate_per_sqft, effective_on, customer_id) values (r1, 'rough', 0.92, d - 200, b2);   -- custom homes pay more

  -- houses, oldest first
  ja := _demo_house(b1, 'Lot 14 Sage Meadow', '1414 Sage Meadow Ln', 'Celina', 'Sage Meadow', '14', 'The Pecan', 2000, 400, 100, 50, 'Bo Builder', d - 70);
  jb := _demo_house(b1, 'Lot 22 Sage Meadow', '1422 Sage Meadow Ln', 'Celina', 'Sage Meadow', '22', 'The Live Oak', 2480, 440, 120, 80, 'Bo Builder', d - 45);
  jc := _demo_house(b1, 'Lot 7 Cedar Ridge', '707 Cedar Ridge Ct', 'Prosper', 'Cedar Ridge', '7', 'The Mesquite', 1780, 400, 60, 0, 'Bo Builder', d - 20);
  jd := _demo_house(b1, 'Lot 9 Cedar Ridge', '709 Cedar Ridge Ct', 'Prosper', 'Cedar Ridge', '9', 'The Pecan', 2000, 400, 100, 50, 'Bo Builder', d - 6);
  je := _demo_house(b2, 'Harlan Ranch custom', '3300 County Road 88', 'Gunter', '', '', 'Custom', 3350, 720, 280, 240, 'Wade Harlan', d - 4);
  jf := _demo_house(b1, 'Lot 31 Sage Meadow', '1431 Sage Meadow Ln', 'Celina', 'Sage Meadow', '31', 'The Live Oak', 2480, 440, 120, 80, 'Bo Builder', d + 3);
  jg := _demo_house(b2, 'Lot 3 Preston Trails', '303 Preston Trails Dr', 'Celina', 'Preston Trails', '3', 'Custom', 2900, 600, 180, 120, 'Wade Harlan', d - 30);
  jh := _demo_house(b1, 'Lot 18 Sage Meadow', '1418 Sage Meadow Ln', 'Celina', 'Sage Meadow', '18', 'The Mesquite', 1780, 400, 60, 0, 'Bo Builder', d - 15);

  -- crew work orders. A, B and G are confirmed for pay first so one payment run can pick them up.
  perform _demo_wo(ja, r1, 'rough', d - 60, 'confirmed', 'Lou Medina');
  perform _demo_wo(ja, t1, 'trim', d - 22, 'confirmed', 'Lee Tran');
  perform _demo_wo(jb, r2, 'rough', d - 36, 'confirmed', 'Marcus Bell');
  j := payment_run_create(d - 3);
  perform payment_run_pay(_demo_mark('payment_runs', (j->>'run')::uuid), 'ACH', 'Sample batch 1001');
  perform _demo_wo(jb, t1, 'trim', d + 4, 'scheduled', 'Lee Tran');
  perform _demo_wo(jg, r1, 'rough', d - 24, 'confirmed', 'Lou Medina');                 -- confirmed, waiting for the next payment run
  perform _demo_wo(jh, r2, 'rough', d - 10, 'invoiced', 'Marcus Bell');                 -- approved, crew hasn't confirmed yet
  w := _demo_wo(jc, r1, 'rough', d - 5, 'complete', 'Lou Medina');                      -- complete, waiting for the office to approve
  insert into work_order_adders (company_id, work_order_id, adder_id, name, unit, qty, unit_price, amount, status, note)
  select co, w, a.id, a.name, a.unit, 4, a.price, 4 * a.price, 'requested', 'Buyer added four cans in the game room.' from adders a where a.company_id = co and a.name = 'Extra recessed can';
  perform _demo_wo(jd, r2, 'rough', d + 5, 'sent', 'Marcus Bell');                      -- sent, no answer yet
  perform _demo_wo(je, r1, 'rough', d + 8, 'proposed', 'Lou Medina');                   -- crew offered another date
  update job_phases set ready = true, ready_note = 'Framing inspection passed.' where job_id = jf and phase = 'rough';   -- ready, nobody assigned

  -- what the builder has been billed
  for cc in select * from (values (ja, 'Rough-in draw (50%)', 0.5, d - 52, 'paid'), (ja, 'Final draw (50%)', 0.5, d - 16, 'paid'),
    (jb, 'Rough-in draw (50%)', 0.5, d - 28, 'sent'), (jg, 'Rough-in draw (50%)', 0.5, d - 14, 'sent')) x(job, title, share, issued, st) loop
    insert into invoices (job_id, title, issue_date, due_date) values (cc.job, cc.title, cc.issued, cc.issued + 10) returning id into v;
    insert into invoice_lines (invoice_id, description, amount) select v, cc.title || ', ' || name, case when cc.title like 'Final%' then contract_amount - round(contract_amount * cc.share, 2) else round(contract_amount * cc.share, 2) end from jobs where id = cc.job;
    update invoices set status = 'sent' where id = v;
    if cc.st = 'paid' then update invoices set status = 'paid', paid_on = cc.issued + 9, paid_reference = 'Check ' || (4100 + (random() * 800)::int) where id = v; end if;
  end loop;

  -- material bought for each house that has started
  insert into job_costs (job_id, phase, cost_code_id, kind, vendor, description, amount, cost_date)
  select h.id, x.phase, (select id from cost_codes where company_id = co and code = x.code), 'material', x.vendor, x.descr,
    round((x.per_sqft * h.sqft_under_roof * (0.94 + random() * 0.14))::numeric, 2), h.start_date + x.days
  from jobs h join (values ('rough', '110', 'Elliott Electric Supply', 'Wire, boxes and can housings', 0.62, 2, 'rough_in'), ('service', '300', 'Elliott Electric Supply', 'Panel, breakers and service gear', 0.47, 6, 'rough_in'),
    ('trim', '210', 'CED Dallas', 'Devices, plates, trims and detectors', 0.38, 36, 'final')) x(phase, code, vendor, descr, per_sqft, days, from_status)
    on (x.from_status = 'rough_in' and h.status <> 'pre_construction') or (x.from_status = 'final' and h.status in ('final', 'closed'))
  where h.id in (ja, jb, jc, jg, jh);

  -- an approved change order
  insert into change_orders (job_id, title, description, amount) values (jb, 'Add four cans in the game room', 'Buyer upgrade, priced per can installed.', 380) returning id into v;
  perform change_order_approve(v, 'Bo Builder');

  -- the owner's own time on two houses (in-house service and panel work)
  insert into time_entries (company_id, employee_id, job_id, phase, cost_code_id, clock_in, clock_out, note)
  select co, me, x.job, 'service', (select id from cost_codes where company_id = co and code = '300'), (x.day + time '07:30') at time zone 'America/Chicago', (x.day + time '07:30' + x.hrs) at time zone 'America/Chicago', 'Sample entry: set the panel and made up the service.'
  from (values (ja, d - 55, interval '6 hours'), (jb, d - 31, interval '7 hours 30 minutes'), (jg, d - 19, interval '8 hours')) x(job, day, hrs);
  update time_entries set hourly_cost = 42, approved_by = me, approved_at = now() where company_id = co and note like 'Sample entry:%';

  -- open sales: a proposal out for signature, a draft estimate, a new lead and a lost one
  v := _demo_house(b2, 'Lot 12 Preston Trails', '312 Preston Trails Dr', 'Celina', 'Preston Trails', '12', 'Custom', 3100, 640, 200, 160, '', d, false);
  perform proposal_publish(v);
  perform _demo_house(b1, 'Lot 40 Sage Meadow', '1440 Sage Meadow Ln', 'Celina', 'Sage Meadow', '40', 'The Pecan', 2000, 400, 100, 50, '', d, false);
  insert into leads (customer_id, title, address, city, source, est_value, next_follow_up, notes, stage_id) values
    (h1, 'Whitfield kitchen remodel and panel upgrade', '2207 Elm Hollow Dr', 'McKinney', 'Website', 6800, d + 2, 'Wants a 200A upgrade and under-cabinet lighting. Walk the house Thursday.', (select id from lead_stages where company_id = co and not is_won and not is_lost order by position limit 1)) returning id into v;
  perform _demo_mark('leads', v);
  insert into leads (customer_id, title, city, source, est_value, lost_reason, closed_at, stage_id) values
    (b2, 'Harlan spec house, Gunter', 'Gunter', 'Referral', 14500, 'Went with a lower bid.', now() - interval '12 days', (select id from lead_stages where company_id = co and is_lost order by position limit 1)) returning id into v;
  perform _demo_mark('leads', v);

  delete from notifications where company_id = co and created_at = now();   -- loading shouldn't ring the bell 40 times
  return demo_status();
end $$;

create function public.demo_clear() returns jsonb language plpgsql security definer set search_path = public as $$
declare co uuid := my_company(); v_jobs uuid[]; v_wos uuid[];
begin
  perform _need('owner');
  select coalesce(array_agg(id), '{}') into v_jobs from demo_rows where company_id = co and tbl = 'jobs';
  select coalesce(array_agg(id), '{}') into v_wos from work_orders where job_id = any(v_jobs);
  perform set_config('app.demo_clear', '1', true);
  delete from activity a where a.company_id = co and (a.entity_id = any(v_jobs) or a.entity_id = any(v_wos) or a.entity_id in (select id from demo_rows where company_id = co)
    or a.entity_id in (select id from crew_invoices where work_order_id = any(v_wos)) or a.entity_id in (select id from invoices where job_id = any(v_jobs)));
  delete from sign_links l where l.company_id = co and (l.ref_id in (select id from demo_rows where tbl = 'estimates') or l.ref_id in (select id from change_orders where job_id = any(v_jobs)));
  delete from time_entries where job_id = any(v_jobs);
  delete from crew_invoices where work_order_id = any(v_wos);
  delete from payment_runs p where p.company_id = co and p.id in (select id from demo_rows where tbl = 'payment_runs') and not exists (select 1 from crew_invoices i where i.payment_run_id = p.id);
  delete from invoices where job_id = any(v_jobs);
  delete from pay_apps where job_id = any(v_jobs);
  delete from work_orders where id = any(v_wos);
  delete from jobs where id = any(v_jobs);
  delete from estimates where company_id = co and id in (select id from demo_rows where tbl = 'estimates');
  delete from leads where company_id = co and id in (select id from demo_rows where tbl = 'leads');
  -- Sample crews, builders, price-book items and extras go too, unless real work has been attached to them since.
  delete from crews c where c.company_id = co and c.id in (select id from demo_rows where tbl = 'crews') and not exists (select 1 from work_orders w where w.crew_id = c.id);
  delete from customers c where c.company_id = co and c.id in (select id from demo_rows where tbl = 'customers')
    and not exists (select 1 from jobs j where j.customer_id = c.id) and not exists (select 1 from leads l where l.customer_id = c.id) and not exists (select 1 from estimates e where e.customer_id = c.id);
  delete from assemblies a where a.company_id = co and a.id in (select id from demo_rows where tbl = 'assemblies') and not exists (select 1 from estimate_lines l where l.assembly_id = a.id);
  delete from adders a where a.company_id = co and a.id in (select id from demo_rows where tbl = 'adders') and not exists (select 1 from work_order_adders x where x.adder_id = a.id);
  delete from demo_rows where company_id = co;
  perform set_config('app.demo_clear', '', true);
  -- Numbering picks up where the company's own records leave off.
  update counters k set value = case k.key
    when 'job' then (select coalesce(max(number), 0) from jobs where company_id = co) when 'work_order' then (select coalesce(max(number), 0) from work_orders where company_id = co)
    when 'invoice' then (select coalesce(max(number), 0) from invoices where company_id = co) when 'crew_invoice' then (select coalesce(max(number), 0) from crew_invoices where company_id = co)
    when 'payment_run' then (select coalesce(max(number), 0) from payment_runs where company_id = co) else k.value end
  where k.company_id = co;
  return demo_status();
end $$;

-- Signed estimates, sent invoices, approved change orders and submitted pay applications normally can't be deleted.
-- Those guards stand aside only while demo_clear is running (it sets app.demo_clear for its own transaction).
drop trigger estimate_lock on public.estimates;
create trigger estimate_lock before update on public.estimates for each row when (coalesce(current_setting('app.demo_clear', true), '') <> '1') execute function public._estimate_lock();
drop trigger estimate_lines_lock on public.estimate_lines;
create trigger estimate_lines_lock before insert or update or delete on public.estimate_lines for each row when (coalesce(current_setting('app.demo_clear', true), '') <> '1') execute function public._estimate_lock();
drop trigger co_guard on public.change_orders;
create trigger co_guard before insert or update or delete on public.change_orders for each row when (coalesce(current_setting('app.demo_clear', true), '') <> '1') execute function public._co_guard();
drop trigger invoice_guard on public.invoices;
create trigger invoice_guard before insert or update or delete on public.invoices for each row when (coalesce(current_setting('app.demo_clear', true), '') <> '1') execute function public._invoice_guard();
drop trigger pay_app_guard on public.pay_apps;
create trigger pay_app_guard before insert or update or delete on public.pay_apps for each row when (coalesce(current_setting('app.demo_clear', true), '') <> '1') execute function public._pay_app_guard();
drop trigger pay_app_lines_guard on public.pay_app_lines;
create trigger pay_app_lines_guard before insert or update or delete on public.pay_app_lines for each row when (coalesce(current_setting('app.demo_clear', true), '') <> '1') execute function public._pay_app_guard();
drop trigger sov_guard on public.sov_lines;
create trigger sov_guard before update or delete on public.sov_lines for each row when (coalesce(current_setting('app.demo_clear', true), '') <> '1') execute function public._sov_guard();

revoke execute on function public._demo_mark(text, uuid), public._demo_house(uuid, text, text, text, text, text, text, numeric, numeric, numeric, numeric, text, date, boolean),
  public._demo_wo(uuid, uuid, text, date, text, text) from public, anon, authenticated;
revoke execute on function public.demo_status(), public.demo_load(), public.demo_clear() from public, anon;
grant execute on function public.demo_status(), public.demo_load(), public.demo_clear() to authenticated, service_role;
revoke all on public.demo_rows from anon;
