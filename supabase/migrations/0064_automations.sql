-- 0064: automations. The owner writes rules of the form "when this happens, do that": when a job moves to a stage,
-- an inspection passes or fails, a change order is approved, a crew finishes a work order, a proposal is accepted,
-- or an invoice is overdue by so many days; then tell people in the office, or email the customer. A rule acts once
-- per record, a failure in a rule never blocks the work that set it off, and every run is kept.

create table public.automations (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null default my_company() references public.companies(id) on delete cascade,
  name text not null check (length(trim(name)) > 0),
  trigger text not null check (trigger in ('job_status','inspection_result','change_order_approved','work_order_complete','proposal_accepted','invoice_overdue')),
  param text not null default '',   -- job_status: the stage; inspection_result: passed or failed; invoice_overdue: days
  action text not null check (action in ('notify','email_customer')),
  roles text[] not null default '{owner}', subject text not null default '', body text not null default '',
  active boolean not null default true, run_count int not null default 0, last_run_at timestamptz,
  created_at timestamptz not null default now(),
  check (action <> 'email_customer' or (length(trim(subject)) > 0 and length(trim(body)) > 0)),
  check (action <> 'notify' or length(trim(subject)) > 0)
);
create table public.automation_runs (
  id bigint generated always as identity primary key,
  company_id uuid not null references public.companies(id) on delete cascade,
  automation_id uuid not null references public.automations(id) on delete cascade,
  entity_id uuid not null, label text not null default '', result text not null default 'done', detail text not null default '', at timestamptz not null default now(),
  unique (automation_id, entity_id)
);
create index automation_runs_recent on public.automation_runs (company_id, id desc);
alter table public.automations enable row level security; alter table public.automation_runs enable row level security;
revoke all on public.automations, public.automation_runs from anon;
revoke insert, update, delete on public.automation_runs from authenticated;
create policy read on public.automations for select to authenticated using (company_id = (select my_company()) and (select my_role()) = 'owner');
create policy ins on public.automations for insert to authenticated with check (company_id = (select my_company()) and (select my_role()) = 'owner');
create policy upd on public.automations for update to authenticated using (company_id = (select my_company()) and (select my_role()) = 'owner') with check (company_id = (select my_company()));
create policy del on public.automations for delete to authenticated using (company_id = (select my_company()) and (select my_role()) = 'owner');
create policy read on public.automation_runs for select to authenticated using (company_id = (select my_company()) and (select my_role()) = 'owner');

create function public._auto_fill(p_text text, p_ctx jsonb) returns text language sql immutable as $$
  select replace(replace(replace(replace(replace(replace(replace(coalesce(p_text, ''), '{customer}', coalesce(p_ctx->>'customer', '')), '{job}', coalesce(p_ctx->>'job', '')), '{address}', coalesce(p_ctx->>'address', '')),
    '{company}', coalesce(p_ctx->>'company', '')), '{what}', coalesce(p_ctx->>'what', '')), '{amount}', coalesce(p_ctx->>'amount', '')), '{date}', coalesce(p_ctx->>'date', ''))
$$;

-- Something happened to a record. Run every active rule for it that hasn't run for this record yet.
create function public._automate(p_company uuid, p_trigger text, p_param text, p_entity uuid, p_job uuid, p_what text, p_link text, p_extra jsonb default '{}') returns void language plpgsql security definer set search_path = public as $$
declare a automations; ctx jsonb; j jobs; c customers; co companies; v_subject text; v_body text; v_res text; v_detail text; v_out uuid;
begin
  if not exists (select 1 from automations where company_id = p_company and trigger = p_trigger and active) then return; end if;
  select * into j from jobs where id = p_job; select * into c from customers where id = j.customer_id; select * into co from companies where id = p_company;
  ctx := jsonb_build_object('customer', c.name, 'job', case when j.id is not null then 'J-' || j.number || ' ' || j.name end, 'address', concat_ws(', ', nullif(j.address, ''), nullif(j.city, '')), 'company', co.name, 'what', p_what) || coalesce(p_extra, '{}');
  for a in select * from automations where company_id = p_company and trigger = p_trigger and active and (param = '' or param = coalesce(p_param, '')) order by created_at loop
    begin
      insert into automation_runs (company_id, automation_id, entity_id, label) values (p_company, a.id, p_entity, left(p_what, 160)) on conflict do nothing;
      if not found then continue; end if;   -- this rule already ran for this record
      v_subject := left(_auto_fill(a.subject, ctx), 200); v_body := left(_auto_fill(a.body, ctx), 4000); v_res := 'done'; v_detail := '';
      if a.action = 'notify' then
        perform _notify_roles(p_company, a.roles, v_subject, v_body, coalesce(p_link, ''));
        v_detail := 'Told: ' || array_to_string(a.roles, ', ');
      elsif c.id is null or c.email !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' then
        v_res := 'skipped'; v_detail := 'The customer has no email address on file.';
      else
        insert into outbox (company_id, channel, to_addr, subject, body, link) values (p_company, 'email', lower(c.email), v_subject, v_body || E'\n\n' || co.name || coalesce(E'\n' || nullif(co.phone, ''), ''), '') returning id into v_out;
        insert into messages (company_id, customer_id, job_id, direction, channel, addr, subject, body, outbox_id, created_by, created_name) values (p_company, c.id, j.id, 'out', 'email', lower(c.email), v_subject, v_body, v_out, null, 'Automation: ' || a.name);
        v_detail := 'Emailed ' || lower(c.email);
      end if;
      update automation_runs set result = v_res, detail = v_detail where automation_id = a.id and entity_id = p_entity;
      update automations set run_count = run_count + 1, last_run_at = now() where id = a.id;
    exception when others then   -- a broken rule must never stop the work that set it off
      begin insert into automation_runs (company_id, automation_id, entity_id, label, result, detail) values (p_company, a.id, p_entity, left(p_what, 160), 'failed', left(sqlerrm, 300))
        on conflict (automation_id, entity_id) do update set result = 'failed', detail = left(excluded.detail, 300); exception when others then null; end;
    end;
  end loop;
