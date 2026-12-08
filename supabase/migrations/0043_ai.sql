-- 0043: Ask CircuitIQ. The server function "ai-ask" answers a question from the company's own figures. The figures
-- it may see are gathered here, as the person asking, so a role never gets an answer about something it can't open.
-- Every question is counted (ai_usage) so the owner can see the month's use; a company-wide monthly cap stops a runaway.

create table public.ai_usage (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies(id) on delete cascade,
  user_id uuid not null,
  kind text not null default 'ask',
  question text,
  input_tokens int not null default 0,
  output_tokens int not null default 0,
  created_at timestamptz not null default now()
);
create index ai_usage_company_month on public.ai_usage (company_id, created_at desc);
alter table public.ai_usage enable row level security;
create policy ai_usage_read on public.ai_usage for select to authenticated using (company_id = my_company() and has_role('owner'));

create function public.ai_context() returns jsonb language plpgsql stable security definer set search_path = public as $$
declare c uuid := my_company(); money boolean := has_role('owner','pm','accounting'); sales boolean := has_role('owner','estimator','pm'); ops boolean := has_role('owner','pm','scheduler','accounting');
  today date := (now() at time zone 'America/Chicago')::date; used int; out jsonb;
begin
  perform _need('owner','estimator','pm','scheduler','accounting');
  select count(*) into used from ai_usage where company_id = c and created_at >= date_trunc('month', now());
  if used >= 1500 then raise exception 'This month''s 1,500 questions have been used. The count starts over on the 1st.'; end if;
  out := jsonb_build_object('today', today, 'company', (select name from companies where id = c), 'asked_by_role', my_role(),
    'jobs', (select coalesce(jsonb_agg(jsonb_build_object('job', 'J-' || j.number, 'name', j.name, 'customer', cu.name, 'city', j.city, 'status', j.status, 'sqft_under_roof', j.sqft_under_roof, 'start', j.start_date)
        || case when money then jsonb_build_object('contract', j.contract_amount) else '{}'::jsonb end order by j.number desc), '[]')
      from (select * from jobs where company_id = c order by number desc limit 80) j left join customers cu on cu.id = j.customer_id));
  if ops then
    out := out || jsonb_build_object(
      'work_orders', (select coalesce(jsonb_agg(jsonb_build_object('wo', 'WO-' || w.number, 'job', w.job_name, 'phase', w.phase, 'status', w.status, 'crew', cr.name,
          'target_start', w.target_start, 'target_end', w.target_end, 'scheduled_start', w.scheduled_start, 'scheduled_end', w.scheduled_end)
          || case when money then jsonb_build_object('pay', w.total_amount) else '{}'::jsonb end order by w.number desc), '[]')
        from (select * from work_orders where company_id = c and status not in ('void','declined','expired') order by number desc limit 100) w left join crews cr on cr.id = w.crew_id),
      'crews', (select coalesce(jsonb_agg(jsonb_build_object('crew', cr.name, 'status', cr.status, 'specialty', cr.specialty, 'people', cr.headcount,
          'open_work_orders', (select count(*) from work_orders w where w.crew_id = cr.id and w.status not in ('void','declined','expired','paid','invoiced','complete')),
          'booked_days_next_14', (select coalesce(sum(greatest(0, least(coalesce(w.scheduled_end, w.scheduled_start), today + 13) - greatest(w.scheduled_start, today) + 1)), 0) from work_orders w
             where w.crew_id = cr.id and w.scheduled_start is not null and w.status not in ('void','declined','expired','paid','invoiced','complete') and coalesce(w.scheduled_end, w.scheduled_start) >= today and w.scheduled_start <= today + 13)) order by cr.name), '[]')
        from crews cr where cr.company_id = c and cr.status <> 'inactive'));
  end if;
  if sales then
    out := out || jsonb_build_object('open_leads', (select coalesce(jsonb_agg(jsonb_build_object('lead', l.title, 'customer', cu.name, 'stage', s.name, 'est_value', l.est_value, 'next_follow_up', l.next_follow_up, 'created', l.created_at::date) order by l.created_at desc), '[]')
      from (select * from leads where company_id = c and closed_at is null order by created_at desc limit 60) l left join customers cu on cu.id = l.customer_id left join lead_stages s on s.id = l.stage_id));
  end if;
  if money then
    out := out || jsonb_build_object(
      'profit_and_loss_this_year', fin_pnl(date_trunc('year', today)::date, today, null) - 'accounts',
      'profit_and_loss_last_30_days', (fin_pnl(today - 30, today, null) - 'accounts') - 'jobs',
      'balance_sheet', fin_balance(today) - 'accounts',
      'open_invoices', (select coalesce(jsonb_agg(jsonb_build_object('invoice', 'INV-' || i.number, 'job', j.name, 'customer', cu.name, 'issued', i.issue_date, 'due', i.due_date, 'total', i.total, 'paid', i.paid_amount, 'days_late', greatest(0, today - i.due_date)) order by i.due_date), '[]')
        from invoices i join jobs j on j.id = i.job_id left join customers cu on cu.id = j.customer_id where i.company_id = c and i.status = 'sent'));
  end if;
  return out;
end $$;

-- Called by the server function, as the person who asked, once the answer is back.
create function public.ai_log(p_kind text, p_question text, p_in int, p_out int) returns void language plpgsql security definer set search_path = public as $$
begin
  perform _need('owner','estimator','pm','scheduler','accounting');
  insert into ai_usage (company_id, user_id, kind, question, input_tokens, output_tokens)
  values (my_company(), auth.uid(), coalesce(nullif(p_kind, ''), 'ask'), left(p_question, 500), greatest(0, coalesce(p_in, 0)), greatest(0, coalesce(p_out, 0)));
end $$;

create function public.ai_usage_month() returns jsonb language plpgsql stable security definer set search_path = public as $$
begin
  perform _need('owner');
  return (select jsonb_build_object('questions', count(*), 'limit', 1500, 'input_tokens', coalesce(sum(input_tokens), 0), 'output_tokens', coalesce(sum(output_tokens), 0),
      'people', (select coalesce(jsonb_agg(jsonb_build_object('name', coalesce(p.full_name, p.email), 'questions', x.n) order by x.n desc), '[]')
                 from (select user_id, count(*) n from ai_usage where company_id = my_company() and created_at >= date_trunc('month', now()) group by user_id) x join profiles p on p.id = x.user_id))
    from ai_usage where company_id = my_company() and created_at >= date_trunc('month', now()));
end $$;

revoke execute on function public.ai_context(), public.ai_log(text, text, int, int), public.ai_usage_month() from public, anon;
grant execute on function public.ai_context(), public.ai_log(text, text, int, int), public.ai_usage_month() to authenticated, service_role;
