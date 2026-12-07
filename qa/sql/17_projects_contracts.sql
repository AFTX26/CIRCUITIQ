-- Working inside a job: an estimate started from a job becomes its contract when the customer signs; contracts are
-- written on a job, sent for signature, frozen once sent, and show the drawn signature once signed.
do $$
declare u_o uuid; u_p uuid; u_e uuid; u_s uuid; u_l uuid; u_b uuid; co uuid; cust uuid; job uuid; other uuid; est uuid; est2 uuid; tok text; tok2 text; j jsonb; k uuid; k2 uuid; n numeric; lead uuid;
  sig text := 'data:image/png;base64,iVBORw0KGgo=';
begin
  perform t.as_admin();
  select id into u_o from auth.users where email = 'owner@a.test'; select id into u_p from auth.users where email = 'pm@a.test'; select id into u_e from auth.users where email = 'est@a.test';
  select id into u_s from auth.users where email = 'sched@a.test'; select id into u_l from auth.users where email = 'lead1@crew.test'; select id into u_b from auth.users where email = 'owner@b.test';
  select company_id into co from profiles where id = u_o; select id into cust from customers where company_id = co and name = 'Bluebonnet Homes';

  -- a job first, then the estimate inside it
  perform t.as_user(u_o);
  insert into jobs (name, customer_id, address, city, plan_name, sqft_living, sqft_garage) values ('8 Quail Run', cust, '8 Quail Run', 'Celina', 'The Elm', 2000, 400) returning id into job;
  insert into change_orders (job_id, title, amount) values (job, 'Early extra', 250) returning id into k; perform change_order_approve(k, 'Bo Builder');
  perform t.as_user(u_s);
  perform t.refused(format($q$select estimate_start_for_job(%L)$q$, job), 'a scheduler can''t start an estimate');
  perform t.as_user(u_b);
  insert into jobs (name) values ('Their job') returning id into other;
  perform t.refused(format($q$select estimate_start_for_job(%L)$q$, job), 'another company can''t start an estimate on this job');
  perform t.as_user(u_e);
  est := estimate_start_for_job(job);
  perform t.ok((select e.job_id = job and e.customer_id = cust and e.name = '8 Quail Run' and e.address = '8 Quail Run' and e.plan_name = 'The Elm' and e.sqft_under_roof = 2400 and e.status = 'draft'
      and e.labor_rate = c.default_labor_rate and e.profit_pct = c.default_profit_pct from estimates e join companies c on c.id = e.company_id where e.id = est),
    'an estimate started from a job carries the job''s customer, address, plan, square footage and the company''s rates');
  update estimates set sqft_living = 2100, labor_rate = 60, burden_pct = 20, overhead_pct = 10, profit_pct = 10, permit_fee = 150 where id = est;
  insert into estimate_lines (estimate_id, position, description, phase, qty, material_cost, labor_hours) values (est, 1, 'Rough-in', 'rough', 1, 1000, 20), (est, 2, 'Trim-out', 'trim', 1, 500, 10);
  tok := proposal_publish(est);
  perform t.as_admin();
  perform t.ok((select estimate_id is null and contract_amount = 250 from jobs where id = job) and (select count(*) = 0 from job_budget_lines where job_id = job), 'sending the proposal changes nothing on the job');
  select total into n from estimates where id = est;
  perform t.as_anon();
  perform sign_submit(tok, 'accepted', 'Bo Builder', 'Owner', sig);
  perform t.as_admin();
  perform t.ok((select estimate_id = est and contract_amount = n + 250 and sqft_living = 2100 and sqft_under_roof = 2500 from jobs where id = job)
    and (select count(*) = 3 and sum(labor_hours) = 30 and sum(other_amount) = 150 from job_budget_lines where job_id = job)
    and exists (select 1 from activity where entity = 'job' and entity_id = job and action = 'contract_set'),
    'when the customer signs, the estimate becomes the job''s contract: amount (plus the approved change order), square footage and budget');
  perform t.as_user(u_e);
  perform t.refused(format($q$select estimate_start_for_job(%L)$q$, job), 'a job with a signed estimate doesn''t get a second one');
  perform t.refused(format($q$select job_create_from_estimate(%L)$q$, est), 'and its estimate doesn''t become another job');
  perform t.refused(format($q$select _job_take_estimate(%L)$q$, est), 'the internal step can''t be called from the app');
  j := sign_get(tok);
  perform t.ok(j->>'state' = 'accepted' and j->>'signature' = sig and j->>'signer_title' = 'Owner' and j->>'signer_name' = 'Bo Builder', 'the signed proposal shows the signature, name and title');

  -- contracts
  perform t.as_user(u_o);
  insert into contract_templates (name, body) values ('Standard agreement', 'This agreement is between {{company}} and {{customer}} for {{job}}.') returning id into k;
  perform t.as_user(u_p);
  perform t.refused($q$insert into contract_templates (name, body) values ('Mine', 'x')$q$, 'only the owner writes contract templates');
  perform t.ok((select count(*) = 1 from contract_templates), 'a PM can read them');
  insert into contracts (job_id, title, body, status, signed_by_name, number) values (job, 'Electrical agreement', 'This agreement is between Acme Electric and {{customer}} for 8 Quail Run.', 'signed', 'Nobody', 9) returning id into k;
  perform t.ok((select status = 'draft' and signed_by_name is null and number = 1 from contracts where id = k), 'a new contract is a numbered draft whatever was sent with it');
  perform t.refused(format($q$insert into contracts (job_id, title, body) values (%L, 'x', 'y')$q$, other), 'a contract can''t be put on another company''s job');
  perform t.refused(format($q$select contract_send(%L)$q$, k), 'a contract with a blank still marked can''t be sent');
  update contracts set body = 'This agreement is between Acme Electric and Bluebonnet Homes for 8 Quail Run. Price and terms as proposed.' where id = k;
  perform t.refused(format($q$update contracts set status = 'signed' where id = %L$q$, k), 'a contract can''t be marked signed by hand');
  perform t.as_user(u_s);
  perform t.ok((select count(*) = 0 from contracts), 'a scheduler doesn''t see contracts');
  perform t.refused(format($q$select contract_send(%L)$q$, k), 'or send one');
  perform t.as_user(u_l);
  perform t.ok((select count(*) = 0 from contracts) and (select count(*) = 0 from contract_templates), 'a crew lead sees neither contracts nor templates');
  perform t.as_user(u_p);
  tok := contract_send(k);
  perform t.refused(format($q$update contracts set body = 'Different words entirely, changed after sending.' where id = %L$q$, k), 'a sent contract''s wording is frozen');
  perform t.refused(format($q$delete from contracts where id = %L$q$, k), 'and it can''t be deleted');
  tok2 := contract_send(k);
  perform t.as_anon();
  j := sign_get(tok2);
  perform t.ok(sign_get(tok)->>'state' = 'revoked' and j->>'kind' = 'contract' and j->>'state' = 'open' and j->'snapshot'->>'title' = 'Electrical agreement' and j->'snapshot'->>'body' like '%Bluebonnet Homes for 8 Quail Run%'
    and j->'snapshot'->>'customer' = 'Bluebonnet Homes' and j->'snapshot'->>'sent_by' = 'Pat PM' and j->'snapshot'->'company'->>'name' is not null and j->>'signature' is null,
    'sending again replaces the link; the customer sees the contract as written, who sent it and for which job');
  perform t.refused(format($q$select sign_submit(%L, 'accepted', 'Bo Builder', '', null)$q$, tok2), 'signing takes a drawn signature');
  perform sign_submit(tok2, 'accepted', 'Bo Builder', 'President', sig);
  perform t.refused(format($q$select sign_submit(%L, 'declined', 'Bo Builder', '', null)$q$, tok2), 'a signed contract can''t be signed again');
  j := sign_get(tok2);
  perform t.ok(j->>'state' = 'accepted' and j->>'signature' = sig and j->>'signer_title' = 'President', 'the signed contract shows the signature');
  perform t.as_admin();
  perform t.ok((select status = 'signed' and signed_by_name = 'Bo Builder' and signed_at is not null from contracts where id = k)
    and exists (select 1 from activity where entity = 'job' and entity_id = job and action = 'contract_signed')
    and (select count(*) = 1 from notifications where title = 'Contract signed: Electrical agreement' and user_id = u_o),
    'the contract is marked signed, logged on the job, and the owner is told');
  perform t.as_user(u_o);
  perform t.refused(format($q$update contracts set status = 'void' where id = %L$q$, k), 'a signed contract can''t be voided');
  perform t.refused(format($q$select contract_send(%L)$q$, k), 'or sent again');

  -- declined, and void
  insert into contracts (job_id, title, body) values (job, 'Addendum', 'An addendum to the electrical agreement covering the detached shop.') returning id into k2;
  perform t.ok((select number = 2 from contracts where id = k2), 'contracts are numbered per job');
  tok := contract_send(k2);
  update contracts set status = 'void' where id = k2;
  perform t.as_anon();
  perform t.ok(sign_get(tok)->>'state' = 'revoked', 'voiding a sent contract takes its link down');
  perform t.refused(format($q$select sign_submit(%L, 'accepted', 'Bo Builder', '', %L)$q$, tok, sig), 'and it can no longer be signed');
  perform t.as_user(u_o);
  insert into contracts (job_id, title, body) values (job, 'Addendum 2', 'A second addendum to the electrical agreement, for the pool equipment.') returning id into k2;
  tok := contract_send(k2);
  perform t.as_anon();
  perform sign_submit(tok, 'declined', 'Bo Builder', '', null);
  perform t.as_user(u_o);
  perform t.ok((select status = 'declined' and signed_at is null from contracts where id = k2), 'a declined contract is marked declined');
  insert into contracts (job_id, title, body) values (job, 'Scratch', 'draft') returning id into k2;
  delete from contracts where id = k2;
  perform t.ok(not exists (select 1 from contracts where id = k2), 'a draft can be deleted');
  perform t.as_user(u_b);
  perform t.ok((select count(*) = 0 from contracts) and (select count(*) = 0 from contract_templates), 'another company sees none of it');
  perform t.refused(format($q$select contract_send(%L)$q$, k), 'and can''t send this company''s contract');

  -- a lead as a project: files, a site visit, the log, a contract, and becoming a job
  perform t.as_user(u_e);
  insert into leads (title, customer_id, address, city, plan_name, stage_id) values ('12 Heron Way', cust, '12 Heron Way', 'Celina', 'The Oak', (select id from lead_stages where company_id = co and not is_won and not is_lost order by position limit 1)) returning id into lead;
  insert into lead_files (lead_id, kind, name, path) values (lead, 'plan', 'Heron plan.pdf', co || '/leads/' || lead || '/plan.pdf');
  perform t.ok(_file_ok(co || '/leads/' || lead || '/plan.pdf', true), 'an estimator can add a plan to a lead');
  insert into lead_visits (lead_id, kind, at, assigned_to, notes) values (lead, 'site_visit', now() + interval '2 days', u_p, 'Walk the slab with the builder.');
  perform lead_log(lead, 'call', 'Talked to Bo; plans are final next week.'); perform lead_log(lead, 'email', 'Sent our insurance certificate.');
  perform t.refused(format($q$select lead_log(%L, 'rumor', 'x')$q$, lead), 'the log takes notes, calls, emails, texts and meetings only');
  insert into contracts (lead_id, title, body) values (lead, 'Preconstruction agreement', 'A preconstruction services agreement for 12 Heron Way between the parties.') returning id into k;
  tok := contract_send(k);
  perform t.as_admin();
  perform t.ok((select count(*) = 1 from notifications where user_id = u_p and title = 'Site Visit: 12 Heron Way' and link = '/leads/' || lead and body like '%at 12 Heron Way')
    and (select count(*) = 2 from activity where entity = 'lead' and entity_id = lead and action in ('call','email') and actor_name = 'Eddie Estimator')
    and exists (select 1 from activity where entity = 'lead' and entity_id = lead and action = 'contract_sent'),
    'the person assigned a site visit is told; calls and emails are logged with who wrote them; the contract is logged on the lead');
  perform t.as_anon();
  perform t.ok(sign_get(tok)->'snapshot'->>'job' = '12 Heron Way' and sign_get(tok)->'snapshot'->>'customer' = 'Bluebonnet Homes', 'a contract on a lead names the project and the customer');
  perform sign_submit(tok, 'accepted', 'Bo Builder', '', sig);
  perform t.as_user(u_s);
  perform t.ok((select count(*) = 1 from lead_visits where lead_id = lead) and (select count(*) = 1 from lead_files where lead_id = lead) and _file_ok(co || '/leads/' || lead || '/plan.pdf', false) and not _file_ok(co || '/leads/' || lead || '/plan.pdf', true),
    'a scheduler sees the lead''s visits and files but can''t change its files');
  perform t.refused(format($q$insert into lead_visits (lead_id, at) values (%L, now())$q$, lead), 'or schedule a visit');
  perform t.refused(format($q$select lead_to_job(%L)$q$, lead), 'or turn it into a job');
  perform t.as_user(u_l);
  perform t.ok((select count(*) = 0 from lead_visits) and (select count(*) = 0 from lead_files) and not _file_ok(co || '/leads/' || lead || '/plan.pdf', false), 'a crew lead sees nothing of a lead');
  perform t.as_user(u_b);
  perform t.ok((select count(*) = 0 from lead_visits) and (select count(*) = 0 from lead_files) and not _file_ok(co || '/leads/' || lead || '/plan.pdf', false), 'nor does another company');
  perform t.refused(format($q$insert into lead_visits (lead_id, at) values (%L, now())$q$, lead), 'which can''t schedule on it');
  perform t.refused(format($q$insert into contracts (lead_id, title, body) values (%L, 'x', 'y')$q$, lead), 'or write a contract on it');
  perform t.refused(format($q$select lead_log(%L, 'note', 'x')$q$, lead), 'or write in its log');
  perform t.as_user(u_e);
  insert into estimates (lead_id, customer_id, name, address, labor_rate) values (lead, cust, '12 Heron Way', '12 Heron Way', 60) returning id into est2;
  insert into estimate_lines (estimate_id, position, description, phase, qty, material_cost, labor_hours) values (est2, 1, 'Rough-in', 'rough', 1, 800, 10);
  tok := proposal_publish(est2);
  job := lead_to_job(lead);
  perform t.refused(format($q$select lead_to_job(%L)$q$, lead), 'a lead becomes a job once');
  insert into contracts (job_id, title, body) values (job, 'Electrical agreement', 'The electrical work agreement for 12 Heron Way between the parties.') returning id into k2;
  perform t.as_admin();
  perform t.ok((select name = '12 Heron Way' and customer_id = cust and lead_id = lead and plan_name = 'The Oak' and estimate_id is null and contract_amount = 0 from jobs where id = job)
    and (select count(*) = 1 and min(path) = co || '/leads/' || lead || '/plan.pdf' and min(kind) = 'plan' from job_files where job_id = job)
    and (select closed_at is not null and (select is_won from lead_stages where id = stage_id) from leads where id = lead)
    and (select number = 2 and lead_id = lead from contracts where id = k2),
    'the job starts with the lead''s customer, address, plan and files; the lead is won; the project''s contracts are numbered together');
  perform t.as_user(u_l);
  perform t.ok(not _file_ok(co || '/leads/' || lead || '/plan.pdf', false), 'a crew with no work order on the new job still can''t open its plan');
  perform t.as_admin();
  select total into n from estimates where id = est2;
  perform t.as_anon();
  perform sign_submit(tok, 'accepted', 'Bo Builder', '', sig);
  perform t.as_admin();
  perform t.ok((select estimate_id = est2 and contract_amount = n from jobs where id = job) and (select job_id = job from estimates where id = est2) and (select count(*) = 1 from job_budget_lines where job_id = job),
    'a proposal sent while it was a lead, signed after it became a job, sets that job''s contract');
  perform t.as_admin();
  delete from jobs where id = other;
  raise notice 'ALL CHECKS PASSED';
end $$;
