-- Purchasing: an order, what was received against it, and the vendor's bill for it.
do $$
declare u_o uuid; u_p uuid; u_a uuid; u_s uuid; u_e uuid; u_b uuid; u_emp uuid; co uuid; job uuid; ven uuid; ven2 uuid; po uuid; po2 uuid; l1 uuid; l2 uuid; b uuid; b2 uuid; rq uuid; j jsonb; x jsonb; r uuid;
begin
  perform t.as_admin();
  select id into u_o from auth.users where email = 'owner@a.test'; select id into u_p from auth.users where email = 'pm@a.test'; select id into u_a from auth.users where email = 'acct@a.test';
  select id into u_s from auth.users where email = 'sched@a.test'; select id into u_e from auth.users where email = 'est@a.test'; select id into u_b from auth.users where email = 'owner@b.test'; select id into u_emp from auth.users where email = 'emp@a.test';
  select company_id into co from profiles where id = u_o; select id into job from jobs where company_id = co and status not in ('closed','canceled') order by number limit 1;
  begin
    perform t.as_user(u_a); perform fin_balance(current_date);
    insert into vendors (name) values ('PO Supply') returning id into ven; insert into vendors (name) values ('Other Supply') returning id into ven2;
    perform t.as_user(u_emp); insert into material_requests (job_id, items) values (job, '10 boxes') returning id into rq;
    perform t.as_user(u_e); perform t.refused('select po_list()', 'an estimator has no purchasing');
    perform t.ok((select count(*) = 0 from purchase_orders), 'and the tables themselves are closed');
    perform t.as_user(u_s);
    perform t.refused(format($q$select po_save('{"vendor_id":"%s","lines":[]}')$q$, ven), 'an order needs a line');
    perform t.refused(format($q$select po_save('{"vendor_id":"%s","lines":[{"description":"Wire","qty":0}]}')$q$, ven), 'a line needs a quantity');
    perform t.refused($q$select po_save('{"lines":[{"description":"Wire","qty":1}]}')$q$, 'and a vendor');
    po := po_save(jsonb_build_object('vendor_id', ven, 'job_id', job, 'phase', 'rough', 'needed_by', current_date + 3, 'deliver_to', 'Jobsite', 'request_id', rq,
      'lines', jsonb_build_array(jsonb_build_object('description', 'NM cable', 'unit', 'roll', 'qty', 10, 'unit_cost', 90), jsonb_build_object('description', 'Boxes', 'qty', 100, 'unit_cost', 0.5))));
    j := po_get(po); l1 := (j->'lines'->0->>'id')::uuid; l2 := (j->'lines'->1->>'id')::uuid;
    perform t.ok(j->>'status' = 'draft' and (j->>'total')::numeric = 950 and (j->>'number')::int >= 1 and j->>'vendor' = 'PO Supply' and j->>'job' like 'J-%' and j->'lines'->1->>'unit' = 'ea' and (j->>'received_value')::numeric = 0,
      'the scheduler writes an order: two lines, 950 in all, still a draft');
    perform t.refused(format($q$select po_receive(%L, '[{"line_id":"%s","qty":1}]')$q$, po, l1), 'a draft can''t be received');
    perform t.as_user(u_a); perform t.refused(format($q$select po_bill(%L, '{}')$q$, po), 'or billed');
    perform t.as_user(u_b); perform t.refused(format($q$select po_get(%L)$q$, po), 'another company can''t open it'); perform t.refused(format($q$select po_set_status(%L, 'ordered')$q$, po), 'or move it');
    perform t.as_user(u_s);
    po := po_save(jsonb_build_object('id', po, 'vendor_id', ven, 'job_id', job, 'phase', 'rough', 'lines', jsonb_build_array(jsonb_build_object('description', 'NM cable', 'unit', 'roll', 'qty', 10, 'unit_cost', 100), jsonb_build_object('description', 'Boxes', 'qty', 100, 'unit_cost', 0.5))));
    j := po_get(po); l1 := (j->'lines'->0->>'id')::uuid; l2 := (j->'lines'->1->>'id')::uuid;
    perform t.ok((j->>'total')::numeric = 1050, 'a draft can be changed');
    perform po_set_status(po, 'ordered');
    perform t.as_admin(); perform t.ok((select status = 'ordered' and order_date is not null from purchase_orders where id = po) and (select status = 'ordered' from material_requests where id = rq), 'placing it dates it and marks the field''s request as ordered');
    perform t.as_user(u_s);
    perform t.refused(format($q$select po_receive(%L, '[{"line_id":"%s","qty":11}]')$q$, po, l1), 'more than was ordered can''t be received');
    perform t.refused(format($q$select po_receive(%L, '[{"line_id":"%s","qty":0}]')$q$, po, l1), 'a receipt needs a quantity');
    perform po_receive(po, jsonb_build_array(jsonb_build_object('line_id', l1, 'qty', 4), jsonb_build_object('line_id', l2, 'qty', 100)), current_date, 'First drop');
    j := po_get(po);
    perform t.ok(j->>'status' = 'partial' and (j->>'received_value')::numeric = 450 and jsonb_array_length(j->'receipts') = 2 and (j->'lines'->0->>'received_qty')::numeric = 4, 'a first delivery: partly in, 450 worth received');
    perform t.refused(format($q$select po_save('{"id":"%s","vendor_id":"%s","lines":[{"description":"x","qty":1}]}')$q$, po, ven), 'once something is in, the lines are fixed');
    perform t.refused(format($q$select po_set_status(%L, 'canceled')$q$, po), 'and it can''t be canceled');
    perform t.refused(format($q$select po_bill(%L, '{"number":"A1"}')$q$, po), 'the scheduler can''t enter the bill');
    perform t.ok((select count(*) = 0 from job_po_committed(job)), 'and sees no committed cost');
    perform t.as_user(u_p); perform t.ok((select committed = 1050 from job_po_committed(job)) and (select count(*) = 1 from job_po_committed() where job_id = job), 'the placed order commits its 1,050 to the job');
    -- the bill for what came in
    perform t.as_user(u_a);
    b := po_bill(po, jsonb_build_object('number', 'INV-100', 'bill_date', current_date, 'extra', 12.5));
    perform t.as_admin();
    perform t.ok((select total = 462.50 and po_id = po and status = 'open' and notes like 'PO-%' from bills where id = b) and (select count(*) = 3 and bool_and(job_id = job) from bill_lines where bill_id = b)
      and (select billed_qty = 4 from po_lines where id = l1) and (select count(*) = 2 from job_costs c join bill_lines bl on bl.id = c.bill_line_id where bl.bill_id = b and bl.description not like 'Tax%') ,
      'the bill covers exactly what was received, at the order''s prices, plus tax and freight, and lands on the job''s costs');
    perform t.as_user(u_a); perform t.refused(format($q$select po_bill(%L, '{}')$q$, po), 'nothing more to bill until more arrives');
    perform t.as_user(u_s); perform po_receive(po, jsonb_build_array(jsonb_build_object('line_id', l1, 'qty', 6)));
    select (v->>'id')::uuid into r from jsonb_array_elements(po_get(po)->'receipts') v where (v->>'qty')::numeric = 6;
    perform t.as_admin(); perform t.ok((select status = 'received' from purchase_orders where id = po) and (select status = 'delivered' from material_requests where id = rq), 'the rest arrives: the order is in and the request is delivered');
    perform t.as_user(u_a); b2 := po_bill(po, jsonb_build_object('number', 'INV-101'));
    j := po_get(po);
    perform t.ok((j->>'billed')::numeric = 1062.50 and (j->>'received_value')::numeric = 1050 and jsonb_array_length(j->'bills') = 2 and (j->'lines'->0->>'billed_qty')::numeric = 10, 'a second bill covers the rest: ordered, received and billed can be compared');
    perform t.ok((select committed = 0 and orders = 1 from job_po_committed(job)), 'fully billed, the order commits nothing more to the job');
    perform t.refused(format($q$select po_receipt_undo(%L)$q$, r), 'a billed receipt can''t be taken back');
    perform bill_undo(b2, true);
    perform t.as_admin(); perform t.ok((select billed_qty = 4 from po_lines where id = l1) and (select billed_qty = 100 from po_lines where id = l2), 'voiding the second bill gives back just its quantities');
    perform t.as_user(u_s); perform po_receipt_undo(r);
    perform t.ok(po_get(po)->>'status' = 'partial', 'then the receipt can be taken back, and the order is partly in again');
    perform po_set_status(po, 'closed'); perform t.ok(po_get(po)->>'status' = 'closed', 'an order can be closed short');
    perform t.as_user(u_p); perform t.ok((select count(*) = 0 from job_po_committed(job)), 'a closed order commits nothing'); perform t.as_user(u_s);
    perform t.refused(format($q$select po_receive(%L, '[{"line_id":"%s","qty":1}]')$q$, po, l1), 'a closed order takes no more');
    perform po_set_status(po, 'open'); perform t.ok(po_get(po)->>'status' = 'partial', 'and opened again');
    -- a bill typed in by hand can be tied to an order from the same vendor
    perform t.as_user(u_a);
    b2 := bill_save(jsonb_build_object('vendor_id', ven2, 'bill_date', current_date, 'lines', jsonb_build_array(jsonb_build_object('account_id', (select id from fin_accounts where company_id = co and sys = 'materials'), 'amount', 40))));
    perform t.refused(format($q$select bill_link_po(%L, %L)$q$, b2, po), 'a bill ties only to its own vendor''s order');
    update vendors set name = name where id = ven2;
    po2 := po_save(jsonb_build_object('vendor_id', ven2, 'lines', jsonb_build_array(jsonb_build_object('description', 'Tape', 'qty', 5, 'unit_cost', 8))));
    perform t.refused(format($q$select bill_link_po(%L, %L)$q$, b2, po2), 'and not to a draft');
    perform po_set_status(po2, 'ordered'); perform bill_link_po(b2, po2);
    perform t.ok((po_get(po2)->>'billed')::numeric = 40, 'tied to its order, it counts as billed against it');
    perform bill_link_po(b2, null); perform t.refused(format($q$select po_set_status(%L, 'draft')$q$, po), 'an order with deliveries can''t go back to draft');
    perform po_set_status(po2, 'canceled');
    j := po_list();
    perform t.ok((select count(*) = 2 from jsonb_array_elements(j) v where v->>'id' in (po::text, po2::text)) and (select v->>'status' = 'canceled' from jsonb_array_elements(j) v where v->>'id' = po2::text), 'the list shows both orders');
    perform t.as_admin(); perform t.ok(not has_function_privilege('anon', 'public.po_list()', 'execute') and not has_function_privilege('authenticated', 'public._po_json(public.purchase_orders)', 'execute'), 'nothing here is open to the public');
    -- sample data
    select id into u_s from auth.users where email = 'sampleowner@sample.test'; select company_id into co from profiles where id = u_s;
    perform t.as_user(u_s); if (demo_status()->>'loaded')::boolean then perform demo_clear(); end if; perform demo_load();
    j := po_list();
    perform t.ok(jsonb_array_length(j) = 2 and (select count(*) = 1 from jsonb_array_elements(j) v where v->>'status' = 'partial' and (v->>'received_value')::numeric > 0) and (select count(*) = 1 from jsonb_array_elements(j) v where v->>'status' = 'ordered'), 'the sample company has an order on the way and one partly in');
    perform demo_clear(); perform t.as_admin(); perform t.ok((select count(*) = 0 from purchase_orders where company_id = co), 'and they go when the sample data goes');
    raise exception 'undo';
  exception when others then if sqlerrm <> 'undo' then raise; end if; end;
  raise notice 'ALL CHECKS PASSED';
end $$;
