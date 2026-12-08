-- Service and warranty calls, and the price book.
do $$
declare u_o uuid; u_p uuid; u_a uuid; u_s uuid; u_e uuid; u_b uuid; u_emp uuid; co uuid; cust uuid; house uuid; c1 uuid; c2 uuid; c3 uuid; pi1 uuid; pi2 uuid; j jsonb; inv uuid; n0 int; sj uuid;
begin
  perform t.as_admin();
  select id into u_o from auth.users where email = 'owner@a.test'; select id into u_p from auth.users where email = 'pm@a.test'; select id into u_a from auth.users where email = 'acct@a.test';
  select id into u_s from auth.users where email = 'sched@a.test'; select id into u_e from auth.users where email = 'est@a.test'; select id into u_b from auth.users where email = 'owner@b.test'; select id into u_emp from auth.users where email = 'emp@a.test';
  select company_id into co from profiles where id = u_o; select id, customer_id into house, cust from jobs where company_id = co and customer_id is not null order by number limit 1;
  select count(*) into n0 from jobs where company_id = co;
  begin
    -- the price book
    perform t.as_user(u_s); perform t.refused($q$insert into price_items (name, price) values ('x', 1)$q$, 'the scheduler can''t change the price book');
    perform t.as_user(u_p); insert into price_items (name, category, unit, price, cost) values ('Replace receptacle', 'Devices', 'ea', 95, 22) returning id into pi1;
    insert into price_items (name, unit, price) values ('Service call, first hour', 'ea', 165) returning id into pi2;
    perform t.refused($q$insert into price_items (name, price) values ('bad', -1)$q$, 'a price can''t be negative');
    perform t.as_user(u_emp); perform t.ok((select count(*) = 2 from price_items where id in (pi1, pi2)), 'field employees can read the price book');
    perform t.as_user(u_b); perform t.ok((select count(*) = 0 from price_items where id in (pi1, pi2)), 'another company can''t');
    -- a new call for a new customer gets its own small job
    perform t.as_user(u_e); perform t.refused($q$select service_save('{"problem":"x","customer_name":"y"}')$q$, 'an estimator can''t open a service call'); perform t.refused('select service_list()', 'or list them');
    perform t.as_user(u_s);
    perform t.refused($q$select service_save('{"customer_name":"Pat Homeowner"}')$q$, 'a call needs the problem');
    perform t.refused($q$select service_save('{"problem":"Lights flicker"}')$q$, 'and a customer');
    c1 := service_save(jsonb_build_object('customer_name', 'Pat Homeowner', 'problem', 'Lights flicker in the kitchen', 'address', '5 Oak St', 'city', 'Celina', 'contact_phone', '555-0100', 'urgent', true));
    j := service_get(c1); sj := (j->>'job_id')::uuid;
    perform t.as_admin();
    perform t.ok(j->>'status' = 'new' and (j->>'own_job')::boolean and j->>'customer' = 'Pat Homeowner' and j->>'access' = 'office' and (j->>'number')::int >= 1
      and (select count(*) = n0 + 1 from jobs where company_id = co) and (select is_service and status = 'final' and address = '5 Oak St' and name like 'Service SC-%' from jobs where id = sj)
      and (select kind = 'homeowner' from customers where name = 'Pat Homeowner' and company_id = co), 'a call for a new customer adds the customer and a small service job of its own');
    -- assign and schedule: the tech is told
    delete from notifications where user_id = u_emp; perform t.as_user(u_s);
    perform t.refused(format($q$select service_save('{"id":"%s","problem":"x","assigned_to":"%s"}')$q$, c1, u_b), 'a call goes to someone on the team');
    perform service_save(jsonb_build_object('id', c1, 'problem', 'Lights flicker in the kitchen', 'address', '5 Oak St', 'city', 'Celina', 'assigned_to', u_emp, 'scheduled_for', current_date + 1, 'time_window', '8 to 10', 'urgent', true));
    perform t.as_admin(); perform t.ok((select status = 'scheduled' from service_calls where id = c1) and (select count(*) = 1 from notifications where user_id = u_emp and title like 'Service call SC-%' and link = '/field/service/' || c1), 'with a day and a person it is scheduled, and that person is told');
    -- the tech's side
    perform t.as_user(u_emp);
    j := service_list(); perform t.ok(jsonb_array_length(j) = 1 and j->0->>'id' = c1::text and j->0->>'total' is null, 'the tech sees their own calls');
    perform t.refused(format($q$select service_save('{"id":"%s","problem":"changed"}')$q$, c1), 'but can''t change the call itself');
    perform service_set_status(c1, 'in_progress');
    perform service_lines_set(c1, jsonb_build_array(jsonb_build_object('price_item_id', pi2, 'description', 'Service call, first hour', 'qty', 1, 'price', 1), jsonb_build_object('price_item_id', pi1, 'description', 'Replace receptacle', 'qty', 3, 'price', 0), jsonb_build_object('description', 'Wire nuts', 'qty', 1, 'price', 50)));
    j := service_get(c1);
    perform t.ok((j->>'total')::numeric = 165 + 285 and j->>'access' = 'tech' and (j->'lines'->2->>'price')::numeric = 0, 'the tech adds work from the price book at the book''s prices, and can''t make up a price');
    perform t.refused(format($q$select service_set_status(%L, 'done')$q$, c1), 'finishing needs a note of what was done');
    perform t.refused(format($q$select service_set_status(%L, 'canceled')$q$, c1), 'a tech can''t cancel'); perform t.refused(format($q$select service_invoice(%L)$q$, c1), 'or bill');
    perform t.as_admin(); delete from notifications where company_id = co; perform t.as_user(u_emp);
    perform service_set_status(c1, 'done', 'Loose neutral at the first receptacle; replaced three worn receptacles.');
    perform t.as_admin(); perform t.ok((select status = 'done' and completed_name is not null from service_calls where id = c1) and (select count(*) = 1 from notifications where user_id = u_s and title like 'Service call SC-% is done' and link = '/service/' || c1), 'finished: the office is told');
    -- a call not theirs
    perform t.as_user(u_s); c2 := service_save(jsonb_build_object('customer_id', cust, 'job_id', house, 'kind', 'warranty', 'problem', 'GFCI in the garage won''t reset'));
    perform t.as_user(u_emp); perform t.refused(format($q$select service_get(%L)$q$, c2), 'a tech can''t open a call that isn''t theirs'); perform t.refused(format($q$select service_lines_set(%L, '[]')$q$, c2), 'or change it');
    perform t.as_user(u_b); perform t.refused(format($q$select service_get(%L)$q$, c1), 'another company can''t open one');
    -- the office prices and bills it
    perform t.as_user(u_s); perform t.refused(format($q$select service_invoice(%L)$q$, c1), 'the scheduler doesn''t bill');
    perform service_lines_set(c1, jsonb_build_array(jsonb_build_object('price_item_id', pi2, 'description', 'Service call, first hour', 'qty', 1, 'price', 165), jsonb_build_object('price_item_id', pi1, 'description', 'Replace receptacle', 'qty', 3, 'price', 90), jsonb_build_object('description', 'Wire nuts', 'qty', 1, 'price', 5)));
    perform t.as_user(u_a); inv := service_invoice(c1, current_date + 10);
    perform t.as_admin();
    perform t.ok((select status = 'draft' and total = 440 and job_id = sj and title like 'Service call SC-%' from invoices where id = inv) and (select count(*) = 3 from invoice_lines where invoice_id = inv)
      and (select status = 'invoiced' and invoice_id = inv from service_calls where id = c1) and (select contract_amount = 440 and status = 'closed' from jobs where id = sj), 'billing makes a draft invoice on the call''s job, with the office''s prices, and closes the job');
    perform t.as_user(u_s); perform t.refused(format($q$select service_lines_set(%L, '[]')$q$, c1), 'an invoiced call is closed to changes'); perform t.refused(format($q$select service_set_status(%L, 'in_progress')$q$, c1), 'and can''t be reopened here');
    -- warranty on a house: rides on the house's job, and closes with nothing to charge
    j := service_get(c2);
    perform t.ok(not (j->>'own_job')::boolean and (j->>'job_id')::uuid = house and j->>'kind' = 'warranty' and (select (v->>'own_job')::boolean from jsonb_array_elements(service_list()) v where v->>'id' = c1::text), 'warranty work on a house rides on the house''s job: no new job');
    perform service_set_status(c2, 'done', 'Replaced the GFCI under warranty.');
    perform t.as_user(u_a); perform t.ok(service_invoice(c2) is null, 'warranty work with nothing to charge closes without an invoice');
    perform t.as_admin(); perform t.ok((select status = 'invoiced' and invoice_id is null from service_calls where id = c2) and (select status <> 'closed' from jobs where id = house), 'and the house''s own job is left as it was');
    -- cancel and bring back
    perform t.as_user(u_s); c3 := service_save(jsonb_build_object('customer_id', cust, 'problem', 'Quote a panel swap'));
    perform t.as_user(u_a); perform t.refused(format($q$select service_invoice(%L)$q$, c3), 'an unfinished call can''t be billed');
    perform t.as_user(u_s); perform service_set_status(c3, 'canceled');
    perform t.as_admin(); perform t.ok((select status = 'canceled' from jobs where id = (select job_id from service_calls where id = c3)), 'canceling a call cancels its own job');
    perform t.as_user(u_s); perform service_set_status(c3, 'new');
    perform t.ok(service_get(c3)->>'status' = 'new' and (select count(*) = 3 from jsonb_array_elements(service_list()) v where v->>'id' in (c1::text, c2::text, c3::text)), 'and it can be brought back; the office list shows every call');
    house := (service_get(c3)->>'job_id')::uuid;
    perform t.ok((select count(*) = 2 from job_directory where is_service and id in (sj, house)), 'service jobs are marked in the job directory');
    perform t.as_admin(); perform t.ok(not has_function_privilege('anon', 'public.service_list()', 'execute') and not has_function_privilege('authenticated', 'public._service_access(public.service_calls)', 'execute'), 'nothing here is open to the public');
    -- sample data
    select id into u_s from auth.users where email = 'sampleowner@sample.test'; select company_id into co from profiles where id = u_s;
    perform t.as_user(u_s); if (demo_status()->>'loaded')::boolean then perform demo_clear(); end if; perform demo_load();
    j := service_list();
    perform t.ok(jsonb_array_length(j) = 2 and (select count(*) = 8 from price_items) and (select count(*) = 1 from jsonb_array_elements(j) v where v->>'kind' = 'warranty') and (select (v->>'total')::numeric = 495 from jsonb_array_elements(j) v where v->>'kind' = 'service') and (demo_status()->>'jobs')::int = 8,
      'the sample company has a price book, a warranty call and a service call with work priced, and still eight houses');
    perform demo_clear(); perform t.as_admin(); perform t.ok((select count(*) = 0 from service_calls where company_id = co) and (select count(*) = 0 from price_items where company_id = co) and (select count(*) = 0 from jobs where company_id = co and is_service), 'and it all goes when the sample data goes');
    raise exception 'undo';
  exception when others then if sqlerrm <> 'undo' then raise; end if; end;
  raise notice 'ALL CHECKS PASSED';
end $$;
