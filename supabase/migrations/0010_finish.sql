-- First-run setup, who may call what, and the scheduled jobs.

-- The first person to sign up creates the company and becomes its owner. After that, sign-up is by invitation
-- (unless platform.open_signup is turned on to let other contractors create their own companies).
create function public.company_bootstrap(p_company text, p_name text) returns uuid language plpgsql security definer set search_path = public as $$
declare v uuid; v_email text := lower(auth.jwt()->>'email');
begin
  if auth.uid() is null then raise exception 'Sign in first.'; end if;
  if exists (select 1 from profiles where id = auth.uid()) then raise exception 'You already belong to a company.'; end if;
  if exists (select 1 from invites where email = v_email and accepted_at is null) then raise exception 'You have an invitation waiting. Accept it instead.'; end if;
  perform 1 from platform for update;
  if exists (select 1 from companies) and not (select open_signup from platform) then
    raise exception 'New accounts are by invitation. Ask your company''s owner to invite %.', v_email;
  end if;
  if length(trim(coalesce(p_company, ''))) = 0 then raise exception 'Enter your company name.'; end if;
  insert into companies (name, email) values (trim(p_company), v_email) returning id into v;
  insert into profiles (id, company_id, role, full_name, email) values (auth.uid(), v, 'owner', trim(coalesce(p_name, '')), v_email);
  insert into lead_stages (company_id, name, position, color, is_won, is_lost) values
    (v, 'New lead', 0, '#5A667B', false, false), (v, 'Contacted', 1, '#1F6FEB', false, false), (v, 'Estimating', 2, '#6D4AD1', false, false),
    (v, 'Proposal sent', 3, '#B45309', false, false), (v, 'Won', 4, '#16803C', true, false), (v, 'Lost', 5, '#B42318', false, true);
  insert into cost_codes (company_id, code, name, kind) values
    (v, '100', 'Rough-in crew', 'sub'), (v, '110', 'Rough-in material', 'material'), (v, '120', 'Rough-in in-house labor', 'labor'),
    (v, '200', 'Trim crew', 'sub'), (v, '210', 'Trim material', 'material'), (v, '220', 'Trim in-house labor', 'labor'),
    (v, '300', 'Service and panel', 'material'), (v, '400', 'Permits and inspections', 'other'), (v, '900', 'Other', 'other');
  insert into checklist_templates (company_id, phase, items) values
    (v, 'rough', array['Boxes set to plan and at height', 'Home runs pulled and labeled', 'Panel and service made up', 'Nail plates installed', 'Site cleaned up', 'Ready for rough inspection']),
    (v, 'trim', array['Devices and plates installed', 'Fixtures and fans hung', 'Panel labeled', 'All circuits tested', 'Site cleaned up', 'Ready for final inspection']);
  return v;
end $$;

-- ---------- who may call what ----------
-- Supabase lets every role call every function unless told otherwise. Here: visitors (anon) can call only the two
-- signing-link functions; signed-in people can call the public functions; names starting with "_" are internal.
revoke execute on all functions in schema public from public, anon, authenticated;
grant execute on all functions in schema public to authenticated, service_role;
do $$
declare f record;
begin
  for f in select p.oid::regprocedure sig from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public' and p.proname like '\_%' loop
    execute format('revoke execute on function %s from authenticated', f.sig);
  end loop;
end $$;
-- Policies and views call these as the signed-in person, so they stay callable.
grant execute on function public._can_see_wo(uuid), public._file_ok(text, boolean) to authenticated;
revoke execute on function public.compliance_remind() from authenticated;
grant execute on function public.sign_get(text), public.sign_submit(text, text, text, text, text) to anon;
alter default privileges in schema public revoke execute on functions from anon;

-- Visitors read no tables at all.
revoke all on all tables in schema public from anon;
revoke all on all sequences in schema public from anon;
alter default privileges in schema public revoke all on tables from anon;
-- Tables with no policies for a role are closed to it; this fails the migration if any table was left without RLS.
do $$
declare t text;
begin
  select string_agg(c.relname, ', ') into t from pg_class c join pg_namespace n on n.oid = c.relnamespace
  where n.nspname = 'public' and c.relkind = 'r' and not c.relrowsecurity;
  if t is not null then raise exception 'Row-level security is off on: %', t; end if;
end $$;
drop function public._mk_policies(regclass, text[], text[]);

-- ---------- scheduled jobs (pg_cron, where the platform has it) ----------
do $$
begin
  if exists (select 1 from pg_available_extensions where name = 'pg_cron') then
    create extension if not exists pg_cron;
    perform cron.schedule('ecs-expire-work-orders', '*/15 * * * *', 'select public.wo_expire_due()');
    perform cron.schedule('ecs-compliance-reminders', '0 13 * * *', 'select public.compliance_remind()');
  end if;
end $$;
