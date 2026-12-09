-- The builder's page: one private link per customer.
do $$
declare u_o uuid; u_p uuid; u_s uuid; u_b uuid; co uuid; cust uuid; other uuid; job uuid; ojob uuid; j jsonb; p jsonb; tok text; tok2 text; n0 int; inv uuid; x jsonb;
begin
  perform t.as_admin();
  select id into u_o from auth.users where email = 'owner@a.test'; select id into u_p from auth.users where email = 'pm@a.test'; select id into u_s from auth.users where email = 'sched@a.test'; select id into u_b from auth.users where email = 'owner@b.test';
  select company_id into co from profiles where id = u_o;
  begin
    insert into customers (company_id, name) values (co, 'Portal Builder') returning id into cust; insert into customers (company_id, name) values (co, 'Someone Else Homes') returning id into other;
    insert into jobs (company_id, customer_id, name, address, city, contract_amount, sqft_living) values (co, cust, 'Lot 9 Portal Ridge', '9 Portal Way', 'Celina', 18000, 2000) returning id into job;
    insert into jobs (company_id, customer_id, name, address, contract_amount, status) values (co, cust, 'Lot 3 Canceled', '3 Gone St', 5000, 'canceled');
    insert into jobs (company_id, customer_id, name, address, contract_amount) values (co, other, 'Lot 1 Not Theirs', '1 Other St', 9000) returning id into ojob;
    insert into inspections (company_id, job_id, kind, scheduled_for, result) values (co, job, 'rough', current_date + 2, 'pending');
    insert into permits (company_id, job_id, kind, number, status) values (co, job, 'Electrical', 'P-1', 'issued');
    insert into change_orders (company_id, job_id, title, amount) values (co, job, 'Add patio fan', 450), (co, job, 'Internal draft', 99); 
    insert into invoices (company_id, job_id, title, due_date) values (co, job, 'Rough-in draw', current_date + 10) returning id into inv; insert into invoice_lines (company_id, invoice_id, description, amount) values (co, inv, 'Rough-in draw', 9000);
    update invoices set status = 'sent' where id = inv;
    insert into invoices (company_id, job_id, title) values (co, job, 'Draft not sent');
    insert into invoices (company_id, job_id, title) values (co, ojob, 'Other customer invoice') returning id into inv; update invoices set status = 'sent' where id = inv;
    perform t.as_user(u_s); perform t.refused(format('select portal_link(%L)', cust), 'the scheduler can''t make a builder link');
    perform t.as_user(u_b); perform t.refused(format('select portal_link(%L)', cust), 'nor can another company');
    perform t.as_user(u_p); tok2 := change_order_send((select id from change_orders where job_id = job and title = 'Add patio fan'));
    perform t.refused(format($q$select portal_link_send(%L, 'bo@builder.test')$q$, cust), 'there is nothing to send before the link is made');
    j := portal_link(cust); tok := j->>'token';
    perform t.ok(length(tok) = 48 and (j->>'views')::int = 0 and portal_link(cust)->>'token' = tok, 'a customer has one link; asking again gives the same one');
    perform t.refused(format($q$select portal_link_send(%L, 'not an address')$q$, cust), 'it is sent to a real address');
    perform t.as_admin(); select count(*) into n0 from outbox where company_id = co; perform t.as_user(u_p);
    perform portal_link_send(cust, 'Bo@Builder.test');
    perform t.as_admin(); perform t.ok((select count(*) = n0 + 1 from outbox where company_id = co) and (select to_addr = 'bo@builder.test' and link = '/portal/' || tok and subject like 'Your projects with %' from outbox where company_id = co order by created_at desc limit 1)
      and (select send_count = 1 and sent_to = 'bo@builder.test' from portal_links where token = tok), 'sending queues one email with the page''s link');
    -- what a visitor holding the link sees
    perform t.as_anon();
    p := portal_get(tok); x := p->'jobs'->0;
    perform t.ok(p->>'state' = 'open' and p->>'customer' = 'Portal Builder' and p->'company'->>'name' is not null and jsonb_array_length(p->'jobs') = 1 and x->>'name' = 'Lot 9 Portal Ridge' and (x->>'contract')::numeric = 18000,
      'the page shows the builder''s own houses: not a canceled one, not another customer''s');
    perform t.ok(jsonb_array_length(x->'inspections') = 1 and x->'permits'->0->>'number' = 'P-1' and jsonb_array_length(x->'change_orders') = 1 and x->'change_orders'->0->>'title' = 'Add patio fan' and x->'change_orders'->0->>'sign' = tok2
      and jsonb_array_length(x->'invoices') = 1 and (x->'invoices'->0->>'total')::numeric = 9000, 'with its inspections, permits, the change orders sent to them, and the invoices sent to them, never drafts; a change order waiting on them carries its signing link');
    perform t.ok(p::text !~ '(cost|rate|crew|base_amount|profit|hourly)', 'and nothing about costs, rates or crews');
    perform t.ok(portal_get('nope')->>'state' = 'missing' and portal_get(null)->>'state' = 'missing', 'a wrong link shows nothing');
    perform t.ok((select count(*) = 0 from pg_class c where c.relname = 'portal_links' and has_table_privilege('anon', c.oid, 'select')), 'the links themselves can''t be read');
    perform t.as_user(u_p);
    j := portal_link(cust); perform t.ok((j->>'views')::int >= 1 and j->>'last_viewed_at' is not null, 'the office can see it has been opened');
    perform portal_revoke(cust);
    perform t.as_anon(); perform t.ok(portal_get(tok)->>'state' = 'missing', 'turned off, the old link shows nothing');
    perform t.as_user(u_p); tok2 := portal_link(cust)->>'token'; perform t.ok(tok2 <> tok, 'and the next ask makes a fresh one');
    raise exception 'undo';
  exception when others then if sqlerrm <> 'undo' then raise; end if; end;
  raise notice 'ALL CHECKS PASSED';
end $$;
