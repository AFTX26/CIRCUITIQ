-- Security hardening (0068): pinned search paths, the job directory running as the person asking, and builder links that run out.
do $$
declare u_o uuid; u_p uuid; u_s uuid; u_e uuid; u_c uuid; u_b uuid; co uuid; cust uuid; job uuid; j jsonb; tok text; tok2 text; n int; exp timestamptz;
begin
  perform t.as_admin();
  select id into u_o from auth.users where email = 'owner@a.test'; select id into u_p from auth.users where email = 'pm@a.test'; select id into u_s from auth.users where email = 'sched@a.test';
  select id into u_b from auth.users where email = 'owner@b.test';
  select company_id into co from profiles where id = u_o;
  select id into u_e from profiles where company_id = co and role = 'employee' and active limit 1;
  select id into u_c from profiles where company_id = co and role = 'crew_lead' and active limit 1;
  begin
    -- every function of ours keeps a pinned search path, and no view runs with its creator's rights
    perform t.ok((select count(*) = 0 from pg_proc p where p.pronamespace = 'public'::regnamespace and p.prokind = 'f'
        and not exists (select 1 from unnest(coalesce(p.proconfig, '{}')) c where c like 'search_path=%')
        and not exists (select 1 from pg_depend d where d.classid = 'pg_proc'::regclass and d.objid = p.oid and d.deptype = 'e')),
      'every function in public has a pinned search path');
    perform t.ok((select count(*) = 0 from pg_class c where c.relnamespace = 'public'::regnamespace and c.relkind = 'v' and not coalesce(c.reloptions::text ~ 'security_invoker=(true|on)', false)),
      'every view in public runs as the person asking');
    perform t.ok((select count(*) = 0 from pg_proc p where p.pronamespace = 'public'::regnamespace and p.prosecdef and has_function_privilege('anon', p.oid, 'execute')
        and p.proname not in ('sign_get','sign_submit','portal_get','selection_get','selection_submit','sms_consent_submit','web_request_submit','client_error','platform_health')),
      'only the link pages, the website forms, error reports and the health word can be called without signing in');

    -- the job directory: same rows and columns as before, by role
    insert into customers (company_id, name) values (co, 'Directory Homes') returning id into cust;
    insert into jobs (company_id, customer_id, name, address, city, contract_amount, sqft_living) values (co, cust, 'Lot 4 Directory Ct', '4 Directory Ct', 'Gunter', 21000, 2400) returning id into job;
    perform t.ok((select string_agg(a.attname || ':' || format_type(a.atttypid, a.atttypmod), ',' order by a.attnum) from pg_attribute a where a.attrelid = 'public.job_directory'::regclass and a.attnum > 0)
      = 'id:uuid,company_id:uuid,number:integer,name:text,address:text,city:text,subdivision:text,lot:text,plan_name:text,sqft_under_roof:numeric(10,2),status:text,pm_id:uuid,customer_id:uuid,customer_name:text,is_service:boolean',
      'the directory has the same columns as before, and none of them is money');
    perform t.as_user(u_s);
    perform t.ok((select count(*) = 1 and max(customer_name) = 'Directory Homes' and max(city) = 'Gunter' from job_directory where id = job), 'the scheduler finds a job in the directory, with its customer''s name');
    perform t.ok((select count(*) = 0 from jobs where id = job), 'but still can''t read the job itself, which carries the contract amount');
    perform t.ok((select count(*) from job_directory) = (select count(*) from job_directory_rows()), 'the directory and the function behind it agree');
    if u_e is not null then perform t.as_user(u_e); perform t.ok((select count(*) = 1 from job_directory where id = job), 'a field employee finds it too'); end if;
    if u_c is not null then perform t.as_user(u_c); perform t.ok((select count(*) = 0 from job_directory), 'a crew lead sees no directory at all'); end if;
    perform t.as_user(u_b); perform t.ok((select count(*) = 0 from job_directory where id = job) and (select count(*) = 0 from job_directory_rows() where id = job), 'another company sees none of it, through the view or the function');
    perform t.as_user(u_o); select count(*) into n from job_directory; perform t.as_admin();
    perform t.ok(n = (select count(*) from jobs where company_id = co), 'the owner''s directory lists every job of the company');
    perform t.as_anon(); perform t.refused('select 1 from job_directory limit 1', 'a visitor can''t read the directory'); perform t.refused('select 1 from job_directory_rows() limit 1', 'or call the function behind it');

    -- builder links run out
    perform t.as_user(u_p); j := portal_link(cust); tok := j->>'token';
    perform t.ok((j->>'expires_at')::timestamptz between now() + interval '179 days' and now() + interval '181 days', 'a new builder link works for 180 days');
    perform t.as_anon(); perform t.ok(portal_get(tok)->>'state' = 'open', 'and opens while it is in date');
    perform t.as_admin(); update portal_links set expires_at = now() + interval '5 days' where token = tok;
    perform t.as_user(u_p); perform portal_link_send(cust, 'bo@builder.test');
    perform t.as_admin(); select expires_at into exp from portal_links where token = tok;
    perform t.ok(exp between now() + interval '179 days' and now() + interval '181 days', 'emailing the link starts a fresh 180 days');
    update portal_links set expires_at = now() - interval '1 minute' where token = tok;
    perform t.as_anon(); perform t.ok(portal_get(tok)->>'state' = 'missing', 'once it has run out, the link shows nothing');
    perform t.as_user(u_p); perform t.refused(format($q$select portal_link_send(%L, 'bo@builder.test')$q$, cust), 'an expired link can''t be emailed');
    tok2 := portal_link(cust)->>'token'; perform t.ok(tok2 <> tok and length(tok2) = 48, 'the next ask makes a fresh link');
    perform t.as_anon(); perform t.ok(portal_get(tok2)->>'state' = 'open' and portal_get(tok)->>'state' = 'missing', 'which opens, while the old one stays dead');
    raise exception 'undo';
  exception when others then if sqlerrm <> 'undo' then raise; end if; end;
  raise notice 'ALL CHECKS PASSED';
end $$;
