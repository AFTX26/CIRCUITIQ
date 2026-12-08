-- Materials, assemblies built from them, and what an estimate takes.
do $$
declare u_o uuid; u_e uuid; u_s uuid; u_b uuid; u_emp uuid; co uuid; m1 uuid; m2 uuid; a1 uuid; a2 uuid; est uuid; pi uuid; j jsonb; n int;
begin
  perform t.as_admin();
  select id into u_o from auth.users where email = 'owner@a.test'; select id into u_e from auth.users where email = 'est@a.test'; select id into u_s from auth.users where email = 'sched@a.test';
  select id into u_b from auth.users where email = 'owner@b.test'; select id into u_emp from auth.users where email = 'emp@a.test'; select company_id into co from profiles where id = u_o;
  begin
    perform t.as_user(u_s); perform t.refused($q$insert into materials (name, cost) values ('x', 1)$q$, 'the scheduler can''t change the materials list');
    perform t.as_user(u_emp); perform t.ok((select count(*) = 0 from materials), 'field employees don''t see what materials cost');
    perform t.as_user(u_e);
    insert into materials (name, unit, cost) values ('Single-gang box', 'ea', 0.70) returning id into m1; insert into materials (name, unit, cost, sku) values ('Duplex receptacle', 'ea', 1.80, 'DR-15') returning id into m2;
    perform t.refused($q$insert into materials (name, cost) values ('bad', -1)$q$, 'a cost can''t be negative');
    insert into assemblies (name, phase, material_cost, labor_hours) values ('Receptacle, complete', 'rough', 9.99, 0.5) returning id into a1;
    insert into assemblies (name, phase, material_cost, labor_hours) values ('Typed-cost assembly', 'trim', 12, 0.25) returning id into a2;
    insert into assembly_parts (assembly_id, material_id, qty) values (a1, m1, 1), (a1, m2, 1);
    perform t.ok((select material_cost = 2.50 from assemblies where id = a1) and (select material_cost = 12 from assemblies where id = a2), 'an assembly with parts costs what its parts cost; one without keeps the figure typed on it');
    perform t.refused(format($q$insert into assembly_parts (assembly_id, material_id, qty) values (%L, %L, 2)$q$, a1, m1), 'a material is on an assembly once');
    perform t.refused(format($q$insert into assembly_parts (assembly_id, material_id, qty) values (%L, %L, 0)$q$, a2, m1), 'a part needs a quantity');
    update materials set cost = 1.20 where id = m1;
    perform t.ok((select material_cost = 3.00 from assemblies where id = a1) and (select cost_updated_at >= created_at from materials where id = m1), 'when a material''s cost changes, every assembly using it re-costs');
    update assembly_parts set qty = 2 where assembly_id = a1 and material_id = m2;
    perform t.ok((select material_cost = 4.80 from assemblies where id = a1), 'changing a part''s quantity re-costs the assembly');
    delete from assembly_parts where assembly_id = a1 and material_id = m1;
    perform t.ok((select material_cost = 3.60 from assemblies where id = a1), 'and so does taking a part off');
    insert into assembly_parts (assembly_id, material_id, qty) values (a1, m1, 1);
    perform t.as_user(u_b); perform t.ok((select count(*) = 0 from materials where id in (m1, m2)) and (select count(*) = 0 from assembly_parts where assembly_id = a1), 'another company sees none of it');
    perform t.refused(format($q$insert into assembly_parts (assembly_id, material_id, qty) values (%L, %L, 1)$q$, a2, m2), 'and can''t put parts on it');
    -- the price book tied to an assembly
    perform t.as_user(u_e); insert into price_items (name, price, cost, assembly_id) values ('Add a receptacle', 95, 0, a1) returning id into pi;
    perform t.refused('select price_book_recost(-1)', 'the labor cost has to make sense');
    n := price_book_recost(40);
    perform t.ok(n = 1 and (select cost = 4.80 + 20 from price_items where id = pi), 'the price book item''s cost comes from its assembly: material plus hours at the labor cost');
    perform t.as_user(u_s); perform t.refused('select price_book_recost(40)', 'the scheduler can''t re-cost the price book');
    -- what an estimate takes
    perform t.as_user(u_e);
    insert into estimates (name) values ('Materials test estimate') returning id into est;
    insert into estimate_lines (estimate_id, assembly_id, description, phase, qty, material_cost, labor_hours) values (est, a1, 'Receptacles', 'rough', 40, 4.80, 0.5), (est, a1, 'More receptacles', 'rough', 10, 4.80, 0.5),
      (est, a2, 'Typed', 'trim', 5, 12, 0.25), (est, null, 'Blank line', 'trim', 1, 50, 1);
    insert into estimate_lines (estimate_id, assembly_id, description, phase, qty, material_cost, kind, included) values (est, a1, 'Alternate, not taken', 'rough', 100, 4.80, 'alternate', false);
    j := estimate_materials(est);
    perform t.ok(jsonb_array_length(j->'lines') = 2 and (select (v->>'qty')::numeric = 50 from jsonb_array_elements(j->'lines') v where v->>'material_id' = m1::text)
      and (select (v->>'qty')::numeric = 100 and v->>'sku' = 'DR-15' and v->>'phase' = 'rough' from jsonb_array_elements(j->'lines') v where v->>'material_id' = m2::text) and (j->>'without_parts')::int = 2,
      'an estimate''s materials: parts times quantities, added up, leaving out alternates not taken, and counting the lines with no parts');
    perform t.as_user(u_b); perform t.refused(format($q$select estimate_materials(%L)$q$, est), 'another company can''t read it');
    perform t.as_admin(); perform t.ok(not has_function_privilege('anon', 'public.estimate_materials(uuid)', 'execute') and not has_function_privilege('authenticated', 'public._assembly_recost(uuid)', 'execute'), 'nothing here is open to the public');
    raise exception 'undo';
  exception when others then if sqlerrm <> 'undo' then raise; end if; end;
  raise notice 'ALL CHECKS PASSED';
end $$;
