-- Who can call what: visitors only the two signing functions; signed-in people no internal ("_") functions.
do $$
declare bad text;
begin
  select string_agg(p.proname, ', ') into bad from pg_proc p join pg_namespace n on n.oid = p.pronamespace
  where n.nspname = 'public' and has_function_privilege('anon', p.oid, 'execute') and p.proname not in ('sign_get', 'sign_submit', 'portal_get', 'selection_get', 'selection_submit', 'sms_consent_submit', 'web_request_submit', 'client_error', 'platform_health');
  perform t.ok(bad is null, 'visitors can call only the link pages, the website forms, error reports and the health word' || coalesce(' (also: ' || bad || ')', ''));
  select string_agg(p.proname, ', ') into bad from pg_proc p join pg_namespace n on n.oid = p.pronamespace
  where n.nspname = 'public' and p.proname like '\_%' and has_function_privilege('authenticated', p.oid, 'execute') and p.proname not in ('_can_see_wo', '_file_ok');
  perform t.ok(bad is null, 'signed-in people can''t call internal functions' || coalesce(' (can call: ' || bad || ')', ''));
  select string_agg(c.relname, ', ') into bad from pg_class c join pg_namespace n on n.oid = c.relnamespace
  where n.nspname = 'public' and c.relkind in ('r', 'v') and (has_table_privilege('anon', c.oid, 'select') or has_table_privilege('anon', c.oid, 'insert'));
  perform t.ok(bad is null, 'visitors can read or write no table' || coalesce(' (can: ' || bad || ')', ''));
  select string_agg(c.relname, ', ') into bad from pg_class c join pg_namespace n on n.oid = c.relnamespace
  where n.nspname = 'public' and c.relkind = 'r' and not c.relrowsecurity;
  perform t.ok(bad is null, 'every table has row-level security on');
  select string_agg(p.proname, ', ') into bad from pg_proc p join pg_namespace n on n.oid = p.pronamespace
  where n.nspname = 'public' and p.prosecdef and not exists (select 1 from unnest(coalesce(p.proconfig, '{}')) c where c like 'search_path=%');
  perform t.ok(bad is null, 'every security definer function pins its search_path' || coalesce(' (missing: ' || bad || ')', ''));
  raise notice 'ALL CHECKS PASSED';
end $$;
