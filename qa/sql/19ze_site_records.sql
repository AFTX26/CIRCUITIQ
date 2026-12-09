-- Safety and quality records.
do $$
declare u_o uuid; u_p uuid; u_s uuid; u_a uuid; u_e uuid; u_b uuid; u_emp uuid; co uuid; job uuid; crew uuid; r1 uuid; r2 uuid; r3 uuid; r4 uuid;
begin
  perform t.as_admin();
  select id into u_o from auth.users where email = 'owner@a.test'; select id into u_p from auth.users where email = 'pm@a.test'; select id into u_s from auth.users where email = 'sched@a.test'; select id into u_a from auth.users where email = 'acct@a.test';
  select id into u_e from auth.users where email = 'est@a.test'; select id into u_b from auth.users where email = 'owner@b.test'; select id into u_emp from auth.users where email = 'emp@a.test';
  select company_id into co from profiles where id = u_o; select id into job from jobs where company_id = co order by number limit 1; select id into crew from crews where company_id = co order by name limit 1;
  begin
    delete from notifications where company_id = co;
    perform t.as_user(u_emp);
    insert into site_records (kind, job_id, title, details, people) values ('toolbox_talk', job, 'Ladder safety', 'Three points of contact', 'Manny, Lee') returning id into r1;
    insert into site_records (kind, job_id, title, details, severity) values ('incident', job, 'Cut hand on a box edge', 'Left hand, cleaned and bandaged on site', 'first_aid') returning id into r2;
    insert into site_records (kind, title, severity) values ('near_miss', 'Dropped drill from the attic', 'medical') returning id into r3;
    perform t.refused(format($q$insert into site_records (kind, title, crew_id) values ('deficiency', 'x', %L)$q$, crew), 'a field employee can''t log a deficiency against a crew');
    perform t.refused($q$insert into site_records (kind, title) values ('gossip', 'x')$q$, 'a made-up kind is refused');
    perform t.refused(format($q$update site_records set status = 'closed', action = 'done' where id = %L$q$, r2) || '; select 1/(select count(*) from site_records where id = ''' || r2 || ''' and status = ''closed'')', 'and can''t close their own report');
    perform t.ok((select count(*) = 3 from site_records) and (select status = 'closed' and closed_at is not null and created_name <> '' from site_records where id = r1) and (select status = 'open' and severity = 'first_aid' from site_records where id = r2)
      and (select severity = '' from site_records where id = r3), 'a field employee reports from the job: a talk is a record from the start, an incident stays open, and only an incident carries a severity');
    perform t.as_admin();
    perform t.ok((select count(*) = 1 from notifications where user_id = u_o and title = 'Incident reported: Cut hand on a box edge' and link = '/safety' and body like '% at J-%')
      and (select count(*) = 1 from notifications where user_id = u_p and title like 'Near miss reported:%') and (select count(*) = 0 from notifications where title like '%Ladder safety%')
      and (select count(*) = 0 from notifications where user_id = u_s and title like 'Incident reported%'), 'the owner and project managers are told at once about an incident or near miss, not about a talk');
    perform t.as_user(u_e); perform t.ok((select count(*) = 0 from site_records), 'an estimator sees none of it');
    perform t.refused($q$insert into site_records (kind, title) values ('hazard', 'x')$q$, 'and can''t add to it');
    perform t.as_user(u_b); perform t.ok((select count(*) = 0 from site_records where id in (r1, r2, r3)), 'nor does another company');
    perform t.refused(format($q$insert into site_records (kind, title, job_id) values ('hazard', 'x', %L)$q$, job), 'and it can''t hang a record on this company''s job');
    perform t.as_user(u_a); perform t.ok((select count(*) = 3 from site_records where id in (r1, r2, r3)), 'accounting can read the log');
    perform t.as_user(u_s);
    insert into site_records (kind, job_id, crew_id, title, details) values ('deficiency', job, crew, 'Boxes set too deep in the kitchen', 'Six boxes, drywall side') returning id into r4;
    perform t.refused(format($q$update site_records set status = 'closed' where id = %L$q$, r2), 'closing needs a note of what was done');
    update site_records set status = 'closed', action = 'First aid on site; box edges deburred; reminder at Monday''s talk.' where id = r2;
    perform t.ok((select status = 'closed' and closed_name is not null and closed_at is not null from site_records where id = r2), 'the office closes it with what was done, and who closed it is kept');
    update site_records set status = 'open' where id = r2;
    perform t.ok((select closed_at is null and closed_name is null from site_records where id = r2), 'and can open it again');
    perform t.refused(format($q$delete from site_records where id = %L$q$, r4) || '; select 1/(select 1 - count(*) from site_records where id = ''' || r4 || ''')', 'only the owner can delete a record');
    perform t.as_user(u_o); delete from site_records where id = r4; perform t.ok((select count(*) = 0 from site_records where id = r4), 'the owner can');
    raise exception 'undo';
  exception when others then if sqlerrm <> 'undo' then raise; end if; end;
  raise notice 'ALL CHECKS PASSED';
end $$;
