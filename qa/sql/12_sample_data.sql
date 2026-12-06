-- Sample data: loads cleanly into a new company, lands every house in the stage it is meant to show, adds up,
-- stays inside that company, and comes back out without a trace.
do $$
declare o uuid := gen_random_uuid(); p uuid := gen_random_uuid(); co uuid; j jsonb; n int; before jsonb; r record;
begin
  insert into auth.users (id, email) values (o, 'sampleowner@sample.test'), (p, 'samplepm@sample.test');
  perform t.as_admin(); update platform set open_signup = true;
  perform t.as_user(o); co := company_bootstrap('Sample Electric', 'Sam Owner');
  perform t.as_admin(); update platform set open_signup = false;
  perform t.as_user(o);
  insert into invites (email, role, full_name) values ('samplepm@sample.test', 'pm', 'Pat PM');
  perform t.as_user(p); perform invite_accept();
  perform t.refused($q$select demo_load()$q$, 'only the owner can load sample data');
  perform t.refused($q$select demo_clear()$q$, 'only the owner can remove sample data');
  perform t.as_user(o);
  -- one real record of the owner's own, to prove removal leaves it alone
  insert into customers (name) values ('My Real Builder');
  select jsonb_build_object('customers', (select count(*) from customers), 'notifications', (select count(*) from notifications)) into before;

  j := demo_load();
  perform t.ok((j->>'loaded')::boolean and (j->>'jobs')::int = 8 and (j->>'crews')::int = 4, 'sample data loads: 8 houses and 4 crews');
  perform t.refused($q$select demo_load()$q$, 'sample data can''t be loaded twice');
  perform t.ok((select count(*) from notifications) = (before->>'notifications')::int, 'loading doesn''t flood the owner with notifications');
  perform t.ok((select count(*) from estimates where status = 'accepted') = 8 and (select count(*) from estimates where status = 'sent') = 1 and (select count(*) from estimates where status = 'draft') = 1,
    'eight signed proposals, one out for signature, one draft');
  perform t.ok((select bool_and(total > 0 and sqft_under_roof > 0 and (totals->>'per_sqft')::numeric between 3 and 6) from estimates), 'every sample estimate is priced, at a believable price per square foot');
  perform t.ok((select count(*) from jobs where contract_amount > 0 and sqft_locked_at is not null) = 7 and (select count(*) from jobs) = 8, 'jobs carry their contract; square footage locks once a work order exists');
  select count(*) into n from (select status, count(*) from work_orders group by 1) s;
  perform t.ok((select jsonb_object_agg(status, c) from (select status, count(*) c from work_orders group by 1) s)
    = '{"paid":3,"scheduled":1,"invoiced":2,"complete":1,"sent":1,"date_proposed":1}'::jsonb, 'work orders sit at every stage: ' || (select jsonb_object_agg(status, c) from (select status, count(*) c from work_orders group by 1) s)::text);
  perform t.ok((select bool_and(total_amount = round(sqft * rate, 2) + adders_amount - backcharge_amount and base_amount = round(sqft * rate, 2)) from work_orders), 'every work order''s pay is square feet x rate, plus approved extras');
  perform t.ok((select rate from work_orders w join jobs jb on jb.id = w.job_id where jb.name = 'Lot 3 Preston Trails') = 0.92, 'the builder-specific rate is used for the custom builder');
  perform t.ok((select count(*) from crew_invoices where status = 'paid') = 3 and (select count(*) from crew_invoices where status = 'confirmed') = 1 and (select count(*) from crew_invoices where status = 'pending_confirm') = 1,
    'crew invoices: three paid, one confirmed, one waiting on the crew');
  perform t.ok((select total from payment_runs) = (select sum(amount) from crew_invoices where status = 'paid') and (select status from payment_runs) = 'paid', 'the payment run total equals the invoices it paid');
  perform t.ok((select count(*) from invoices where status = 'paid') = 2 and (select count(*) from invoices where status = 'sent') = 2 and (select bool_and(total > 0) from invoices), 'builder invoices: two paid, two outstanding');
  perform t.ok((select status from jobs where name = 'Lot 14 Sage Meadow') in ('final', 'closed') and (select status from jobs where name = 'Lot 31 Sage Meadow') = 'pre_construction', 'job status follows the work orders');
  perform t.ok((select count(*) from work_orders where completed_at::date <= scheduled_end) = 6, 'completed sample work finished on time');

  j := dashboard();
  perform t.ok((j->>'ready_unassigned')::int = 1 and (j->>'awaiting_approval')::int = 1 and (j->>'dates_to_confirm')::int = 1 and (j->>'extras_requested')::int = 1 and (j->>'docs_to_review')::int = 1,
    'the dashboard shows one of each thing waiting on the office');
  perform t.ok((j->>'receivables')::numeric = (select sum(total) from invoices where status = 'sent') and (j->>'crew_pay_due')::numeric = (select sum(amount) from crew_invoices where status in ('pending_confirm','confirmed'))
    and (j->>'backlog')::numeric > 0, 'dashboard money matches the invoices');
  perform t.ok((select count(*) from job_costing() where actual_total > 0) = 5 and (select bool_and(margin > 0 and margin <= contract_amount and billed <= contract_amount) from job_costing()), 'job costing shows cost and a positive margin on every house');
  select * into r from job_costing() where name = 'Lot 14 Sage Meadow';
  perform t.ok(r.actual_sub = round(2550 * 0.85, 2) + round(2550 * 0.45, 2) and r.labor_hours = 6 and r.actual_labor = 252 and r.received = r.contract_amount and r.actual_material > 0,
    'the finished house: crew cost, in-house hours, material and money received all post to the job');
  perform t.ok(r.margin / r.contract_amount between 0.15 and 0.55, 'the finished house makes a believable margin (' || round(100 * r.margin / r.contract_amount) || '%)');
  perform t.ok((select count(*) from crew_scorecards() where completed > 0 and on_time_rate = 100) = 3 and (select array_length(blockers, 1) from crew_scorecards() where crew_name = 'Hill Country Electric') = 2,
    'scorecards: three working crews on time, the new crew blocked by two missing items');
  perform t.ok((select count(*) from crew_1099(extract(year from now())::int) where total_paid > 0) = 3, 'the 1099 report picks up the three paid crews');
  perform t.ok((select contract_amount from jobs where name = 'Lot 22 Sage Meadow') = (select total from estimates where name = 'Lot 22 Sage Meadow' and status = 'accepted') + 380, 'the approved change order raises the contract');

  -- the PM sees it; another company doesn't
  perform t.as_user(p);
  perform t.ok((select count(*) from jobs) = 8 and (demo_status()->>'loaded')::boolean, 'the rest of the office sees the sample data and that it is sample data');
  perform t.as_user((select id from profiles where email = 'owner@a.test'));
  perform t.ok((select count(*) from jobs where name like 'Lot % Sage Meadow' and address like '14__ %') = 0 and not (demo_status()->>'loaded')::boolean, 'another company sees none of it');

  -- removal
  perform t.as_user(o);
  insert into jobs (name, customer_id) values ('My real job', (select id from customers where name = 'Bluebonnet Homes'));
  j := demo_clear();
  perform t.ok(not (j->>'loaded')::boolean, 'sample data is removed');
  perform t.ok((select count(*) from jobs) = 1 and (select count(*) from customers) = 2 and (select count(*) from customers where name = 'Bluebonnet Homes') = 1, 'the owner''s own job stays, and so does the sample builder it was attached to');
  perform t.ok((select count(*) from work_orders) + (select count(*) from crew_invoices) + (select count(*) from payment_runs) + (select count(*) from invoices) + (select count(*) from estimates)
    + (select count(*) from leads) + (select count(*) from crews) + (select count(*) from assemblies) + (select count(*) from adders) + (select count(*) from time_entries) + (select count(*) from inspections)
    + (select count(*) from job_costs) + (select count(*) from change_orders) + (select count(*) from sign_links) = 0, 'nothing else of the sample is left');
  perform t.ok((select count(*) from activity where entity <> 'profile') = 0, 'the history of the sample records is gone too');
  j := demo_load();
  perform t.ok((select number from jobs where name = 'My real job') = 9 and (select min(number) from jobs where name <> 'My real job') = 10 and (select min(number) from work_orders) = 1
    and (select min(number) from invoices) = 1, 'numbering carries on from the owner''s own records');
  perform t.ok((j->>'jobs')::int = 8 and (select count(*) from customers where name = 'Bluebonnet Homes') = 2, 'it can be loaded again afterwards');
  perform demo_clear();
  perform t.as_admin();
  raise notice 'ALL CHECKS PASSED';
end $$;
