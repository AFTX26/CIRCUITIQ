-- The plan walkthrough on a lead, and its marks moving to the job the lead becomes.
do $$
declare u_e uuid; u_s uuid; u_l uuid; u_b uuid; co uuid; lead uuid; plan uuid; it uuid; a uuid; b uuid; job uuid; j jsonb;
begin
  perform t.as_admin();
  select id into u_e from auth.users where email = 'est@a.test'; select id into u_s from auth.users where email = 'sched@a.test'; select id into u_l from auth.users where email = 'lead1@crew.test'; select id into u_b from auth.users where email = 'owner@b.test';
  select company_id into co from profiles where id = u_e;
  perform t.as_user(u_e);
  insert into leads (title, address, stage_id) values ('40 Finch Rd', '40 Finch Rd', (select id from lead_stages where company_id = co and not is_won and not is_lost order by position limit 1)) returning id into lead;
  insert into lead_files (lead_id, kind, name, path) values (lead, 'plan', 'Finch plan.pdf', co || '/leads/' || lead || '/plan.pdf') returning id into plan;
  select (x->>'id')::uuid into it from jsonb_array_elements(walk_items_list()) x where x->>'name' = 'Add recessed can';
  a := walk_save(lead, jsonb_build_object('file_id', plan, 'page', 2, 'x', 0.3, 'y', 0.4, 'kind', 'device', 'item_id', it));
  b := walk_save(lead, jsonb_build_object('kind', 'change', 'item_id', it, 'qty', 2, 'location', 'Porch'));
  perform walk_save(lead, jsonb_build_object('id', a, 'x', 0.35));
  j := walk_get(lead);
  perform t.ok((j->>'lead')::boolean and j->>'access' = 'office' and j->'job'->>'name' = '40 Finch Rd' and j->'job'->>'number' is null and jsonb_array_length(j->'plans') = 1 and j->'plans'->0->>'id' = plan::text
    and jsonb_array_length(j->'marks') = 2 and (select x->>'file_id' = plan::text and (x->>'x')::numeric = 0.35 from jsonb_array_elements(j->'marks') x where x->>'id' = a::text) and (select (x->>'unit_price')::numeric = 125 from jsonb_array_elements(j->'marks') x where x->>'id' = b::text) and jsonb_array_length(j->'closeout') = 0,
    'an estimator walks a lead''s plan: symbols on its sheets and priced items, like on a job');
  perform t.refused(format($q$select walk_save(%L, %L)$q$, lead, jsonb_build_object('file_id', gen_random_uuid(), 'x', 0.5, 'y', 0.5, 'item_id', it)), 'a mark can''t go on a plan the lead doesn''t have');
  perform t.refused(format($q$select change_order_from_walk(%L, 'x', array[%L]::uuid[])$q$, lead, b), 'a lead has no change orders yet');
  perform t.as_user(u_s); perform t.refused(format($q$select walk_get(%L)$q$, lead), 'a scheduler can''t open a lead''s walkthrough');
  perform t.as_user(u_l); perform t.refused(format($q$select walk_get(%L)$q$, lead), 'nor a crew lead');
  perform t.refused(format($q$select walk_delete(%L)$q$, a), 'who can''t remove its marks either');
  perform t.as_user(u_b); perform t.refused(format($q$select walk_save(%L, %L)$q$, lead, jsonb_build_object('kind', 'photo')), 'nor another company');
  perform t.as_user(u_e);
  job := lead_to_job(lead);
  j := walk_get(job);
  perform t.ok(not (j->>'lead')::boolean and jsonb_array_length(j->'marks') = 2 and jsonb_array_length(j->'plans') = 1 and (select x->>'file_id' = j->'plans'->0->>'id' and x->>'file_id' <> plan::text and (x->>'page')::int = 2 from jsonb_array_elements(j->'marks') x where x->>'id' = a::text), 'when the lead becomes a job its marks come along, on the job''s copy of the same plan');
  perform t.ok(change_order_from_walk(job, 'Porch cans', array[b]) is not null, 'and the priced item can go on a change order');
  perform walk_delete(a);
  perform t.as_admin();
  perform t.ok((select count(*) = 1 from walk_marks where lead_id = lead) and (select count(*) = 0 from walk_marks where job_id is null and lead_id = lead), 'marks stay tied to the project');
  raise notice 'ALL CHECKS PASSED';
end $$;
