-- Recurring assignments for employees: a run of days in one step, removable by the day or from a day on.
do $$
declare u_s uuid; u_f uuid; u_a uuid; u_b uuid; co uuid; job uuid; job2 uuid; j jsonb; i1 uuid; n int;
begin
  perform t.as_admin();
  select id into u_s from auth.users where email = 'sched@a.test'; select id into u_a from auth.users where email = 'acct@a.test'; select id into u_b from auth.users where email = 'owner@b.test';
  select company_id into co from profiles where id = u_s; select id into u_f from profiles where role = 'employee' and company_id = co and active limit 1;
  select id into job from jobs where company_id = co order by created_at limit 1; select id into job2 from jobs where company_id = co order by created_at desc limit 1;
  begin
    perform t.as_user(u_a); perform t.refused(format('select schedule_repeat(%L)', jsonb_build_object('employee_id', u_f, 'job_id', job, 'from', '2031-07-07')), 'accounting can''t schedule');
    perform t.as_user(u_s);
    j := schedule_repeat(jsonb_build_object('employee_id', u_f, 'job_id', job, 'from', '2031-07-07', 'to', '2031-07-20', 'task', 'Pull wire'));   -- Mon Jul 7 to Sun Jul 20: ten weekdays
    perform t.as_admin();
    perform t.ok((j->>'added')::int = 10 and (j->>'skipped')::int = 0 and (j->>'busy')::int = 0 and (select count(*) = 10 and count(distinct series_id) = 1 and min(work_date) = '2031-07-07' and max(work_date) = '2031-07-18' and bool_and(extract(dow from work_date) between 1 and 5) and bool_and(hours_planned = 8)
        from schedule_items where employee_id = u_f and task = 'Pull wire') and exists (select 1 from notifications where user_id = u_f and title = 'You''re scheduled' and body like '%10 days%'),
      'two weeks of weekdays is ten scheduled days in one series, and the employee is told once');
    perform t.as_user(u_s);
    j := schedule_repeat(jsonb_build_object('employee_id', u_f, 'job_id', job, 'from', '2031-07-14', 'to', '2031-07-25', 'task', 'Pull wire'));
    perform t.ok((j->>'added')::int = 5 and (j->>'skipped')::int = 5, 'running it again over days already scheduled adds only the new ones');
    j := schedule_repeat(jsonb_build_object('employee_id', u_f, 'job_id', job2, 'from', '2031-07-07', 'to', '2031-07-31', 'weekdays', '[1,3]'::jsonb, 'task', 'Trim devices', 'hours_planned', 4));
    perform t.as_admin();
    perform t.ok((j->>'added')::int = 8 and (j->>'busy')::int = 6 and (select bool_and(extract(dow from work_date) in (1, 3)) and bool_and(hours_planned = 4) from schedule_items where task = 'Trim devices'),
      'chosen weekdays only; days the person is already somewhere else are added and counted as a warning');
    perform t.as_user(u_s);
    j := schedule_repeat(jsonb_build_object('employee_id', u_f, 'job_id', job, 'from', '2031-08-04', 'task', 'One day'));
    perform t.as_admin(); perform t.ok((j->>'added')::int = 1 and (select series_id is null from schedule_items where task = 'One day'), 'a single day is just a day, with no series');
    perform t.as_user(u_s);
    perform t.refused(format('select schedule_repeat(%L)', jsonb_build_object('employee_id', u_f, 'job_id', job, 'from', '2031-07-07', 'to', '2032-07-07')), 'not more than six months at a time');
    perform t.refused(format('select schedule_repeat(%L)', jsonb_build_object('employee_id', u_f, 'job_id', job, 'from', '2031-07-12', 'to', '2031-07-13')), 'a weekend with only weekdays chosen has nothing to schedule');
    perform t.refused(format('select schedule_repeat(%L)', jsonb_build_object('employee_id', u_b, 'job_id', job, 'from', '2031-07-07')), 'the employee has to be the company''s own');
    perform t.as_admin(); select id into i1 from schedule_items where task = 'Pull wire' and work_date = '2031-07-10'; update schedule_items set done = true where task = 'Pull wire' and work_date = '2031-07-15';
    perform t.as_user(u_s); n := schedule_remove(i1);
    perform t.as_admin(); perform t.ok(n = 1 and (select count(*) = 14 from schedule_items where task = 'Pull wire'), 'one day can be removed by itself');
    select id into i1 from schedule_items where task = 'Pull wire' and work_date = '2031-07-14';
    perform t.as_user(u_s); n := schedule_remove(i1, true);
    perform t.as_admin();
    perform t.ok(n = 4 and (select count(*) = 4 from schedule_items where task = 'Pull wire' and work_date < '2031-07-14') and (select count(*) = 1 and bool_and(done) from schedule_items where task = 'Pull wire' and work_date between '2031-07-14' and '2031-07-18')
      and (select count(*) = 5 from schedule_items where task = 'Pull wire' and work_date > '2031-07-18'),
      'removing the rest of a series takes that day and the later days made with it; a day already done stays, and a later run made separately stays');
    perform t.as_user(u_f); perform t.refused(format('select schedule_remove(%L)', (select id from schedule_items where task = 'One day')), 'an employee can''t remove their own scheduled day');
    perform t.as_admin();
    raise exception 'undo';
  exception when others then if sqlerrm <> 'undo' then raise; end if; end;
  raise notice 'ALL CHECKS PASSED';
end $$;
