-- Plan takeoff: scale, areas and runs on a lead's plan, who may measure, and that they follow the lead into the job.
do $$
declare u_e uuid; u_s uuid; u_l uuid; u_b uuid; co uuid; lead uuid; plan uuid; a uuid; job uuid; j jsonb; pts jsonb := '[[0.1,0.1],[0.5,0.1],[0.5,0.6],[0.1,0.6]]';
begin
  perform t.as_admin();
  select id into u_e from auth.users where email = 'est@a.test'; select id into u_s from auth.users where email = 'sched@a.test'; select id into u_l from auth.users where email = 'lead1@crew.test'; select id into u_b from auth.users where email = 'owner@b.test';
  select company_id into co from profiles where id = u_e;
  perform t.as_user(u_e);
  insert into leads (title, stage_id) values ('9 Lark Ln', (select id from lead_stages where company_id = co and not is_won and not is_lost order by position limit 1)) returning id into lead;
  insert into lead_files (lead_id, kind, name, path) values (lead, 'plan', 'Lark plan.pdf', co || '/leads/' || lead || '/plan.pdf') returning id into plan;
  perform takeoff_save(lead, jsonb_build_object('kind', 'scale', 'file_id', plan, 'page', 2, 'qty', 0.1, 'label', 'wrong'));
  perform takeoff_save(lead, jsonb_build_object('kind', 'scale', 'file_id', plan, 'page', 2, 'qty', 0.0555556, 'label', '1/4" = 1''-0"'));
  a := takeoff_save(lead, jsonb_build_object('kind', 'area', 'tag', 'living', 'file_id', plan, 'page', 2, 'qty', 2143.456, 'points', pts, 'label', 'First floor'));
  perform takeoff_save(lead, jsonb_build_object('kind', 'area', 'tag', 'garage', 'file_id', plan, 'page', 2, 'qty', 420, 'points', pts));
  perform takeoff_save(lead, jsonb_build_object('kind', 'length', 'file_id', plan, 'page', 2, 'qty', 86.5, 'points', '[[0.1,0.1],[0.4,0.4]]'::jsonb, 'label', 'Service run'));
  j := takeoff_get(lead);
  perform t.ok(jsonb_array_length(j) = 4 and (select count(*) = 1 and min((x->'points'->>'fpp')::numeric) = 0.0555556 and min(x->>'label') = '1/4" = 1''-0"' from jsonb_array_elements(j) x where x->>'kind' = 'scale')
    and (select (x->>'qty')::numeric = 2143.46 and x->>'tag' = 'living' and x->'points' = pts and x->>'file_id' = plan::text from jsonb_array_elements(j) x where x->>'id' = a::text),
    'a sheet keeps one scale, exactly; areas and runs are saved with their outline, type and measurement');
  perform t.refused(format($q$select takeoff_save(%L, %L)$q$, lead, jsonb_build_object('kind', 'area', 'file_id', plan, 'qty', 100, 'points', pts)), 'an area has to say what kind it is');
  perform t.refused(format($q$select takeoff_save(%L, %L)$q$, lead, jsonb_build_object('kind', 'length', 'file_id', plan, 'qty', 10)), 'a run has to be traced');
  perform t.refused(format($q$select takeoff_save(%L, %L)$q$, lead, jsonb_build_object('kind', 'area', 'tag', 'living', 'file_id', gen_random_uuid(), 'qty', 100, 'points', pts)), 'and be on one of the lead''s plans');
  perform t.ok(jsonb_array_length(walk_get(lead)->'marks') = 4, 'the measurements travel with the walkthrough marks');
  perform t.as_user(u_s); perform t.refused(format($q$select takeoff_get(%L)$q$, lead), 'a scheduler can''t open a lead''s takeoff');
  perform t.as_user(u_l); perform t.refused(format($q$select takeoff_save(%L, %L)$q$, lead, jsonb_build_object('kind', 'area', 'tag', 'living', 'file_id', plan, 'qty', 1, 'points', pts)), 'a crew lead can''t measure');
  perform t.as_user(u_b); perform t.refused(format($q$select takeoff_get(%L)$q$, lead), 'another company can''t see it');
  perform t.as_user(u_e);
  job := lead_to_job(lead);
  j := takeoff_get(job);
  perform t.ok(jsonb_array_length(j) = 4 and (select bool_and(x->>'file_id' = (select id::text from job_files where job_id = job)) from jsonb_array_elements(j) x), 'the takeoff follows the lead into the job, on the job''s copy of the plan');
  perform walk_delete(a);
  perform t.ok(jsonb_array_length(takeoff_get(job)) = 3, 'a measurement can be removed');
  perform t.as_user(u_l); perform t.refused(format($q$select takeoff_get(%L)$q$, job), 'a crew lead can''t open a job''s takeoff');
  perform t.as_admin();
  raise notice 'ALL CHECKS PASSED';
end $$;
