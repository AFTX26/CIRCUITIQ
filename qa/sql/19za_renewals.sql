-- Renewals: the company's own licenses and insurance, permit expiry, one list of everything with a date, and the daily reminder.
do $$
declare u_o uuid; u_p uuid; u_a uuid; u_s uuid; u_e uuid; u_b uuid; co uuid; job uuid; r1 uuid; r2 uuid; pm1 uuid; j jsonb; x jsonb; n int; n0 int;
begin
  perform t.as_admin();
  select id into u_o from auth.users where email = 'owner@a.test'; select id into u_p from auth.users where email = 'pm@a.test'; select id into u_a from auth.users where email = 'acct@a.test';
  select id into u_s from auth.users where email = 'sched@a.test'; select id into u_e from auth.users where email = 'est@a.test'; select id into u_b from auth.users where email = 'owner@b.test';
  select company_id into co from profiles where id = u_o; select id into job from jobs where company_id = co and status not in ('closed','canceled') order by number limit 1;
  begin
    perform t.as_user(u_e); perform t.refused('select renewals_list()', 'an estimator has no renewals list');
    perform t.ok((select count(*) = 0 from company_renewals), 'and can''t read the company''s licenses');
    perform t.as_user(u_s); perform t.refused($q$insert into company_renewals (name, expires_on) values ('x', current_date)$q$, 'the scheduler can read but not add');
    perform t.as_user(u_a);
    perform t.refused($q$insert into company_renewals (name, kind, expires_on) values ('x', 'pet', current_date)$q$, 'a made-up kind is refused');
    perform t.refused($q$insert into company_renewals (name) values ('no date')$q$, 'an item needs its date');
    insert into company_renewals (kind, name, holder, number, authority, expires_on) values ('license', 'Contractor license', 'Acme Electric', 'TECL 1', 'TDLR', current_date + 7) returning id into r1;
    insert into company_renewals (kind, name, expires_on) values ('insurance', 'General liability', current_date - 14) returning id into r2;
    perform t.as_user(u_p); insert into permits (job_id, kind, number, authority, status, expires_on) values (job, 'Electrical', 'P-77', 'City of Celina', 'issued', current_date + 1) returning id into pm1;
    insert into permits (job_id, kind, status, expires_on) values (job, 'Closed one', 'closed', current_date + 1); insert into permits (job_id, kind, status) values (job, 'No date', 'issued');
    perform t.as_user(u_s); j := renewals_list();
    select v into x from jsonb_array_elements(j) v where v->>'id' = r1::text;
    perform t.ok(x->>'source' = 'company' and (x->>'days')::int = 7 and x->>'who' = 'Acme Electric' and x->>'detail' = 'TECL 1 · TDLR' and x->>'link' = '/renewals', 'the company''s license is on the list with the days left');
    perform t.ok((select (v->>'days')::int = -14 from jsonb_array_elements(j) v where v->>'id' = r2::text) and (j->0->>'id') = r2::text, 'an expired item shows as overdue and comes first');
    perform t.ok((select v->>'what' = 'Electrical permit' and v->>'who' like 'J-%' and v->>'detail' = 'P-77 · City of Celina' and v->>'link' = '/jobs/' || job || '?tab=permits' from jsonb_array_elements(j) v where v->>'id' = pm1::text)
      and (select count(*) = 1 from jsonb_array_elements(j) v where v->>'source' = 'permit'), 'an open permit with a date is on the list; a closed one and one with no date are not');
    perform t.ok((select count(*) from jsonb_array_elements(j) v where v->>'source' = 'crew')
      = (select count(*) from (select distinct d.crew_id, d.kind from crew_documents d join crews c on c.id = d.crew_id where c.company_id = co and c.status <> 'inactive' and d.status = 'approved' and d.kind in ('coi','license') and d.expires_on is not null) q),
      'each crew''s insurance certificate and license is on it once, by its latest approved date');
    perform t.as_user(u_b); perform t.ok((select count(*) = 0 from jsonb_array_elements(renewals_list()) v where v->>'id' in (r1::text, r2::text, pm1::text)) and (select count(*) = 0 from company_renewals where id = r1), 'another company sees none of it');
    -- the daily reminder
    perform t.as_admin(); delete from notifications where company_id = co; n := compliance_remind();
    perform t.ok((select count(*) = 1 from notifications where user_id = u_o and title like 'Contractor license expires %' and link = '/renewals')
      and (select count(*) = 1 from notifications where user_id = u_a and title like 'General liability expired %')
      and (select count(*) = 0 from notifications where user_id = u_p and title like 'Contractor license%')
      and (select count(*) = 1 from notifications where user_id = u_s and title like 'Electrical permit expires %' and link like '/jobs/%tab=permits')
      and (select count(*) = 0 from notifications where user_id = u_a and title like 'Electrical permit%'),
      'the reminder tells the owner and accounting about the company''s items, and the owner, project managers and scheduler about permits');
    update company_renewals set expires_on = current_date + 200 where id = r1; update company_renewals set expires_on = current_date - 3 where id = r2; update permits set expires_on = current_date + 9 where id = pm1;
    delete from notifications where company_id = co; perform compliance_remind();
    perform t.ok((select count(*) = 0 from notifications where company_id = co and (title like 'Contractor license%' or title like 'General liability%' or title like 'Electrical permit%')), 'and stays quiet on the days in between');
    perform t.as_user(u_a); delete from company_renewals where id = r2;
    perform t.as_admin(); perform t.ok(not has_function_privilege('anon', 'public.renewals_list()', 'execute') and not has_function_privilege('authenticated', 'public._renewal_rows(uuid)', 'execute') and not has_function_privilege('authenticated', 'public.compliance_remind()', 'execute'), 'nothing here is open to the public');
    -- sample data
    select id into u_s from auth.users where email = 'sampleowner@sample.test'; select company_id into co from profiles where id = u_s;
    perform t.as_user(u_s); if (demo_status()->>'loaded')::boolean then perform demo_clear(); end if; perform demo_load();
    perform t.ok((select count(*) = 5 from company_renewals) and (select count(*) filter (where (v->>'days')::int < 0) >= 1 and count(*) filter (where v->>'source' = 'crew') >= 3 from jsonb_array_elements(renewals_list()) v), 'the sample company has its own licenses and insurance, one of them lapsed');
    perform demo_clear(); perform t.ok((select count(*) = 0 from company_renewals), 'and they go when the sample data goes');
    raise exception 'undo';
  exception when others then if sqlerrm <> 'undo' then raise; end if; end;
  raise notice 'ALL CHECKS PASSED';
end $$;
