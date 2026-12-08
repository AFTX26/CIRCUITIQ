-- The list behind the home page's map and calendar: each person's own work; the company's for the office.
do $$
declare u_o uuid; u_p uuid; u_e uuid; u_l1 uuid; u_l2 uuid; u_f uuid; u_b uuid; u_s uuid; j jsonb; w work_orders; i1 uuid; ld uuid; n int;
begin
  perform t.as_admin();
  select id into u_o from auth.users where email = 'owner@a.test'; select id into u_p from auth.users where email = 'pm@a.test'; select id into u_e from auth.users where email = 'est@a.test'; select id into u_s from auth.users where email = 'sched@a.test';
  select id into u_l1 from auth.users where email = 'lead1@crew.test'; select id into u_l2 from auth.users where email = 'lead2@crew.test'; select id into u_b from auth.users where email = 'owner@b.test';
  select id into u_f from profiles where role = 'employee' and company_id = (select company_id from profiles where id = u_o) limit 1;
  begin
    select * into w from work_orders where status not in ('draft','declined','expired','void') order by created_at limit 1;
    update work_orders set status = 'scheduled', scheduled_start = '2031-06-10', scheduled_end = '2031-06-12' where id = w.id;
    perform t.as_user(u_p); i1 := work_inspection_schedule(w.job_id, w.id, 'post', u_l2, '2031-06-13 15:00+00');
    perform t.as_admin();
    insert into schedule_items (company_id, employee_id, job_id, work_date, task) values (w.company_id, u_f, w.job_id, '2031-06-11', 'Pull wire');
    insert into leads (company_id, title, address, city, estimator_id, next_follow_up) values (w.company_id, 'Map test lead', '1 Test St', 'Celina', u_e, '2031-06-12') returning id into ld;
    insert into lead_visits (company_id, lead_id, kind, at, assigned_to) values (w.company_id, ld, 'site_visit', '2031-06-11 16:00+00', u_e);
    perform t.as_user(u_o); j := my_work('2031-06-01', '2031-06-30');
    perform t.ok((select count(*) = 1 from jsonb_array_elements(j) x where x->>'kind' = 'work_order' and x->>'id' = w.id::text and x->>'d1' = '2031-06-10' and x->>'d2' = '2031-06-12' and (x->>'active')::boolean and x->>'address' = w.address and x->>'who' <> '')
      and (select count(*) = 1 from jsonb_array_elements(j) x where x->>'kind' = 'work_inspection' and x->>'id' = i1::text and x->>'d1' = '2031-06-13' and not (x->>'mine')::boolean)
      and (select count(*) = 1 from jsonb_array_elements(j) x where x->>'kind' = 'schedule' and x->>'title' = 'Pull wire' and x->>'d1' = '2031-06-11')
      and (select count(*) = 1 from jsonb_array_elements(j) x where x->>'kind' = 'visit' and x->>'lead_id' = ld::text) and (select count(*) = 1 from jsonb_array_elements(j) x where x->>'kind' = 'follow_up' and x->>'lead_id' = ld::text and x->>'d1' = '2031-06-12'),
      'the owner sees the company''s work orders, inspections, scheduled days, site visits and follow-ups, each with its place and day');
    perform t.ok(not exists (select 1 from jsonb_array_elements(j) x where x ? 'total_amount' or x ? 'rate'), 'no money is in it');
    perform t.as_user(case when w.crew_id = (select crew_id from profiles where id = u_l2) then u_l2 else u_l1 end); j := my_work('2031-06-01', '2031-06-30');
    perform t.ok((select count(*) = 1 from jsonb_array_elements(j) x where x->>'id' = w.id::text and (x->>'mine')::boolean and x->>'who' = '') and not exists (select 1 from jsonb_array_elements(j) x where x->>'kind' in ('schedule','visit','follow_up','inspection'))
      and not exists (select 1 from jsonb_array_elements(j) x join work_orders o on o.id = (x->>'id')::uuid where x->>'kind' = 'work_order' and o.crew_id <> my_crew()), 'a crew lead sees their own crew''s work orders and nothing of anyone else''s');
    perform t.as_user(u_l2);
    perform t.ok((select count(*) = 1 from jsonb_array_elements(my_work('2031-06-01', '2031-06-30')) x where x->>'kind' = 'work_inspection' and x->>'id' = i1::text and (x->>'mine')::boolean), 'the person assigned to walk an inspection sees it');
    perform t.as_user(u_f); j := my_work('2031-06-01', '2031-06-30');
    perform t.ok((select count(*) = 1 from jsonb_array_elements(j) x where x->>'kind' = 'schedule' and (x->>'mine')::boolean) and not exists (select 1 from jsonb_array_elements(j) x where x->>'kind' <> 'schedule' and not (x->>'mine')::boolean)
      and not exists (select 1 from jsonb_array_elements(j) x where x->>'kind' in ('work_order','follow_up')), 'a field employee sees the days they are scheduled, and no one else''s work');
    perform t.as_user(u_e); j := my_work('2031-06-01', '2031-06-30');
    perform t.ok((select count(*) = 2 from jsonb_array_elements(j) x where x->>'lead_id' = ld::text and (x->>'mine')::boolean) and not exists (select 1 from jsonb_array_elements(j) x where x->>'kind' in ('work_order','schedule')), 'an estimator sees site visits and follow-ups, marked theirs, and no work orders');
    perform t.as_user(u_s); perform t.ok(not exists (select 1 from jsonb_array_elements(my_work('2031-06-01', '2031-06-30')) x where x->>'kind' in ('visit','follow_up')) and exists (select 1 from jsonb_array_elements(my_work('2031-06-01', '2031-06-30')) x where x->>'kind' = 'work_order'), 'a scheduler sees the work schedule and no leads');
    perform t.as_admin(); update schedule_items set done = true where task = 'Pull wire';
    perform t.as_user(u_o);
    perform t.ok(not exists (select 1 from jsonb_array_elements(my_work('2032-01-01', '2032-01-31')) x where x->>'kind' = 'schedule') and exists (select 1 from jsonb_array_elements(my_work('2032-01-01', '2032-01-31')) x where x->>'id' = w.id::text),
      'outside the dates, finished days drop out and work still open stays');
    perform t.refused($q$select my_work('2031-01-01', '2033-01-01')$q$, 'the dates can''t span more than about a year');
    perform t.as_user(u_b); perform t.ok(jsonb_array_length(my_work('2031-06-01', '2031-06-30')) = 0, 'another company sees none of it');
    perform t.as_admin();
    raise exception 'undo';
  exception when others then if sqlerrm <> 'undo' then raise; end if; end;
  raise notice 'ALL CHECKS PASSED';
end $$;
