-- The selection studio.
do $$
declare u_o uuid; u_p uuid; u_s uuid; u_b uuid; co uuid; cust uuid; job uuid; i1 uuid; i2 uuid; i3 uuid; j jsonb; g jsonb; tok text; o1 uuid; o2 uuid; r jsonb; cid uuid; sig text := 'data:image/png;base64,iVBORw0KGgo='; c0 numeric;
begin
  perform t.as_admin();
  select id into u_o from auth.users where email = 'owner@a.test'; select id into u_p from auth.users where email = 'pm@a.test'; select id into u_s from auth.users where email = 'sched@a.test'; select id into u_b from auth.users where email = 'owner@b.test';
  select company_id into co from profiles where id = u_o;
  begin
    insert into customers (company_id, name) values (co, 'Select Homes') returning id into cust;
    insert into jobs (company_id, customer_id, name, address, city, contract_amount) values (co, cust, 'Lot 3 Select', '3 Select St', 'Celina', 20000) returning id into job;
    insert into price_items (company_id, name, category, price, selectable, blurb) values (co, 'Add a recessed can', 'Lighting', 145, true, 'One 6 inch LED can, wired to an existing switch.') returning id into i1;
    insert into price_items (company_id, name, category, price, selectable) values (co, 'EV charger circuit, 50 amp', 'Power', 950, true) returning id into i2;
    insert into price_items (company_id, name, category, price) values (co, 'Service call, first hour', 'Service', 185) returning id into i3;
    perform t.as_user(u_s); perform t.refused(format('select selection_start(%L)', job), 'a scheduler can''t offer selections');
    perform t.as_user(u_b); perform t.refused(format('select selection_start(%L)', job), 'nor another company');
    perform t.as_user(u_p); j := selection_start(job, ' Lighting and power upgrades ', 'Pick what you would like.');
    tok := j->>'token';
    perform t.ok(jsonb_array_length(j->'options') = 2 and j->>'title' = 'Lighting and power upgrades' and j->'options'->0->>'name' = 'Add a recessed can' and j->>'status' = 'open', 'with no list given, the items marked for the studio are offered');
    perform t.refused(format('select * from selections where job_id = %L', job), 'the tables are reached only through the functions');
    o1 := (j->'options'->0->>'id')::uuid; o2 := (j->'options'->1->>'id')::uuid;
    perform t.as_anon(); g := selection_get(tok);
    perform t.ok(g->>'state' = 'open' and g->'company'->>'name' = 'Acme Electric' and g->>'job' = 'Lot 3 Select' and g->>'customer' = 'Select Homes' and not g ? 'job_id' and (g->>'total')::numeric = 0, 'the customer''s page shows the options and nothing internal');
    perform t.ok(selection_get('nope')->>'state' = 'missing', 'a wrong link shows nothing');
    perform t.refused(format($q$select selection_submit(%L, '[]', 'Bo Builder')$q$, tok), 'nothing chosen is refused');
    perform t.refused(format($q$select selection_submit(%L, '[{"id":"%s","qty":2}]', '')$q$, tok, o1), 'a name is needed');
    perform t.as_admin(); select contract_amount into c0 from jobs where id = job;
    perform t.as_anon(); r := selection_submit(tok, jsonb_build_array(jsonb_build_object('id', o1, 'qty', 4, 'room', 'Game room'), jsonb_build_object('id', o2, 'qty', 0), jsonb_build_object('id', gen_random_uuid(), 'qty', 9)), 'Bo Builder');
    perform t.ok((r->>'total')::numeric = 580 and length(r->>'sign') = 48, 'submitting gives the total and a link to sign');
    perform t.as_admin(); select change_order_id into cid from selections where token = tok;
    perform t.ok((select status = 'sent' and amount = 580 and title = 'Lighting and power upgrades' and description like 'Chosen by Bo Builder%' from change_orders where id = cid)
      and (select count(*) = 1 and max(description) = 'Add a recessed can' and max(location) = 'Game room' and max(qty) = 4 and max(amount) = 580 from change_order_lines where change_order_id = cid)
      and (select contract_amount = c0 from jobs where id = job), 'the picks become a change order out for signature; the contract doesn''t move yet');
    perform t.ok(exists (select 1 from notifications where company_id = co and title like 'Bo Builder chose 1 option for J-%Lot 3 Select'), 'the office is told');
    perform t.as_anon(); perform t.refused(format($q$select selection_submit(%L, '[{"id":"%s","qty":1}]', 'Bo Builder')$q$, tok, o1), 'the same selections can''t be sent in twice');
    g := selection_get(tok); perform t.ok(g->>'state' = 'converted' and g->>'sign' = r->>'sign' and (g->>'total')::numeric = 580, 'the page then points to the signing link');
    perform sign_submit(r->>'sign', 'accepted', 'Bo Builder', 'Owner', sig, true);
    perform t.as_admin(); perform t.ok((select status = 'approved' from change_orders where id = cid) and (select contract_amount = c0 + 580 from jobs where id = job), 'signing it approves the change order and adds it to the contract');
    perform t.as_user(u_p); j := selection_list(job); perform t.ok(j->0->>'status' = 'converted' and j->0->'change_order'->>'status' = 'approved' and j->0->>'submitted_name' = 'Bo Builder', 'the office sees it through to approved');
    j := selection_start(job, '', '', array[i3]); perform t.ok(jsonb_array_length(j->'options') = 1 and j->'options'->0->>'name' = 'Service call, first hour', 'a chosen list of items can be offered instead');
    perform selection_close((j->>'id')::uuid);
    perform t.as_anon(); perform t.refused(format($q$select selection_submit(%L, '[{"id":"%s","qty":1}]', 'Bo Builder')$q$, j->>'token', j->'options'->0->>'id'), 'a closed selection takes no picks');
    perform t.as_user(u_p); perform t.refused(format('select change_order_send(%L)', cid), 'sending still refuses an approved change order');
    raise exception 'undo';
  exception when others then if sqlerrm <> 'undo' then raise; end if; end;
  perform t.as_admin();
end $$;
