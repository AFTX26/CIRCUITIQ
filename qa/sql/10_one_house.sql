-- One house from lead to final payment, as the real roles, through the same functions and policies the app uses.
-- Also checks that crews are walled off from each other and from the office's money, and that a second company
-- sees nothing. Run by qa/run.sh against a database built by qa/reset.sh.
do $$
declare
  o uuid := gen_random_uuid(); e uuid := gen_random_uuid(); p uuid := gen_random_uuid(); s uuid := gen_random_uuid(); a uuid := gen_random_uuid();
  m uuid := gen_random_uuid(); l1 uuid := gen_random_uuid(); l2 uuid := gen_random_uuid(); x uuid := gen_random_uuid(); u uuid;
  co uuid; co2 uuid; crew1 uuid; crew2 uuid; cust uuid; lead uuid; asm1 uuid; asm2 uuid; est uuid; tok text; job uuid; wo uuid; wo2 uuid; n int; j jsonb;
  add1 uuid; insp uuid; inv uuid; inv2 uuid; run uuid; pa uuid; pa2 uuid; sov1 uuid; sov2 uuid; chg uuid; w work_orders; sig text := 'data:image/png;base64,iVBORw0KGgo=';
begin
  insert into auth.users (id, email) values (o, 'owner@a.test'), (e, 'est@a.test'), (p, 'pm@a.test'), (s, 'sched@a.test'), (a, 'acct@a.test'),
    (m, 'emp@a.test'), (l1, 'lead1@crew.test'), (l2, 'lead2@crew.test'), (x, 'owner@b.test');

  -- ===== setup: first company, closed sign-up, invitations =====
  perform t.as_user(o);
  co := company_bootstrap('Acme Electric', 'Olive Owner');
  perform t.ok(my_role() = 'owner', 'first sign-up becomes the owner');
  perform t.ok((select count(*) from lead_stages) = 6 and (select count(*) from cost_codes) = 9 and (select count(*) from checklist_templates) = 2, 'starter stages, cost codes and checklists are seeded');
  perform t.as_user(x);
  perform t.refused($q$select company_bootstrap('Other Co', 'X')$q$, 'a second company can''t sign itself up while sign-up is closed');
  perform t.as_admin(); update platform set open_signup = true;
  perform t.as_user(x); co2 := company_bootstrap('Bravo Electric', 'Xavier'); perform t.as_admin(); update platform set open_signup = false;

  perform t.as_user(o);
  insert into crews (name, legal_name) values ('Rough Riders', 'Rough Riders LLC') returning id into crew1;
  insert into crews (name, legal_name) values ('Trim Team', 'Trim Team LLC') returning id into crew2;
  insert into invites (email, role, full_name, hourly_cost) values ('est@a.test', 'estimator', 'Eddie Estimator', 0), ('pm@a.test', 'pm', 'Pat PM', 0),
    ('sched@a.test', 'scheduler', 'Sam Scheduler', 0), ('acct@a.test', 'accounting', 'Ann Accounting', 0), ('emp@a.test', 'employee', 'Manny Employee', 42.50);
  insert into invites (email, role, full_name, crew_id) values ('lead1@crew.test', 'crew_lead', 'Lou Lead', crew1), ('lead2@crew.test', 'crew_lead', 'Lee Lead', crew2);
  perform t.refused($q$insert into invites (email, role) values ('bad@a.test', 'crew_lead')$q$, 'a crew lead invitation needs a crew');
  foreach u in array array[e, p, s, a, m, l1, l2] loop perform t.as_user(u); perform invite_accept(); end loop;
  perform t.as_user(l1);
  perform t.ok(my_role() = 'crew_lead' and my_crew() = crew1, 'an invited crew lead lands in their crew');
  perform t.refused($q$select invite_accept()$q$, 'an invitation can''t be used twice');
  perform t.as_user(p);
  perform t.refused(format($q$update profiles set role = 'owner' where id = %L$q$, p), 'a PM can''t make themselves owner');
  perform t.as_user(o);
  perform t.refused(format($q$update profiles set role = 'pm' where id = %L$q$, o), 'the last owner can''t be demoted');
  update companies set agreement_text = 'Master subcontract agreement text.', waiver_text = 'Conditional waiver text.', proposal_terms = 'Net 10.' where id = co;
  insert into adders (name, unit, price) values ('Extra can light', 'ea', 12.00) returning id into add1;

  -- ===== sales: lead, estimate, proposal, signature =====
  perform t.as_user(e);
  insert into customers (name, kind) values ('Bluebonnet Homes', 'builder') returning id into cust;
  insert into leads (customer_id, title, address, plan_name, stage_id, est_value) values (cust, 'Lot 14 Sage Meadow', '14 Sage Meadow Ln', 'The Pecan',
    (select id from lead_stages where name = 'Estimating'), 2200) returning id into lead;
  insert into assemblies (name, phase, material_cost, labor_hours) values ('Duplex receptacle, rough', 'rough', 4.00, 0.25) returning id into asm1;
  insert into assemblies (name, phase, material_cost, labor_hours) values ('Device and plate, trim', 'trim', 2.50, 0.10) returning id into asm2;
  insert into estimates (lead_id, customer_id, name, address, plan_name, sqft_living, sqft_garage, sqft_porch, sqft_patio, labor_rate, burden_pct, overhead_pct, profit_pct, tax_pct, permit_fee)
  values (lead, cust, 'Lot 14 Sage Meadow', '14 Sage Meadow Ln', 'The Pecan', 2000, 400, 100, 50, 50, 20, 10, 10, 8.25, 150) returning id into est;
  insert into estimate_lines (estimate_id, position, assembly_id, description, phase, qty, material_cost, labor_hours) values
    (est, 0, asm1, 'Duplex receptacle, rough', 'rough', 60, 4.00, 0.25), (est, 1, asm2, 'Device and plate, trim', 'trim', 60, 2.50, 0.10);
  insert into estimate_lines (estimate_id, position, description, phase, qty, material_cost, labor_hours, kind, included) values (est, 2, 'Under-cabinet lighting (alternate)', 'trim', 1, 300, 2, 'alternate', false);
  select totals into j from estimates where id = est;
  perform t.ok((j->>'material')::numeric = 390 and (j->>'labor')::numeric = 1050 and (j->>'burden')::numeric = 210 and (j->>'tax')::numeric = 32.18, 'estimate: material, labor, burden and tax');
  perform t.ok((j->>'direct')::numeric = 1832.18 and (j->>'overhead')::numeric = 183.22 and (j->>'profit')::numeric = 201.54 and (j->>'total')::numeric = 2216.94, 'estimate: bid recap totals to the cent, alternate left out');
  perform t.ok((select sqft_under_roof from estimates where id = est) = 2550 and (j->>'per_sqft')::numeric = 0.87, 'estimate: square feet under roof counts garage, porch and patio');
  perform t.refused(format($q$select job_create_from_estimate(%L)$q$, est), 'an estimate isn''t a job until the proposal is accepted');
  tok := proposal_publish(est);
  perform t.refused(format($q$update estimates set labor_rate = 60 where id = %L$q$, est), 'a sent estimate can''t be edited');
  perform t.refused(format($q$update estimate_lines set qty = 1 where estimate_id = %L$q$, est), 'a sent estimate''s lines can''t be edited');

  perform t.as_anon();
  j := sign_get(tok);
  perform t.ok(j->>'state' = 'open' and (j->'snapshot'->>'total')::numeric = 2216.94 and j->'snapshot' ? 'lines' and not (j->'snapshot'->'lines'->0) ? 'material_cost', 'the customer sees the proposal total and scope, not unit costs');
  perform t.refused($q$select count(*) from estimates$q$, 'a visitor can''t read tables');
  perform t.refused($q$select dashboard()$q$, 'a visitor can''t call office functions');
  perform t.refused(format($q$select sign_submit(%L, 'accepted', 'Bo Builder', 'VP', null)$q$, tok), 'accepting needs a drawn signature');
  perform sign_submit(tok, 'accepted', 'Bo Builder', 'VP Construction', sig);
  perform t.refused(format($q$select sign_submit(%L, 'declined', 'Bo Builder', '', null)$q$, tok), 'a signed proposal can''t be signed again');
  perform t.as_user(e);
  perform t.ok((select status from estimates where id = est) = 'accepted' and (select is_won from lead_stages where id = (select stage_id from leads where id = lead)), 'signature marks the estimate accepted and the lead won');

  -- ===== job =====
  perform t.as_user(p);
  job := job_create_from_estimate(est);
  perform t.ok((select sqft_under_roof = 2550 and contract_amount = 2216.94 and number = 1 from jobs where id = job), 'the job takes the square footage and contract from the estimate');
  perform t.ok((select count(*) from job_phases where job_id = job) = 2 and (select count(*) from job_budget_lines where job_id = job) = 3, 'the job gets rough-in and trim phases and a budget');
  perform t.refused(format($q$select job_create_from_estimate(%L)$q$, est), 'an estimate becomes a job only once');

  -- ===== crews: onboarding gates =====
  perform t.as_user(o);
  insert into crew_rates (crew_id, phase, rate_per_sqft, effective_on) values (crew1, 'rough', 0.45, current_date - 60), (crew1, 'rough', 0.50, current_date - 1),
    (crew1, 'rough', 0.60, current_date + 30), (crew2, 'trim', 0.30, current_date - 1);
  perform t.as_user(s);
  perform t.refused(format($q$select wo_create(%L, %L, 'rough')$q$, job, crew1), 'no work order for a crew that hasn''t finished onboarding');
  perform t.as_user(l1);
  insert into crew_documents (crew_id, kind, name, path, expires_on) values (crew1, 'w9', 'w9.pdf', co || '/crews/' || crew1 || '/w9.pdf', null), (crew1, 'coi', 'coi.pdf', co || '/crews/' || crew1 || '/coi.pdf', current_date + 200);
  insert into crew_members (crew_id, name, license_type, license_no, license_expires) values (crew1, 'Lou Lead', 'Journeyman', 'J-1001', current_date + 300);
  perform t.refused(format($q$insert into crew_documents (crew_id, kind, name, path, status) values (%L, 'coi', 'x', 'x', 'approved')$q$, crew1), 'a crew lead can''t approve their own document');
  perform t.refused(format($q$insert into crew_documents (crew_id, kind, name, path) values (%L, 'w9', 'x', 'x')$q$, crew2), 'a crew lead can''t file documents for another crew');
  perform t.refused($q$update crew_documents set status = 'approved'$q$, 'a crew lead can''t change a document''s status');
  perform crew_sign_agreement('Lou Lead');
  perform t.as_user(l2);
  insert into crew_documents (crew_id, kind, name, path, expires_on) values (crew2, 'w9', 'w9.pdf', 'p', null), (crew2, 'coi', 'coi.pdf', 'p', current_date + 200);
  insert into crew_members (crew_id, name, license_type, license_no, license_expires) values (crew2, 'Lee Lead', 'Journeyman', 'J-2002', current_date + 300);
  perform crew_sign_agreement('Lee Lead');
  perform t.as_user(a);
  perform t.ok(crew_compliance(crew1) = array['W-9 not on file', 'Insurance certificate not on file'], 'documents don''t count until the office approves them');
  update crew_documents set status = 'approved';
  perform crew_activate(crew1); perform crew_activate(crew2);
  perform t.ok(crew_compliance(crew1) = '{}' and (select status from crews where id = crew1) = 'active', 'an onboarded crew is compliant and active');

  -- ===== rough-in work order: create, readiness gate, send, propose date, confirm =====
  perform t.as_user(s);
  perform t.ok((select count(*) from job_directory) = 1, 'the scheduler sees the job directory');
  perform t.refused($q$select contract_amount from jobs$q$, 'the scheduler can''t read contract amounts');
  wo := wo_create(job, crew1, 'rough', current_date + 7, current_date + 9, 'Rough-in per plan.');
  select * into w from work_orders where id = wo;
  perform t.ok(w.rate = 0.50 and w.sqft = 2550 and w.base_amount = 1275.00 and w.total_amount = 1275.00 and w.status = 'draft', 'pay = square feet x the rate in force today (not the old or the future rate)');
  perform t.ok(jsonb_array_length(w.checklist) = 6, 'the work order carries the rough-in checklist');
  perform t.refused(format($q$select wo_create(%L, %L, 'rough')$q$, job, crew1), 'one open work order per house and phase');
  perform t.refused(format($q$select wo_send(%L)$q$, wo), 'a work order can''t be sent until the house is marked ready');
  perform t.as_user(l1);
  perform t.ok((select count(*) from work_orders) = 0, 'a crew doesn''t see a draft work order');
  perform t.as_user(s);
  update job_phases set ready = true where job_id = job and phase = 'rough';
  perform wo_send(wo);
  perform t.refused(format($q$update work_orders set total_amount = 99999 where id = %L$q$, wo), 'nobody edits a work order''s pay directly');

  perform t.as_user(l1);
  perform t.ok((select count(*) from work_orders) = 1 and (select count(*) from notifications where title like 'New work order%') = 1, 'the crew lead sees the sent work order and is notified');
  perform t.ok((select count(*) from activity) >= 2, 'the crew lead sees the history of their own work order');
  perform t.refused($q$select count(*) from jobs having count(*) > 0$q$, 'a crew lead can''t read jobs');
  perform t.ok((select count(*) from jobs) = 0 and (select count(*) from job_directory) = 0 and (select count(*) from crew_rates) = 0 and (select count(*) from estimates) = 0
    and (select count(*) from customers) = 0 and (select count(*) from job_budget_lines) = 0 and (select count(*) from invoices) = 0, 'a crew lead sees no jobs, rate table, estimates, customers, budgets or billing');
  perform t.ok((select count(*) from crews) = 1 and (select count(*) from profiles) = 1 and (select count(*) from crew_members) = 1, 'a crew lead sees only their own crew, members and profile');
  perform t.ok(crew_compliance(crew2) = array['Crew not found'], 'a crew lead can''t check another crew''s compliance');
  perform t.refused($q$select * from job_costing()$q$ || ' where false', 'a crew lead can''t run job costing');
  perform t.ok((select count(*) from job_costing()) = 0, 'job costing returns nothing to a crew lead');
  perform t.refused(format($q$select wo_schedule(%L, current_date)$q$, wo), 'a crew lead can''t schedule');
  perform t.refused(format($q$select wo_complete(%L)$q$, wo), 'work can''t be completed before it''s accepted and scheduled');
  perform t.as_user(l2);
  perform t.ok((select count(*) from work_orders) = 0 and (select count(*) from activity) = 0, 'another crew sees nothing of this work order');
  perform t.refused(format($q$select wo_respond(%L, 'accept')$q$, wo), 'another crew can''t answer this work order');
  perform t.as_user(l1);
  perform t.ok(wo_respond(wo, 'propose', current_date + 10, 'Finishing another house first.') = 'date_proposed', 'the crew lead proposes another date');
  perform t.as_user(s);
  perform t.refused(format($q$select wo_schedule(%L, current_date + 7)$q$, wo), 'nothing goes on the calendar before the crew accepts or a date is agreed');
  perform wo_confirm_date(wo, true);
  select * into w from work_orders where id = wo;
  perform t.ok(w.status = 'scheduled' and w.scheduled_start = current_date + 10 and w.scheduled_end = current_date + 12 and w.accepted_name = 'Lou Lead', 'confirming the proposed date schedules the work for the same length');

  -- ===== plan change: square footage is locked, revision goes back to the crew =====
  perform t.as_user(p);
  perform t.refused(format($q$update jobs set sqft_living = 2100 where id = %L$q$, job), 'square footage is locked once a work order is issued');
  perform t.ok(job_revise_sqft(job, 2100, 400, 100, 50, 0, 'Plan revision B added a bonus room') = 1, 'revising square footage revises the open work order');
  select * into w from work_orders where id = wo;
  perform t.ok(w.sqft = 2650 and w.base_amount = 1325.00 and w.revision = 2 and w.status = 'sent' and w.accepted_at is null and w.scheduled_start is null and w.target_start = current_date + 10, 'the revised order is re-priced and waits for the crew to accept again');
  perform t.as_user(l1);
  perform t.ok(wo_respond(wo, 'accept') = 'scheduled', 'accepting an order with dates puts it on the calendar');

  -- ===== extras, completion, rework, approval =====
  perform t.refused(format($q$select wo_complete(%L)$q$, wo), 'the checklist has to be finished first');
  perform wo_checklist(wo, (select jsonb_agg(jsonb_build_object('item', 'tampered', 'done', true)) from generate_series(1, 6)));
  perform t.ok((select checklist->0->>'item' from work_orders where id = wo) = 'Boxes set to plan and at height', 'the crew ticks items but can''t rewrite the checklist');
  perform wo_adder_request(wo, add1, 5, 'Owner added cans in the kitchen');
  perform t.ok((select total_amount from work_orders where id = wo) = 1325.00, 'a requested extra doesn''t add to pay until approved');
  perform wo_complete(wo, 'Done, ready for inspection.');
  perform t.refused(format($q$select wo_approve(%L)$q$, wo), 'a crew lead can''t approve their own work');
  perform t.as_user(p);
  perform t.refused(format($q$select wo_approve(%L)$q$, wo), 'requested extras must be decided before approval');
  perform wo_adder_decide((select id from work_order_adders where work_order_id = wo), true);
  perform t.ok((select total_amount from work_orders where id = wo) = 1385.00, 'an approved extra adds to pay');
  perform wo_rework(wo, 'Two boxes at the wrong height in bedroom 2.');
  perform t.as_user(l1);
  perform t.ok((select status = 'rework' and rework_count = 1 from work_orders where id = wo), 'rework sends the order back to the crew');
  perform wo_complete(wo, 'Fixed.');
  perform t.as_user(p);
  insert into inspections (job_id, kind, scheduled_for, result) values (job, 'rough', current_date + 13, 'passed') returning id into insp;
  inv := wo_approve(wo, insp);
  perform t.ok((select amount = 1385.00 and status = 'pending_confirm' and (detail->>'sqft')::numeric = 2650 and (detail->>'rate')::numeric = 0.5 and jsonb_array_length(detail->'adders') = 1 from crew_invoices where id = inv),
    'approval creates the crew invoice from square feet, rate and adders, and it stores those inputs');
  perform t.ok((select status from work_orders where id = wo) = 'invoiced', 'the approved order is invoiced');
  perform wo_backcharge(wo, 85, 'Patch drywall damaged during rough-in');
  perform t.ok((select amount = 1300.00 and status = 'pending_confirm' from crew_invoices where id = inv), 'a backcharge re-prices the unpaid invoice');

  -- ===== crew pay: confirm with waiver, payment run, paid =====
  perform t.as_user(l2);
  perform t.ok((select count(*) from crew_invoices) = 0, 'another crew can''t see this invoice');
  perform t.refused(format($q$select crew_invoice_confirm(%L, 'Lee Lead')$q$, inv), 'another crew can''t confirm this invoice');
  perform t.as_user(a);
  perform t.ok((payment_run_create(current_date + 14)->>'added')::int = 0, 'an unconfirmed invoice isn''t paid');
  perform t.as_user(l1);
  perform t.refused(format($q$update crew_invoices set amount = 5000 where id = %L$q$, inv), 'a crew lead can''t change an invoice');
  perform crew_invoice_confirm(inv, 'Lou Lead');
  perform t.ok((select waiver_name = 'Lou Lead' and waiver_text = 'Conditional waiver text.' and waiver_signed_at is not null from crew_invoices where id = inv), 'confirming signs the lien waiver for that payment');
  perform t.refused($q$select payment_run_create(current_date)$q$, 'a crew lead can''t create a payment run');
  perform t.as_user(a);
  j := payment_run_create(current_date + 14); run := (j->>'run')::uuid;
  perform t.ok((j->>'added')::int = 1 and (select total from payment_runs where id = run) = 1300.00, 'the payment run picks up the confirmed invoice');
  perform payment_run_pay(run, 'ACH', 'Batch 0042');
  perform t.ok((select status from work_orders where id = wo) = 'paid' and (select status from crew_invoices where id = inv) = 'paid', 'paying the run marks the invoice and the work order paid');
  perform t.as_user(p);
  perform t.refused(format($q$select wo_backcharge(%L, 10, 'late')$q$, wo), 'a paid work order''s pay can''t change');

  -- ===== trim work order with a holdback, and the compliance gate =====
  perform t.as_user(o);
  update companies set holdback_pct = 10 where id = co;
  perform t.as_user(s);
  update job_phases set ready = true where job_id = job and phase = 'trim';
  wo2 := wo_create(job, crew2, 'trim', current_date + 30, current_date + 31, 'Trim per plan.');
  perform wo_send(wo2);
  perform t.as_user(l2);
  perform t.ok(wo_respond(wo2, 'accept') = 'scheduled', 'the trim crew accepts');
  perform wo_checklist(wo2, (select jsonb_agg(jsonb_build_object('done', true)) from generate_series(1, 6)));
  perform wo_complete(wo2);
  perform t.as_user(p);
  inv2 := wo_approve(wo2);
  perform t.ok((select total_amount = 795.00 and holdback_amount = 79.50 from work_orders where id = wo2) and (select amount from crew_invoices where id = inv2) = 715.50, 'with a 10% holdback the first invoice is 90% of the pay');
  perform t.as_user(l2);
  perform crew_invoice_confirm(inv2, 'Lee Lead');
  perform t.as_admin();
  update crew_documents set expires_on = current_date - 1 where crew_id = crew2 and kind = 'coi';
  perform t.as_user(a);
  j := payment_run_create(current_date + 40);
  perform t.ok((j->>'added')::int = 0 and (j->>'held')::int = 1, 'an expired insurance certificate holds the crew''s payment');
  perform t.as_user(s);
  perform t.ok(crew_compliance(crew2) = array['Insurance certificate expired'], 'the gate names what lapsed');
  perform t.as_admin();
  update crew_documents set expires_on = current_date + 200 where crew_id = crew2 and kind = 'coi';
  perform t.as_user(p);
  insert into inspections (job_id, kind, work_order_id, result) values (job, 'final', wo2, 'passed');
  perform t.ok((select count(*) from crew_invoices where work_order_id = wo2 and kind = 'holdback' and amount = 79.50) = 1, 'a passed inspection releases the holdback as its own invoice');

  -- ===== in-house employee: schedule, time clock, limits =====
  perform t.as_user(s);
  insert into schedule_items (employee_id, job_id, work_date, task) values (m, job, current_date, 'Set meter can');
  perform t.as_user(m);
  perform t.ok((select count(*) from schedule_items) = 1 and (select count(*) from job_directory) = 1, 'an employee sees their schedule and the job directory');
  perform t.ok((select count(*) from jobs) = 0 and (select count(*) from work_orders) = 0 and (select count(*) from crew_invoices) = 0 and (select count(*) from crews) = 0, 'an employee sees no contract amounts, work orders or crew pay');
  perform schedule_item_done((select id from schedule_items), true);
  perform clock_in(job, 'rough');
  perform t.refused(format($q$select clock_in(%L, 'rough')$q$, job), 'one open clock-in at a time');
  perform t.refused($q$update time_entries set hourly_cost = 1$q$, 'an employee can''t edit time entries directly');
  perform t.as_admin(); update time_entries set clock_in = now() - interval '1 hour' where employee_id = m;
  perform t.as_user(m); perform clock_out('Meter can set');
  insert into daily_reports (job_id, work_done) values (job, 'Set meter can and ground rods.');
  insert into material_requests (job_id, items) values (job, '2 ground rods, 20 ft #4 bare');
  perform t.as_user(l1);
  perform t.refused(format($q$select clock_in(%L, 'rough')$q$, job), 'subcontractor crews are not on the time clock');
  perform t.ok((select count(*) from time_entries) = 0 and (select count(*) from schedule_items) = 0, 'a crew lead sees no employee time or schedules');
  perform t.as_user(p);
  perform time_entry_save(null, m, job, 'rough', null, now() - interval '2 days', now() - interval '2 days' + interval '7 hours', 'Underground');
  perform t.ok(time_entries_approve((select array_agg(id) from time_entries)) = 2, 'the office adds and approves time');
  insert into job_costs (job_id, phase, kind, vendor, description, amount) values (job, 'rough', 'material', 'Supply house', 'Wire and boxes', 400);

  -- ===== change order, schedule of values, pay applications =====
  update jobs set retainage_pct = 10, billing_method = 'pay_app' where id = job;
  n := sov_generate(job);
  perform t.ok(n = 2 and (select sum(scheduled_value) from sov_lines where job_id = job) = 2216.94, 'the schedule of values adds up to the contract to the cent');
  insert into change_orders (job_id, title, description, amount) values (job, 'Add EV charger circuit', '50A circuit to garage', 500) returning id into chg;
  perform t.refused(format($q$update change_orders set status = 'approved' where id = %L$q$, chg), 'a change order can''t be approved by editing its status');
  tok := change_order_send(chg);
  perform t.as_anon(); perform sign_submit(tok, 'accepted', 'Bo Builder', 'VP', sig);
  perform t.as_user(a);
  perform t.ok((select contract_amount from jobs where id = job) = 2716.94 and (select count(*) from sov_lines where job_id = job and change_order_id = chg) = 1, 'a signed change order raises the contract and joins the schedule of values');
  select id into sov1 from sov_lines where job_id = job and description = 'Rough-in'; select id into sov2 from sov_lines where job_id = job and description = 'Trim and finish';
  insert into pay_apps (job_id, period_to) values (job, current_date) returning id into pa;
  insert into pay_app_lines (pay_app_id, sov_line_id, this_period) values (pa, sov1, 1000);
  j := pay_app_totals(pa);
  perform t.ok((j->>'original_contract_sum')::numeric = 2216.94 and (j->>'net_change_orders')::numeric = 500 and (j->>'contract_sum_to_date')::numeric = 2716.94
    and (j->>'completed_stored')::numeric = 1000 and (j->>'retainage')::numeric = 100 and (j->>'previous_payments')::numeric = 0 and (j->>'current_payment_due')::numeric = 900
    and (j->>'balance_to_finish')::numeric = 1816.94, 'pay app 1: contract sum, change orders, completed to date, retainage, payment due, balance');
  perform pay_app_submit(pa);
  perform t.refused(format($q$update pay_app_lines set this_period = 1 where pay_app_id = %L$q$, pa), 'a submitted application can''t be changed');
  insert into pay_apps (job_id, period_to) values (job, current_date + 30) returning id into pa2;
  insert into pay_app_lines (pay_app_id, sov_line_id, this_period, stored) values (pa2, sov1, 200, 0), (pa2, sov2, 0, 50);
  j := pay_app_totals(pa2);
  perform t.ok((j->>'previous_work')::numeric = 1000 and (j->>'completed_stored')::numeric = 1250 and (j->>'retainage')::numeric = 125 and (j->>'previous_payments')::numeric = 900 and (j->>'current_payment_due')::numeric = 225,
    'pay app 2: previous work carries forward and previous payments come off');
  update pay_app_lines set this_period = 99999 where pay_app_id = pa2 and sov_line_id = sov1;
  perform t.refused(format($q$select pay_app_submit(%L)$q$, pa2), 'a line can''t be billed past its scheduled value');
  update pay_app_lines set this_period = 200 where pay_app_id = pa2 and sov_line_id = sov1;
  perform pay_app_submit(pa2);
  update invoices set status = 'paid', paid_reference = 'Check 5512' where pay_app_id = pa;
  perform t.ok((select status from pay_apps where id = pa) = 'paid' and (select paid_amount from invoices where pay_app_id = pa) = 900, 'paying the invoice marks the application paid');
  perform t.ok((select status from jobs where id = job) = 'final', 'the job''s status followed its work orders: rough-in, trim, final');

  -- ===== job costing, dashboard, scorecards, 1099 =====
  perform t.as_user(o);
  perform t.ok((select actual_sub = 2095.00 and actual_labor = 340.00 and actual_material = 400 and actual_total = 2835.00 and billed = 1125 and received = 900 and sqft = 2650
    and sub_cost_per_sqft = 0.79 and price_per_sqft = 1.03 and margin = -118.06 from job_costing(job)), 'job costing: crew, in-house labor, material, billing and per-square-foot numbers');
  j := dashboard();
  perform t.ok((j->>'receivables')::numeric = 225 and (j->>'crew_pay_due')::numeric = 795.00 and jsonb_array_length(j->'over_budget') = 1 and j ? 'margin_by_customer', 'dashboard: receivables, crew pay due, over-budget alert');
  perform t.ok((select acceptance_rate = 100 and completed = 1 and reworks = 1 and pass_rate = 100 and paid_ytd = 1300 from crew_scorecards() where crew_id = crew1), 'crew scorecard: acceptance, rework, inspection pass rate, paid to date');
  perform t.ok((select total_paid = 1300 and not reportable from crew_1099(extract(year from now())::int) where crew_id = crew1), '1099 report totals what each crew was paid');
  perform t.as_user(e);
  j := dashboard();
  perform t.ok(not j ? 'receivables' and not j ? 'crew_pay_due' and j ? 'leads_by_stage', 'the estimator''s dashboard has no company financials or crew pay');
  perform t.ok((select count(*) from work_orders) = 0 and (select count(*) from crew_rates) = 0 and (select count(*) from crew_invoices) = 0
    and (select count(*) from activity where entity = 'work_order') = 0 and (select count(*) from activity where entity = 'job') > 0, 'the estimator sees no crew pay, in the tables or in work order history');

  -- ===== a second company sees nothing =====
  perform t.as_user(x);
  perform t.ok((select count(*) from jobs) = 0 and (select count(*) from work_orders) = 0 and (select count(*) from crews) = 0 and (select count(*) from customers) = 0 and (select count(*) from estimates) = 0
    and (select count(*) from crew_invoices) = 0 and (select count(*) from profiles) = 1 and (select count(*) from companies) = 1 and (select count(*) from activity) = 0, 'another company sees none of this');
  perform t.refused(format($q$select wo_create(%L, %L, 'trim')$q$, job, crew2), 'another company can''t create work orders on this job');
  perform t.refused(format($q$select wo_approve(%L)$q$, wo2), 'another company can''t act on these work orders');
  perform t.refused(format($q$insert into job_costs (company_id, job_id, amount) values (%L, %L, 1)$q$, co, job), 'another company can''t write into this company');
  perform t.ok((select count(*) from job_costing()) = 0 and (select count(*) from crew_scorecards()) = 0, 'another company''s reports are empty');

  -- ===== files =====
  perform t.as_user(l1);
  perform t.ok(_file_ok(co || '/wo/' || wo || '/photo.jpg', true) and _file_ok(co || '/crews/' || crew1 || '/coi.pdf', true), 'a crew lead can use their own work order and crew folders');
  perform t.ok(not _file_ok(co || '/wo/' || wo2 || '/photo.jpg', false) and not _file_ok(co || '/crews/' || crew2 || '/coi.pdf', false) and not _file_ok(co || '/jobs/' || job || '/plan.pdf', true), 'but not another crew''s folders, and they can''t write to the job''s files');
  perform t.ok(_file_ok(co || '/jobs/' || job || '/plan.pdf', false), 'they can open the plans of a job they have a work order on (since the walkthrough, migration 0015)');
  perform t.as_user(x);
  perform t.ok(not _file_ok(co || '/jobs/' || job || '/plan.pdf', false) and not _file_ok(co2 || '/jobs/' || job || '/plan.pdf', false), 'another company can''t reach this company''s files');

  perform t.as_admin();
  raise notice 'ALL CHECKS PASSED';
end $$;
