-- One login in several companies.
do $$
declare u_o uuid; u_p uuid; u_e uuid; u_b uuid; a uuid; b uuid; c uuid; j jsonb; n int; inv uuid;
begin
  perform t.as_admin();
  select id into u_o from auth.users where email = 'owner@a.test'; select id into u_p from auth.users where email = 'pm@a.test'; select id into u_e from auth.users where email = 'emp@a.test'; select id into u_b from auth.users where email = 'owner@b.test';
  select company_id into a from profiles where id = u_o; select company_id into b from profiles where id = u_b;
  begin
    perform t.as_user(u_p); perform t.refused($q$select company_create('PM Co')$q$, 'only an owner starts another company');
    perform t.as_user(u_o); c := company_create('  Second Electric ');
    j := my_companies();
    perform t.ok(jsonb_array_length(j->'companies') = 2 and j->'companies'->0->>'id' = a::text and (j->'companies'->0->>'current')::boolean and j->'companies'->1->>'name' = 'Second Electric' and j->'companies'->1->>'role' = 'owner', 'an owner starts a second company and sees both, still working in the first');
    perform t.ok(my_company() = a, 'starting it doesn''t move them');
    perform t.as_admin(); perform t.ok((select count(*) = 6 from lead_stages where company_id = c) and (select count(*) = 9 from cost_codes where company_id = c), 'the new company gets its starter lists');
    perform t.as_user(u_p); perform t.refused(format('select company_switch(%L)', c), 'someone who isn''t in a company can''t switch to it');
    perform t.as_user(u_o); perform company_switch(c);
    perform t.ok(my_company() = c and my_role() = 'owner' and (select count(*) = 0 from jobs) and (select count(*) = 0 from customers), 'after switching they are in the new company and see none of the first one''s records');
    perform t.ok((select count(*) = 2 from jsonb_array_elements(my_companies()->'companies')) and (my_companies()->'companies'->0->>'id') = c::text, 'the list now marks the new one as current');
    perform t.as_admin(); perform t.ok(exists (select 1 from memberships where user_id = u_o and company_id = a and role = 'owner' and active), 'their place in the first company is kept');

    -- while away: still an owner there, still notified, and the last owner in the profile list can't be removed
    perform t.as_admin(); perform _notify_roles(a, '{owner}', 'Away test', 'body', '/x');
    perform t.as_admin(); perform t.ok(exists (select 1 from notifications where user_id = u_o and company_id = a and title = 'Away test'), 'a notification for owners reaches an owner who is away, filed under that company');
    perform t.as_user(u_o); perform t.ok((select count(*) = 0 from notifications where title = 'Away test') and exists (select 1 from jsonb_array_elements(my_companies()->'companies') x where x->>'id' = a::text and (x->>'unread')::int >= 1), 'they don''t see it from the other company, but the switcher counts it');
    perform company_switch(a);
    perform t.ok(my_company() = a and exists (select 1 from notifications where title = 'Away test') and (select count(*) > 0 from jobs), 'switching back brings back the first company, its records and the notification');

    -- an invitation to someone who already has a login
    perform t.as_user(u_b); insert into invites (email, role, full_name) values ('pm@a.test', 'accounting', 'Pat Manager') returning id into inv;
    insert into invites (email, role, full_name) values ('emp@a.test', 'estimator', 'Field Person');
    perform t.as_user(u_p); perform t.ok(my_companies()->'invite'->>'role' = 'accounting', 'someone with a login sees the invitation waiting');
    perform invite_accept();
    perform t.ok(my_company() = a and (select count(*) = 2 from jsonb_array_elements(my_companies()->'companies')) and my_companies()->>'invite' is null, 'accepting adds the second company without moving them');
    perform company_switch(b); perform t.ok(my_company() = b and my_role() = 'accounting', 'and they can switch into it with the invited role');
    perform t.as_user(u_b); j := company_away(); perform t.ok(jsonb_array_length(j) = 0, 'nobody is away from company B while they are in it');
    perform t.as_user(u_p); perform company_switch(a);
    perform t.as_user(u_b); j := company_away(); perform t.ok(jsonb_array_length(j) = 1 and j->0->>'role' = 'accounting', 'the owner sees who is away');
    perform company_away_set(u_p, false);
    perform t.as_user(u_p); perform t.refused(format('select company_switch(%L)', b), 'a login the owner turned off can''t switch in');
    perform t.as_user(u_e); perform t.refused('select invite_accept()', 'a field login can''t join a second company');

    -- the only owner can't be turned off while away
    perform t.as_user(u_o); perform company_switch(c);
    perform t.as_admin(); perform t.ok(exists (select 1 from profiles where id = u_o and company_id = c), 'the sole owner of the first company is away');
    update profiles set role = 'owner' where id = u_p;
    perform t.as_user(u_p); perform company_away_set(u_o, false);
    perform t.refused(format('update profiles set role = ''pm'' where id = %L', u_p), 'with the away owner turned off, the last active owner can''t step down');
    perform company_away_set(u_o, true); update profiles set role = 'pm' where id = u_p;
    perform t.as_admin(); perform t.ok((select role = 'pm' from profiles where id = u_p), 'an owner who is away still counts as the company''s owner');
    raise exception 'undo';
  exception when others then if sqlerrm <> 'undo' then raise; end if; end;
  perform t.as_admin();
end $$;
