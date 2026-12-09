-- Live locations of clocked-in employees.
do $$
declare u_o uuid; u_p uuid; u_e uuid; u_a uuid; u_b uuid; co uuid; job uuid; j jsonb;
begin
  perform t.as_admin();
  select id into u_o from auth.users where email = 'owner@a.test'; select id into u_p from auth.users where email = 'pm@a.test'; select id into u_e from auth.users where email = 'emp@a.test'; select id into u_a from auth.users where email = 'acct@a.test'; select id into u_b from auth.users where email = 'owner@b.test';
  select company_id into co from profiles where id = u_o; select id into job from jobs where company_id = co and status not in ('closed','canceled') order by number limit 1;
  begin
    delete from time_entries where employee_id = u_e;
    perform t.as_user(u_e); perform clock_in(job, 'rough', null, 33.20, -96.70, now() - interval '1 hour');
    perform t.ok(not location_ping(33.21, -96.71, 12), 'with sharing off, a position isn''t kept');
    perform t.as_user(u_a); perform t.refused('select locations_live()', 'accounting doesn''t see where people are');
    perform t.as_user(u_p); j := locations_live();
    perform t.ok(not (j->>'sharing')::boolean and jsonb_array_length(j->'people') = 1 and j->'people'->0->>'source' = 'clock_in' and (j->'people'->0->>'lat')::numeric = 33.20, 'with sharing off the office sees who is clocked in and where they clocked in');
    perform t.as_user(u_o); update companies set share_locations = true where id = co;
    perform t.as_user(u_p); perform t.ok(not location_ping(33.3, -96.8, 10), 'someone who isn''t clocked in isn''t tracked');
    perform t.as_user(u_e); perform t.ok(location_ping(33.21, -96.71, 12.4) and location_ping(33.22, -96.72, 8), 'while clocked in, a position is kept');
    perform t.ok(not location_ping(133, -96.72, 8), 'a position that isn''t on the earth is ignored');
    perform t.as_admin(); perform t.ok((select count(*) = 1 and max(lat) = 33.22 from user_locations where user_id = u_e), 'only the latest position is kept');
    perform t.as_user(u_e); perform t.refused('select * from user_locations', 'nobody reads positions directly');
    perform t.as_user(u_p); j := locations_live()->'people'->0;
    perform t.ok(j->>'source' = 'live' and (j->>'lat')::numeric = 33.22 and (j->>'accuracy_m')::int = 8 and j->>'job' like 'J-%', 'the office sees the latest position and the job');
    perform t.as_user(u_b); perform t.ok(jsonb_array_length(locations_live()->'people') = 0, 'another company sees nobody');
    perform t.as_user(u_e); perform clock_out();
    perform t.as_admin(); perform t.ok((select count(*) = 0 from user_locations where user_id = u_e), 'clocking out erases the position');
    delete from time_entries where employee_id = u_e;
    perform t.as_user(u_e); perform clock_in(job, 'rough', null, null, null, now() - interval '1 minute'); perform location_ping(33.5, -96.5, 5);
    perform t.as_user(u_o); update companies set share_locations = false where id = co;
    perform t.as_admin(); perform t.ok((select count(*) = 0 from user_locations where company_id = co), 'turning sharing off erases every kept position');
    raise exception 'undo';
  exception when others then if sqlerrm <> 'undo' then raise; end if; end;
  perform t.as_admin();
end $$;
