-- Crew pay by house size: the company table, the whole-house bracket rule, and a crew's own rate winning.
do $$
declare u_o uuid; u_p uuid; u_s uuid; u_l uuid; co uuid; w work_orders; r1 numeric; r2 numeric; r3 numeric; r4 numeric; b1 numeric;
begin
  perform t.as_admin();
  select id into u_o from auth.users where email = 'owner@a.test'; select id into u_p from auth.users where email = 'pm@a.test'; select id into u_s from auth.users where email = 'sched@a.test'; select id into u_l from auth.users where email = 'lead1@crew.test';
  select company_id into co from profiles where id = u_o;
  perform t.ok((select count(*) = 6 from crew_rate_tiers where company_id = co), 'a company starts with the standard brackets');
  perform t.ok(_tier_rate(co, 'rough', 1800, current_date) = 1.05 and _tier_rate(co, 'rough', 2500, current_date) = 1.05 and _tier_rate(co, 'rough', 2501, current_date) = 0.95 and _tier_rate(co, 'rough', 5000, current_date) = 0.95
    and _tier_rate(co, 'rough', 5001, current_date) = 0.80, 'rough-in: 1.05 to 2,500, 0.95 to 5,000, 0.80 above');
  perform t.ok(_tier_rate(co, 'trim', 2500, current_date) = 0.95 and _tier_rate(co, 'trim', 3200, current_date) = 0.85 and _tier_rate(co, 'trim', 7000, current_date) = 0.75, 'trim: 0.95, 0.85, 0.75');
  perform t.as_user(u_o);
  insert into crew_rate_tiers (phase, over_sqft, rate_per_sqft, effective_on) values ('rough', 0, 1.10, current_date + 30), ('rough', 2500, 1.00, current_date + 30);
  perform t.as_admin();
  perform t.ok(_tier_rate(co, 'rough', 6000, current_date) = 0.80 and _tier_rate(co, 'rough', 6000, current_date + 30) = 1.00 and _tier_rate(co, 'rough', 2000, current_date + 31) = 1.10, 'a new table takes over on its effective date and replaces the old one whole');
  perform t.as_user(u_p); perform t.ok((select count(*) = 8 from crew_rate_tiers), 'a PM can read the table');
  perform t.refused($q$update crew_rate_tiers set rate_per_sqft = 9$q$, 'but not change it');
  perform t.as_user(u_s); perform t.ok((select count(*) = 0 from crew_rate_tiers), 'a scheduler can''t see it');
  perform t.as_user(u_l); perform t.ok((select count(*) = 0 from crew_rate_tiers), 'nor a crew lead');
  perform t.refused($q$select _tier_rate(my_company(), 'rough', 100, current_date)$q$, 'the lookup can''t be called from the app');
  -- on a work order (tried inside a block that is rolled back, so later tests see the data untouched)
  perform t.as_admin();
  select * into w from work_orders where company_id = co and phase = 'rough' order by created_at limit 1;
  begin
    update work_orders set sqft = 3000 where id = w.id returning rate into r1;
    delete from crew_rates where crew_id = w.crew_id;
    update work_orders set sqft = 3001 where id = w.id returning rate into r2;
    update work_orders set sqft = 6000 where id = w.id returning rate into r3;
    perform t.ok(_crew_rate_for(w.crew_id, 'rough', null, null, current_date) = 1.05, 'a crew with no rate of its own still has a rate: the company table');
    insert into work_orders (company_id, number, job_id, crew_id, phase, job_number, job_name, sqft, rate, base_amount, total_amount, holdback_pct, holdback_amount)
    values (co, 9999, w.job_id, w.crew_id, 'trim', 1, 'x', 3000, 0.95, 2850, 2850, 10, 285) returning rate, base_amount into r4, b1;
    raise exception 'undo';
  exception when others then if sqlerrm <> 'undo' then raise; end if; end;
  perform t.ok(r1 = w.rate, 'a crew with its own rate keeps it whatever the house size');
  perform t.ok(r2 = 0.95 and r3 = 0.80, 'without one, the work order takes the bracket for the whole house, and a square-footage revision re-brackets it');
  perform t.ok(r4 = 0.85 and b1 = 2550, 'a new work order is priced at its bracket: 3,000 sq ft of trim at 0.85 is 2,550');
  raise notice 'ALL CHECKS PASSED';
end $$;
