-- Inventory: receive, issue to a job, return, transfer, count, reorder.
do $$
declare u_o uuid; u_s uuid; u_a uuid; u_e uuid; u_b uuid; co uuid; job uuid; mat uuid; shop uuid; truck uuid; j jsonb; it jsonb; n numeric; c0 numeric;
begin
  perform t.as_admin();
  select id into u_o from auth.users where email = 'owner@a.test'; select id into u_s from auth.users where email = 'sched@a.test'; select id into u_a from auth.users where email = 'acct@a.test'; select id into u_e from auth.users where email = 'emp@a.test'; select id into u_b from auth.users where email = 'owner@b.test';
  select company_id into co from profiles where id = u_o; select id into job from jobs where company_id = co and status not in ('closed','canceled') order by number limit 1;
  begin
    perform t.as_user(u_o); insert into materials (name, unit, cost, reorder_point, reorder_qty) values ('12/2 NM-B 250 ft', 'roll', 95, 4, 10) returning id into mat;
    perform t.as_user(u_e); perform t.refused('select inventory_list()', 'a field employee can''t see inventory');
    perform t.as_user(u_s); j := inventory_list(); shop := (j->'locations'->0->>'id')::uuid;
    perform t.ok(jsonb_array_length(j->'locations') = 1 and j->'locations'->0->>'name' = 'Shop', 'the first look makes a Shop to stock');
    select x into it from jsonb_array_elements(j->'items') x where x->>'id' = mat::text;
    perform t.ok((it->>'on_hand')::numeric = 0 and (it->>'low')::boolean, 'a material with a reorder point and nothing on hand is low');
    insert into stock_locations (name, kind) values ('Truck 1', 'truck') returning id into truck;
    perform t.as_user(u_a); perform t.refused(format($q$select stock_move('{"kind":"receive","material_id":"%s","location_id":"%s","qty":5}')$q$, mat, shop), 'accounting can look but not move stock');
    perform t.as_user(u_b); perform t.refused(format($q$select stock_move('{"kind":"receive","material_id":"%s","location_id":"%s","qty":5}')$q$, mat, shop), 'another company can''t touch it');
    perform t.as_user(u_s);
    perform t.refused(format($q$select stock_move('{"kind":"receive","material_id":"%s","location_id":"%s","qty":0}')$q$, mat, shop), 'a quantity is needed');
    perform stock_move(jsonb_build_object('kind', 'receive', 'material_id', mat, 'location_id', shop, 'qty', 12, 'unit_cost', 100));
    perform t.as_admin(); perform t.ok((select cost = 100 from materials where id = mat), 'receiving at a new cost updates the material''s cost');
    perform t.as_user(u_s);
    perform t.refused(format($q$select stock_move('{"kind":"transfer","material_id":"%s","location_id":"%s","to_location_id":"%s","qty":20}')$q$, mat, shop, truck), 'more than is there can''t be moved');
    perform stock_move(jsonb_build_object('kind', 'transfer', 'material_id', mat, 'location_id', shop, 'to_location_id', truck, 'qty', 5));
    select x into it from jsonb_array_elements(inventory_list()->'items') x where x->>'id' = mat::text;
    perform t.ok((it->>'on_hand')::numeric = 12 and (it->'by'->>shop::text)::numeric = 7 and (it->'by'->>truck::text)::numeric = 5 and (it->>'value')::numeric = 1200 and not (it->>'low')::boolean, 'a transfer moves stock between places and leaves the total and value alone');
    perform t.as_admin(); select coalesce(sum(amount), 0) into c0 from job_costs where job_id = job;
    perform t.as_user(u_s);
    perform t.refused(format($q$select stock_move('{"kind":"issue","material_id":"%s","location_id":"%s","job_id":"%s","qty":6}')$q$, mat, truck, job), 'a truck can''t issue more than it carries');
    perform stock_move(jsonb_build_object('kind', 'issue', 'material_id', mat, 'location_id', truck, 'job_id', job, 'qty', 3));
    perform t.as_admin(); perform t.ok((select sum(amount) = c0 + 300 from job_costs where job_id = job) and exists (select 1 from job_costs where job_id = job and vendor = 'From stock' and description = '3 roll 12/2 NM-B 250 ft' and amount = 300), 'issuing to a job costs the job at the material''s cost');
    perform t.as_user(u_s); perform stock_move(jsonb_build_object('kind', 'return', 'material_id', mat, 'location_id', shop, 'job_id', job, 'qty', 1));
    perform t.as_admin(); perform t.ok((select sum(amount) = c0 + 200 from job_costs where job_id = job), 'a return takes the cost back off the job');
    perform t.as_user(u_s);
    perform t.refused(format($q$select stock_move('{"kind":"adjust","material_id":"%s","location_id":"%s","qty":8}')$q$, mat, shop), 'a count that matches changes nothing');
    perform stock_move(jsonb_build_object('kind', 'adjust', 'material_id', mat, 'location_id', shop, 'qty', 2));
    select x into it from jsonb_array_elements(inventory_list()->'items') x where x->>'id' = mat::text;
    perform t.ok((it->>'on_hand')::numeric = 4 and (it->'by'->>shop::text)::numeric = 2 and (it->>'low')::boolean, 'a count sets what is really there, and at the reorder point the material is low');
    perform t.refused(format('update stock_moves set qty = 99 where material_id = %L', mat), 'a movement is never edited');
    perform t.ok((select count(*) = 6 from stock_moves where material_id = mat), 'every movement is kept');
    raise exception 'undo';
  exception when others then if sqlerrm <> 'undo' then raise; end if; end;
  perform t.as_admin();
end $$;
