-- Work that follows other work: links, the warning data, and moving what follows.
do $$
declare u_s uuid; u_a uuid; u_l uuid; u_b uuid; co uuid; a uuid; b uuid; c uuid; d uuid; j jsonb; n0 int;
begin
  perform t.as_admin();
  select id into u_s from auth.users where email = 'sched@a.test'; select id into u_a from auth.users where email = 'acct@a.test'; select id into u_l from auth.users where email = 'lead1@crew.test'; select id into u_b from auth.users where email = 'owner@b.test';
  select company_id into co from profiles where id = u_s;
  begin
    -- four work orders in a row, cloned from one that exists so every required column is real
    select id into a from work_orders where company_id = co order by created_at limit 1;
    create temp table x on commit drop as select * from work_orders where id = a;
    update work_orders set status = 'scheduled', scheduled_start = '2031-09-01', scheduled_end = '2031-09-03' where id = a;
    update x set id = gen_random_uuid(), number = 9101, status = 'scheduled', scheduled_start = '2031-09-04', scheduled_end = '2031-09-05'; insert into work_orders select * from x returning id into b;
    update x set id = gen_random_uuid(), number = 9102, status = 'accepted', scheduled_start = null, scheduled_end = null, proposed_start = null, target_start = '2031-09-08', target_end = '2031-09-09'; insert into work_orders select * from x returning id into c;
    update x set id = gen_random_uuid(), number = 9103, status = 'sent', target_start = '2031-09-05', target_end = '2031-09-05'; insert into work_orders select * from x returning id into d;
    perform t.as_user(u_a); perform t.refused(format('select wo_link_set(%L, %L)', b, a), 'accounting can''t link work orders');
    perform t.ok((select count(*) = 0 from wo_links), 'and sees none yet');
    perform t.as_user(u_s);
    perform wo_link_set(b, a); perform wo_link_set(c, b, 2); perform wo_link_set(d, a);
    perform t.ok((select count(*) = 3 from wo_links) and (select lag_days = 2 from wo_links where after_id = c), 'a scheduler links them: B after A, C two days after B, D after A');
    perform wo_link_set(c, b, 1); perform t.ok((select count(*) = 3 from wo_links) and (select lag_days = 1 from wo_links where after_id = c), 'linking the same two again only changes the gap');
    perform t.refused(format('select wo_link_set(%L, %L)', a, c), 'a loop is refused: A can''t follow C when C already follows A');
    perform t.refused(format('select wo_link_set(%L, %L)', a, a), 'nor can one follow itself');
    perform t.refused(format('insert into wo_links (company_id, before_id, after_id) values (%L, %L, %L)', co, c, d), 'links are made through the function only');
    j := wo_followers_shift(a);
    perform t.ok(jsonb_array_length(j->'moves') = 0 and jsonb_array_length(j->'stuck') = 0, 'as scheduled, nothing that follows starts too early');
    -- the same warnings wherever a date is set, and what the work order's page shows
    perform t.ok(jsonb_array_length(wo_schedule_check(b, '2031-09-04', '2031-09-04')) = 0, 'a free stretch after the work it follows has no warnings');
    j := wo_schedule_check(b, '2031-09-03', '2031-09-04');
    perform t.ok(jsonb_array_length(j) = 2 and j->>0 like '% is already on WO-%Sep 1 to Sep 3.' and j->>1 like 'It follows WO-%, which finishes Sep 3.', 'starting on the last day of the work it follows: its crew is still there, and that work isn''t finished');
    j := wo_schedule_check(c, '2031-09-06', '2031-09-06');
    perform t.ok(exists (select 1 from jsonb_array_elements_text(j) x where x like 'It follows WO-9101 %finishes Sep 5, and is meant to start at least 1 day after that.'), 'a gap after the earlier work is part of the warning');
    j := wo_schedule_check(a, '2031-09-02', '2031-09-04');
    perform t.ok(exists (select 1 from jsonb_array_elements_text(j) x where x like 'WO-9101 % follows it and starts Sep 4.'), 'moving the earlier work later warns about what follows it');
    j := wo_links_get(b);
    perform t.ok((j->>'can_edit')::boolean and jsonb_array_length(j->'follows') = 1 and j->'follows'->0->>'end' = '2031-09-03' and not (j->'follows'->0->>'late')::boolean and jsonb_array_length(j->'then') = 1 and j->'then'->0->>'number' = '9102' and (j->'then'->0->>'lag')::int = 1
      and jsonb_array_length(j->'options') > 0 and not exists (select 1 from jsonb_array_elements(j->'options') x where x->>'id' in (a::text, b::text)) and (j->'options'->0->>'same_job')::boolean,
      'a work order''s page gets what it follows, what follows it, and what else it could follow, this job''s first');
    perform t.as_user(u_a); perform t.ok(not (wo_links_get(b)->>'can_edit')::boolean, 'accounting can read the links');
    perform t.as_user(u_l); perform t.refused(format('select wo_schedule_check(%L, %L)', b, '2031-09-03'), 'a crew lead can''t ask');
    perform t.as_user(u_s);
    perform wo_schedule(a, '2031-09-03', '2031-09-05');   -- A slips two days: now ends Fri Sep 5
    j := wo_followers_shift(a);
    perform t.ok(jsonb_array_length(j->'moves') = 2 and not (j->>'applied')::boolean
      and (select x->>'from' = '2031-09-04' and x->>'to' = '2031-09-06' and x->>'to_end' = '2031-09-07' from jsonb_array_elements(j->'moves') x where x->>'number' = '9101')
      and (select x->>'from' = '2031-09-08' and x->>'to' = '2031-09-09' and x->>'to_end' = '2031-09-10' from jsonb_array_elements(j->'moves') x where x->>'number' = '9102')
      and jsonb_array_length(j->'stuck') = 1 and j->'stuck'->0->>'number' = '9103' and j->'stuck'->0->>'needs' = '2031-09-06',
      'when A slips, B moves to the day after it and keeps its two days, C moves to keep its one-day gap after B, and D (not accepted yet) is listed as unable to move');
    perform t.as_admin(); perform t.ok((select scheduled_start = '2031-09-04' from work_orders where id = b), 'asking what would move changes nothing'); select count(*) into n0 from notifications;
    perform t.as_user(u_l); perform t.refused(format('select wo_followers_shift(%L, true)', a), 'a crew lead can''t move what follows');
    perform t.as_user(u_s); j := wo_followers_shift(a, true);
    perform t.as_admin();
    perform t.ok((j->>'applied')::boolean and (select scheduled_start = '2031-09-06' and scheduled_end = '2031-09-07' and status = 'scheduled' from work_orders where id = b)
      and (select scheduled_start = '2031-09-09' and scheduled_end = '2031-09-10' and status = 'scheduled' from work_orders where id = c) and (select status = 'sent' and scheduled_start is null from work_orders where id = d)
      and (select count(*) > n0 from notifications), 'moving them puts each on its new dates and tells the crews; the one not accepted is left alone');
    perform t.as_user(u_s); perform t.ok(jsonb_array_length(wo_followers_shift(a)->'moves') = 0, 'after that nothing is too early any more');
    perform wo_link_remove(b, a); perform t.ok((select count(*) = 2 from wo_links), 'a link can be taken off');
    perform t.refused(format('select wo_link_remove(%L, %L)', b, a), 'once');
    perform t.as_user(u_b); perform t.ok((select count(*) = 0 from wo_links), 'another company sees no links'); perform t.refused(format('select wo_link_set(%L, %L)', b, a), 'and can''t make them');
    perform t.as_admin();
    raise exception 'undo';
  exception when others then if sqlerrm <> 'undo' then raise; end if; end;
  raise notice 'ALL CHECKS PASSED';
end $$;
