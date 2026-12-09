-- Change history and the company backup.
do $$
declare u_o uuid; u_p uuid; u_a uuid; u_b uuid; co uuid; cust uuid; j jsonb; r change_log; n int; inv uuid;
begin
  perform t.as_admin();
  select id into u_o from auth.users where email = 'owner@a.test'; select id into u_p from auth.users where email = 'pm@a.test'; select id into u_a from auth.users where email = 'acct@a.test'; select id into u_b from auth.users where email = 'owner@b.test';
  select company_id into co from profiles where id = u_o;
  begin
    perform t.as_user(u_p);
    insert into customers (name, phone) values ('History Homes', '555-0100') returning id into cust;
    update customers set phone = '555-0199', name = 'History Homes LLC' where id = cust;
    update customers set phone = '555-0199' where id = cust;   -- nothing changed: no entry
    perform t.as_admin();
    select count(*) into n from change_log where row_id = cust;
    select * into r from change_log where row_id = cust and op = 'changed';
    perform t.ok(n = 2 and r.actor_id = u_p and r.actor_name <> '' and r.tbl = 'customers' and r.label = 'History Homes LLC' and r.changes = '{"name":["History Homes","History Homes LLC"],"phone":["555-0100","555-0199"]}'::jsonb,
      'adding and changing a customer is recorded with who did it and the before and after of each field; saving with no change is not');
    perform t.ok((select op = 'added' and changes = '{}' from change_log where row_id = cust order by id limit 1), 'the add is recorded as an add');
    perform t.as_user(u_p); perform t.ok((select count(*) = 0 from change_log), 'a project manager can''t read the history');
    perform t.refused(format('insert into change_log (company_id, tbl, op) values (%L, ''x'', ''added'')', co), 'nobody writes to it by hand');
    perform t.as_user(u_a); perform t.ok((select count(*) = 2 from change_log where row_id = cust), 'accounting can read it');
    perform t.as_user(u_b); perform t.ok((select count(*) = 0 from change_log where row_id = cust), 'another company can''t');
    perform t.as_user(u_o); update companies set holdback_pct = holdback_pct + 1 where id = co; delete from customers where id = cust;
    perform t.as_admin();
    perform t.ok(exists (select 1 from change_log where tbl = 'companies' and op = 'changed' and changes ? 'holdback_pct' and actor_id = u_o) and exists (select 1 from change_log where row_id = cust and op = 'removed' and label = 'History Homes LLC'), 'a settings change and a removal are recorded');
    select count(*) into n from change_log where company_id = co;
    perform t.as_user(u_o); perform set_config('ciq.no_audit', '1', true); insert into customers (name) values ('Quiet Co'); perform set_config('ciq.no_audit', '', true);
    perform t.as_admin(); perform t.ok((select count(*) = n from change_log where company_id = co), 'bulk sample loading is left out');

    -- backup
    perform t.as_user(u_p); perform t.refused('select backup_list()', 'only the owner downloads a backup'); perform t.refused($q$select backup_table('customers')$q$, 'or reads a table');
    perform t.as_user(u_o); j := backup_list();
    perform t.ok(j->0->>'table' = 'companies' and (j->0->>'rows')::int = 1 and exists (select 1 from jsonb_array_elements(j) x where x->>'table' = 'jobs' and (x->>'rows')::int > 0)
      and not exists (select 1 from jsonb_array_elements(j) x where x->>'table' in ('outbox','notifications','platform','demo_rows')), 'the backup lists the company''s tables with their row counts');
    perform t.ok(jsonb_array_length(backup_table('companies')) = 1 and (select bool_and(x->>'company_id' = co::text) and count(*) > 0 from jsonb_array_elements(backup_table('jobs')) x), 'a table comes back with this company''s rows only');
    perform t.ok((select count(*) > 0 and bool_and(not x ? 'token') from jsonb_array_elements(backup_table('sign_links')) x), 'signing links come without their tokens');
    perform t.ok((select bool_and(jsonb_typeof(backup_table(x->>'table')) = 'array') from jsonb_array_elements(j) x), 'every table in the backup reads');
    perform t.refused($q$select backup_table('platform')$q$, 'a table outside the backup is refused'); perform t.refused($q$select backup_table('jobs; drop table jobs')$q$, 'and so is anything that isn''t a table name');
    perform t.ok(jsonb_array_length(backup_table('jobs', 100000)) = 0, 'past the end there is nothing');
    perform t.as_admin(); perform t.ok(exists (select 1 from change_log where company_id = co and op = 'export' and actor_id = u_o), 'the download itself is in the history');
    raise exception 'undo';
  exception when others then if sqlerrm <> 'undo' then raise; end if; end;
  perform t.as_admin();
end $$;
