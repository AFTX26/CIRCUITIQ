-- The time clock with a tap recorded offline and sent later.
do $$
declare u_e uuid; u_l uuid; co uuid; job uuid; v uuid; r time_entries;
begin
  perform t.as_admin();
  select id into u_e from auth.users where email = 'emp@a.test'; select id into u_l from auth.users where email = 'lead1@crew.test';
  select company_id into co from profiles where id = u_e; select id into job from jobs where company_id = co and status not in ('closed','canceled') order by number limit 1;
  begin
    delete from time_entries where employee_id = u_e;
    perform t.as_user(u_l); perform t.refused(format('select clock_in(%L, ''rough'')', job), 'a crew lead has no time clock');
    perform t.as_user(u_e);
    perform t.refused(format('select clock_in(%L, ''rough'', null, null, null, now() + interval ''10 minutes'')', job), 'a clock-in in the future is refused');
    perform t.refused(format('select clock_in(%L, ''rough'', null, null, null, now() - interval ''4 days'')', job), 'and one from more than three days ago');
    v := clock_in(job, 'rough', null, null, null, now() - interval '6 hours');
    perform t.as_admin(); select * into r from time_entries where id = v;
    perform t.ok(r.clock_in between now() - interval '6 hours 1 minute' and now() - interval '5 hours 59 minutes' and r.sent_late, 'a clock-in sent later keeps the time of the tap and is marked as sent late');
    perform t.as_user(u_e); perform clock_out('Rough-in upstairs', null, null, now() - interval '2 hours');
    perform t.as_admin(); select * into r from time_entries where id = v;
    perform t.ok(r.hours = 4 and r.note = 'Rough-in upstairs', 'the clock-out sent later gives the right hours');
    perform t.as_user(u_e); perform t.refused(format('select clock_in(%L, ''rough'', null, null, null, now() - interval ''3 hours'')', job), 'a late clock-in can''t overlap time already recorded');
    v := clock_in(job, 'trim', null, null, null, now() - interval '1 minute'); perform t.refused('select clock_out('''', null, null, now() - interval ''30 minutes'')', 'a clock-out before the clock-in is refused'); perform clock_out();
    perform t.as_admin(); perform t.ok((select not sent_late and clock_out >= clock_in from time_entries where id = v), 'a tap sent within a few minutes isn''t marked late');
    raise exception 'undo';
  exception when others then if sqlerrm <> 'undo' then raise; end if; end;
  perform t.as_admin();
end $$;
