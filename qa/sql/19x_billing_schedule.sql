-- Billing schedules: payments by share or amount, when each comes due, one click to a draft invoice, and what is left to bill.
do $$
declare u_o uuid; u_p uuid; u_a uuid; u_e uuid; u_s uuid; u_b uuid; co uuid; crew uuid; job uuid; job2 uuid; m1 uuid; m2 uuid; m3 uuid; m4 uuid; w uuid; inv uuid; j jsonb; x jsonb; n int;
begin
  perform t.as_admin();
  select id into u_o from auth.users where email = 'owner@a.test'; select id into u_p from auth.users where email = 'pm@a.test'; select id into u_a from auth.users where email = 'acct@a.test';
  select id into u_e from auth.users where email = 'est@a.test'; select id into u_s from auth.users where email = 'sched@a.test'; select id into u_b from auth.users where email = 'owner@b.test';
  select company_id into co from profiles where id = u_o; select crew_id into crew from profiles where email = 'lead1@crew.test';
  begin
    perform t.as_user(u_o);
    insert into jobs (name, address, sqft_living, contract_amount) values ('Schedule house', '9 Wren Ct', 2000, 20000) returning id into job;
    insert into jobs (name, address, sqft_living, contract_amount) values ('No schedule house', '11 Wren Ct', 2000, 8000) returning id into job2;
    perform t.as_user(u_e); perform t.refused(format($q$select billing_schedule(%L)$q$, job), 'an estimator can''t read a billing schedule');
    perform t.refused(format($q$select billing_schedule_template(%L, 'deposit')$q$, job), 'or start one');
    perform t.as_user(u_s); perform t.refused($q$select unbilled_work()$q$, 'the scheduler sees no billing');
    perform t.ok((select count(*) = 0 from billing_milestones), 'and can''t read the payments');
    perform t.as_user(u_b); perform t.refused(format($q$select billing_schedule_template(%L, 'deposit')$q$, job), 'another company can''t touch the job');
    perform t.refused(format($q$insert into billing_milestones (job_id, description, pct) values (%L, 'x', 10)$q$, job), 'or add a payment to it');
    perform t.as_user(u_p);
    perform t.refused(format($q$select billing_schedule_template(%L, 'nope')$q$, job), 'an unknown schedule is refused');
    n := billing_schedule_template(job, 'deposit');
    perform t.ok(n = 4, 'the deposit schedule has four payments');
    perform t.refused(format($q$select billing_schedule_template(%L, 'rough_trim')$q$, job), 'a job gets one schedule');
    perform t.refused(format($q$insert into billing_milestones (job_id, description) values (%L, 'neither')$q$, job), 'a payment is a share or an amount');
    perform t.refused(format($q$insert into billing_milestones (job_id, description, pct, amount) values (%L, 'both', 10, 100)$q$, job), 'not both');
    perform t.refused(format($q$insert into billing_milestones (job_id, description, pct, bill_when) values (%L, 'dated', 10, 'date')$q$, job), 'a dated payment needs its date');
    select id into m1 from billing_milestones where job_id = job and position = 1; select id into m2 from billing_milestones where job_id = job and position = 2;
    select id into m3 from billing_milestones where job_id = job and position = 3; select id into m4 from billing_milestones where job_id = job and position = 4;
    j := billing_schedule(job);
    perform t.ok((j->>'contract')::numeric = 20000 and (j->>'scheduled')::numeric = 20000 and (j->>'unscheduled')::numeric = 0 and (j->>'to_bill')::numeric = 20000 and (j->>'ready')::numeric = 2000
      and jsonb_array_length(j->'milestones') = 4 and (j->'milestones'->0->>'state') = 'ready' and (j->'milestones'->0->>'amount')::numeric = 2000
      and (j->'milestones'->1->>'state') = 'planned' and (j->'milestones'->1->>'amount')::numeric = 8000, 'shares of a 20,000 contract: the deposit (2,000) is due at signing, the rest waits');
    -- a change order moves the contract and the shares with it
    perform t.as_admin(); update jobs set contract_amount = 22000 where id = job; perform t.as_user(u_p);
    j := billing_schedule(job);
    perform t.ok((j->'milestones'->0->>'amount')::numeric = 2200 and (j->'milestones'->1->>'amount')::numeric = 8800 and (j->>'scheduled')::numeric = 22000, 'when the contract grows, the shares grow with it');
    -- bill the deposit
    inv := billing_milestone_bill(m1, current_date + 10);
    perform t.ok((select status = 'draft' and total = 2200 and title = 'Deposit at signing' and due_date = current_date + 10 from invoices where id = inv) and (select count(*) = 1 and sum(amount) = 2200 from invoice_lines where invoice_id = inv),
      'one click makes a draft invoice for the payment''s amount');
    perform t.refused(format($q$select billing_milestone_bill(%L)$q$, m1), 'a payment is billed once');
    j := billing_schedule(job);
    perform t.ok((j->'milestones'->0->>'state') = 'draft' and (j->>'ready')::numeric = 2200 and (j->>'billed')::numeric = 0 and (j->>'drafts')::numeric = 2200, 'a draft is not billed yet: it still counts as ready to send');
    update invoices set status = 'sent' where id = inv;
    perform t.as_admin(); update jobs set contract_amount = 24000 where id = job; perform t.as_user(u_p);
    j := billing_schedule(job);
    perform t.ok((j->'milestones'->0->>'state') = 'sent' and (j->'milestones'->0->>'amount')::numeric = 2200 and (j->>'billed')::numeric = 2200 and (j->>'to_bill')::numeric = 21800 and (j->>'ready')::numeric = 0
      and (j->>'unscheduled')::numeric = 200, 'once sent, the payment stays at what was invoiced; a later change order shows as not yet scheduled');
    perform t.refused(format($q$update billing_milestones set pct = 20 where id = %L$q$, m1), 'a billed payment can''t be changed');
    perform t.refused(format($q$delete from billing_milestones where id = %L$q$, m1), 'or deleted');
    update billing_milestones set description = 'Deposit' where id = m1;
    -- rough-in: comes due when every rough-in work order is finished
    perform t.as_admin();
    insert into work_orders (company_id, number, job_id, crew_id, phase, status, job_number, job_name, sqft, rate, base_amount, total_amount, scheduled_start, scheduled_end)
      select co, 990001, job, crew, 'rough', 'scheduled', jb.number, jb.name, 2000, 1, 2000, 2000, current_date + 3, current_date + 5 from jobs jb where jb.id = job returning id into w;
    perform t.as_user(u_a);
    j := billing_schedule(job);
    perform t.ok((j->'milestones'->1->>'state') = 'planned' and (j->'milestones'->1->>'expected_on')::date = current_date + 5, 'rough-in on the calendar: the payment is expected when that work ends');
    j := unbilled_work();
    select v into x from jsonb_array_elements(j->'jobs') v where v->>'job_id' = job::text;
    perform t.ok((x->>'to_bill')::numeric = 21800 and (x->>'ready')::numeric = 0 and (x->>'milestones')::int = 4 and x->'next'->>'description' = 'Rough-in complete' and (x->'next'->>'amount')::numeric = 9600
      and (select (v->>'to_bill')::numeric = 8000 and (v->>'milestones')::int = 0 from jsonb_array_elements(j->'jobs') v where v->>'job_id' = job2::text)
      and (select count(*) = 3 from jsonb_array_elements(j->'upcoming') v where v->>'job_id' = job::text),
      'across the company: what each job has left to bill, its next payment, and a job with no schedule still shows what is unbilled');
    perform t.as_admin(); update work_orders set status = 'complete', completed_at = now() where id = w; perform t.as_user(u_a);
    j := billing_schedule(job);
    perform t.ok((j->'milestones'->1->>'state') = 'ready' and (j->>'ready')::numeric = 9600 and (j->'milestones'->2->>'state') = 'planned', 'rough-in complete: that payment has come due');
    x := unbilled_work();
    perform t.ok((select (v->>'ready')::numeric = 9600 and (v->>'ready_count')::int = 1 from jsonb_array_elements(x->'jobs') v where v->>'job_id' = job::text)
      and (x->'jobs'->0->>'job_id') = job::text, 'it leads the list of work done and not billed');
    -- the office can call a payment due, and a dated one comes due by itself
    update billing_milestones set ready_at = now() where id = m4;
    insert into billing_milestones (job_id, position, description, amount, bill_when, due_on) values (job, 5, 'Generator pad', 200, 'date', current_date - 1);
    insert into billing_milestones (job_id, position, description, amount, bill_when, due_on) values (job, 6, 'Later', 50, 'date', current_date + 30);
    j := billing_schedule(job);
    perform t.ok((j->'milestones'->3->>'state') = 'ready' and (j->'milestones'->4->>'state') = 'ready' and (j->'milestones'->5->>'state') = 'planned' and (j->>'ready')::numeric = 9600 + 2400 + 200,
      'a payment marked due by the office is due; a dated one is due on its date and not before');
    -- voiding the invoice opens the payment again
    update invoices set status = 'void' where id = inv;
    j := billing_schedule(job);
    perform t.ok((j->'milestones'->0->>'state') = 'ready' and (j->'milestones'->0->>'amount')::numeric = 2400 and (j->>'billed')::numeric = 0, 'voiding the invoice opens the payment again at today''s share');
    inv := billing_milestone_bill(m1);
    perform t.ok((select total = 2400 from invoices where id = inv), 'and it can be billed again');
    delete from invoices where id = inv;
    perform t.ok((select invoice_id is null from billing_milestones where id = m1), 'deleting the draft frees the payment');
    update billing_milestones set pct = 12 where id = m1; delete from billing_milestones where id = m1;
    perform t.as_admin(); update jobs set contract_amount = 0 where id = job2; insert into billing_milestones (company_id, job_id, description, pct) values (co, job2, 'Half', 50) returning id into m2;
    perform t.as_user(u_a); perform t.refused(format($q$select billing_milestone_bill(%L)$q$, m2), 'nothing to bill on a job with no contract amount');
    perform t.as_admin(); perform t.refused(format($q$insert into billing_milestones (company_id, job_id, description, pct) values ((select company_id from profiles where id = %L), %L, 'x', 5)$q$, u_b, job), 'a payment can''t sit on another company''s job');
    perform t.ok(not has_function_privilege('anon', 'public.unbilled_work()', 'execute') and not has_function_privilege('authenticated', 'public._bm_rows(uuid)', 'execute'), 'nothing here is open to the public');
    -- the sample houses come with the schedule their sample invoices follow, and it all goes when the sample data goes
    select id into u_s from auth.users where email = 'sampleowner@sample.test'; select company_id into co from profiles where id = u_s;
    perform t.as_user(u_s); if (demo_status()->>'loaded')::boolean then perform demo_clear(); end if; perform demo_load();
    j := unbilled_work();
    perform t.as_admin();
    perform t.ok((select count(*) >= 8 and count(invoice_id) = 4 from billing_milestones where company_id = co)
      and (select count(*) = 0 from billing_milestones m join jobs jb on jb.id = m.job_id where m.company_id = co and jb.billing_method <> 'invoice')
      and jsonb_array_length(j->'jobs') >= 3 and jsonb_array_length(j->'upcoming') >= 4, 'the sample houses have a two-draw schedule, with the four sample invoices on their draws');
    perform t.as_user(u_s); perform demo_clear(); perform t.as_admin();
    perform t.ok((select count(*) = 0 from billing_milestones where company_id = co), 'removing the sample data removes the schedules');
    raise exception 'undo';
  exception when others then if sqlerrm <> 'undo' then raise; end if; end;
  raise notice 'ALL CHECKS PASSED';
end $$;
