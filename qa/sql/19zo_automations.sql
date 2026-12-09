-- Automations: when this happens, do that.
do $$
declare u_o uuid; u_p uuid; u_b uuid; co uuid; cust uuid; job uuid; insp uuid; inv uuid; a1 uuid; a2 uuid; a3 uuid; a4 uuid; n0 int; n int;
begin
  perform t.as_admin();
  select id into u_o from auth.users where email = 'owner@a.test'; select id into u_p from auth.users where email = 'pm@a.test'; select id into u_b from auth.users where email = 'owner@b.test';
  select company_id into co from profiles where id = u_o;
  begin
    insert into customers (company_id, name, email) values (co, 'Auto Homes', 'bo@autohomes.test') returning id into cust;
    insert into jobs (company_id, customer_id, name, address, city) values (co, cust, 'Lot 8 Auto', '8 Auto Way', 'Celina') returning id into job;
    insert into inspections (company_id, job_id, kind, scheduled_for) values (co, job, 'rough', current_date) returning id into insp;
    perform t.as_user(u_p); perform t.refused($q$insert into automations (name, trigger, action, subject) values ('x', 'job_status', 'notify', 'x')$q$, 'only the owner writes rules');
    perform t.as_user(u_o);
    perform t.refused($q$insert into automations (name, trigger, action, subject) values ('x', 'job_status', 'email_customer', 'Hi')$q$, 'an email rule needs its wording');
    insert into automations (name, trigger, param, action, roles, subject, body) values ('Tell accounting at trim', 'job_status', 'trim', 'notify', '{accounting,pm}', '{job} is at trim: bill the rough-in', 'For {customer} at {address}.') returning id into a1;
    insert into automations (name, trigger, param, action, subject, body) values ('Tell the builder it passed', 'inspection_result', 'passed', 'email_customer', 'Inspection passed at {address}', 'Hello {customer}, the {what} on {date}. Thank you, {company}.') returning id into a2;
    insert into automations (name, trigger, param, action, subject, body) values ('Overdue nudge', 'invoice_overdue', '7', 'email_customer', 'Invoice past due', 'Our invoice for {job} ({amount}) was due {date}.') returning id into a3;
    insert into automations (name, trigger, param, action, subject, active) values ('Off rule', 'job_status', 'trim', 'notify', 'never', false) returning id into a4;
    perform t.as_admin(); select count(*) into n0 from notifications where company_id = co;
    perform t.as_user(u_o); update jobs set status = 'rough_in' where id = job;
    perform t.as_admin(); perform t.ok((select count(*) = n0 from notifications where company_id = co), 'a rule for the trim stage does nothing at rough-in');
    perform t.as_user(u_o); update jobs set status = 'trim' where id = job;
    perform t.as_admin();
    perform t.ok((select count(*) from notifications where company_id = co and title like 'J-%Lot 8 Auto is at trim: bill the rough-in' and body = 'For Auto Homes at 8 Auto Way, Celina.' and link = '/jobs/' || job) = (select count(*) from profiles where company_id = co and active and role in ('accounting','pm')),
      'moving the job to trim tells accounting and the project managers, with the blanks filled in');
    perform t.ok((select run_count = 1 and last_run_at is not null from automations where id = a1) and (select run_count = 0 from automations where id = a4), 'the run is counted; a rule turned off doesn''t run');
    perform t.as_user(u_p); update inspections set result = 'passed', result_on = current_date where id = insp;
    perform t.as_admin();
    perform t.ok(exists (select 1 from outbox where company_id = co and to_addr = 'bo@autohomes.test' and subject = 'Inspection passed at 8 Auto Way, Celina' and body like 'Hello Auto Homes, the Rough inspection passed on %Thank you, Acme Electric.%')
      and exists (select 1 from messages where customer_id = cust and created_name = 'Automation: Tell the builder it passed'), 'a passed inspection emails the customer and the email is in their message thread');
    update inspections set result = 'pending' where id = insp; update inspections set result = 'passed' where id = insp;
    perform t.ok((select count(*) = 1 from outbox where to_addr = 'bo@autohomes.test' and subject like 'Inspection passed%'), 'a rule acts once per record, not again when the same thing is saved twice');
    -- overdue
    insert into invoices (company_id, job_id, title, due_date) values (co, job, 'Rough draw', current_date - 6) returning id into inv; insert into invoice_lines (company_id, invoice_id, description, amount) values (co, inv, 'Rough draw', 4000); update invoices set status = 'sent' where id = inv;
    perform t.ok(automations_daily() = 0, 'an invoice six days late doesn''t trip a seven-day rule');
    update invoices set due_date = current_date - 7 where id = inv;
    n := automations_daily();
    perform t.ok(n = 1 and exists (select 1 from outbox where to_addr = 'bo@autohomes.test' and subject = 'Invoice past due' and body like '%($4,000.00) was due %') and automations_daily() = 0, 'at seven days the customer is emailed once');
    -- a customer with no email, and a broken rule, stop nothing
    update customers set email = '' where id = cust; update jobs set status = 'final' where id = job;
    insert into inspections (company_id, job_id, kind) values (co, job, 'final') returning id into insp; update inspections set result = 'passed' where id = insp;
    perform t.ok(exists (select 1 from automation_runs where automation_id = a2 and entity_id = insp and result = 'skipped'), 'with no email on file the rule is recorded as skipped');
    perform t.as_user(u_b); perform t.ok((select count(*) = 0 from automations) and (select count(*) = 0 from automation_runs), 'another company sees no rules or runs');
    raise exception 'undo';
  exception when others then if sqlerrm <> 'undo' then raise; end if; end;
  perform t.as_admin();
end $$;