end $$;

create function public._auto_hook() returns trigger language plpgsql security definer set search_path = public as $$
declare j jobs;
begin
  if tg_table_name = 'jobs' then
    if new.status is distinct from old.status then perform _automate(new.company_id, 'job_status', new.status, gen_random_uuid(), new.id, 'J-' || new.number || ' ' || new.name || ' moved to ' || replace(new.status, '_', ' '), '/jobs/' || new.id); end if;
  elsif tg_table_name = 'inspections' then
    if new.result is distinct from old.result and new.result in ('passed','failed') then
      perform _automate(new.company_id, 'inspection_result', new.result, new.id, new.job_id, initcap(new.kind) || ' inspection ' || new.result, '/jobs/' || new.job_id, jsonb_build_object('date', to_char(coalesce(new.result_on, current_date), 'FMMonth FMDD'))); end if;
  elsif tg_table_name = 'change_orders' then
    if new.status = 'approved' and old.status is distinct from 'approved' then
      perform _automate(new.company_id, 'change_order_approved', '', new.id, new.job_id, 'Change order ' || new.number || ': ' || new.title, '/jobs/' || new.job_id, jsonb_build_object('amount', to_char(new.amount, 'FM$999,999,990.00'))); end if;
  elsif tg_table_name = 'work_orders' then
    if new.status = 'complete' and old.status is distinct from 'complete' then
      perform _automate(new.company_id, 'work_order_complete', '', new.id, new.job_id, 'WO-' || new.number || ' ' || new.phase || ' complete', '/work-orders/' || new.id); end if;
  elsif tg_table_name = 'estimates' then
    if new.status = 'accepted' and old.status is distinct from 'accepted' then
      perform _automate(new.company_id, 'proposal_accepted', '', new.id, new.job_id, 'Proposal accepted: ' || new.name, '/estimates/' || new.id); end if;
  end if;
  return null;
end $$;
create trigger automate after update of status on public.jobs for each row execute function public._auto_hook();
create trigger automate after update of result on public.inspections for each row execute function public._auto_hook();
create trigger automate after update of status on public.change_orders for each row execute function public._auto_hook();
create trigger automate after update of status on public.work_orders for each row execute function public._auto_hook();
create trigger automate after update of status on public.estimates for each row execute function public._auto_hook();

-- Once a day: invoices past due by the number of days a rule names.
create function public.automations_daily() returns int language plpgsql security definer set search_path = public as $$
declare a automations; v record; n int := 0;
begin
  for a in select * from automations where trigger = 'invoice_overdue' and active loop
    for v in select i.* from invoices i where i.company_id = a.company_id and i.status = 'sent' and i.due_date is not null and i.due_date + greatest(coalesce(nullif(a.param, '')::int, 1), 1) <= current_date
        and not exists (select 1 from automation_runs r where r.automation_id = a.id and r.entity_id = i.id) loop
      perform _automate(a.company_id, 'invoice_overdue', a.param, v.id, v.job_id, 'INV-' || v.number || ' ' || v.title || ' is past due', '/billing', jsonb_build_object('amount', to_char(v.total - coalesce(v.paid_amount, 0), 'FM$999,999,990.00'), 'date', to_char(v.due_date, 'FMMonth FMDD')));
      n := n + 1;
    end loop;
  end loop;
  return n;
end $$;

revoke execute on function public._auto_fill(text, jsonb), public._automate(uuid, text, text, uuid, uuid, text, text, jsonb), public._auto_hook(), public.automations_daily() from public, anon, authenticated;
grant execute on function public.automations_daily() to service_role;
do $$
begin
  if exists (select 1 from pg_extension where extname = 'pg_cron') then
    perform cron.schedule('ecs-automations', '30 14 * * *', 'select public.automations_daily()');
  end if;
end $$;
