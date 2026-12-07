-- The home screen's data: what each role gets, and that the numbers agree with the records.
do $$
declare j jsonb; u_o uuid; u_e uuid; u_s uuid; u_m uuid; u_l uuid; u_b uuid;
begin
  perform t.as_admin();
  select id into u_o from auth.users where email = 'owner@a.test';
  select id into u_e from auth.users where email = 'est@a.test';
  select id into u_s from auth.users where email = 'sched@a.test';
  select id into u_m from auth.users where email = 'emp@a.test';
  select id into u_l from auth.users where email = 'lead1@crew.test';
  select id into u_b from auth.users where email = 'owner@b.test';
  perform t.as_user(u_o); j := dashboard_home();
  perform t.ok(j ?& array['today','active_jobs','feed','by_customer','today_items','billed','collected','snapshot','proposals_out','win','overdue_invoices','pay_ready'], 'the owner gets the whole home screen');
  perform t.ok(jsonb_array_length(j->'billed') = 6 and (j->'billed'->>5)::numeric = (select coalesce(sum(total), 0) from invoices where status in ('sent','paid') and issue_date >= date_trunc('month', (j->>'today')::date))
    and (j->'collected'->>5)::numeric = (select coalesce(sum(paid_amount), 0) from invoices where status = 'paid' and paid_on >= date_trunc('month', (j->>'today')::date)), 'billed and collected this month match the invoices');
  perform t.ok((j->'snapshot'->'all'->>'contract')::numeric = (select sum(contract_amount) from jobs where status <> 'canceled') and (j->>'active_jobs_total')::int = (select count(*) from jobs where status not in ('closed','canceled'))
    and jsonb_array_length(j->'active_jobs') = least(8, (j->>'active_jobs_total')::int), 'the money snapshot and the active jobs match the jobs');
  perform t.ok((select bool_and(x ? 'label' and x->>'label' <> '') from jsonb_array_elements(j->'feed') x) and jsonb_array_length(j->'feed') between 1 and 8, 'the activity feed names what each entry is about');
  perform t.ok((select count(*) from jsonb_array_elements(j->'feed') x where x->>'entity' = 'work_order') > 0, 'the owner''s feed includes work orders');

  perform t.as_user(u_e); j := dashboard_home();
  perform t.ok(not (j ? 'billed') and not (j ? 'snapshot') and not (j ? 'backlog') and not (j ? 'pay_ready') and j ? 'proposals_out' and j ? 'win', 'an estimator gets the sales picture and no company money');
  perform t.ok((select count(*) from jsonb_array_elements(j->'feed') x where x->>'entity' = 'work_order') = 0 and (select bool_and(x->'wo' = 'null'::jsonb or x->'wo' is null) from jsonb_array_elements(j->'active_jobs') x),
    'an estimator sees no work orders (they carry crew pay) in the feed or on the job cards');
  perform t.as_user(u_s); j := dashboard_home();
  perform t.ok(not (j ? 'billed') and not (j ? 'snapshot') and not (j ? 'proposals_out') and j ? 'awaiting_approval' and (select count(*) from jsonb_array_elements(j->'active_jobs') x where x->'wo' <> 'null'::jsonb) > 0,
    'a scheduler gets the work and no money or sales figures');
  perform t.as_user(u_m); perform t.refused($q$select dashboard_home()$q$, 'a field employee can''t load the office home screen');
  perform t.as_user(u_l); perform t.refused($q$select dashboard_home()$q$, 'a crew lead can''t load the office home screen');
  perform t.as_user(u_b); j := dashboard_home();
  perform t.ok(jsonb_array_length(j->'active_jobs') = 0 and jsonb_array_length(j->'feed') = 0 and jsonb_array_length(j->'by_customer') = 0 and (j->'snapshot'->'all'->>'n')::int = 0, 'another company''s home screen is empty');
  perform t.as_anon(); perform t.refused($q$select dashboard_home()$q$, 'a visitor can''t call it');
  perform t.as_admin();
  raise notice 'ALL CHECKS PASSED';
end $$;
