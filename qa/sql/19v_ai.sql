-- Ask CircuitIQ: the figures gathered for a question depend on who asks; use is counted; only the owner sees the count.
do $$
declare so uuid; co uuid; j jsonb; u uuid;
begin
  perform t.as_admin();
  select id into so from auth.users where email = 'sampleowner@sample.test'; select company_id into co from profiles where id = so;
  begin
    perform t.as_user(so); if not (demo_status()->>'loaded')::boolean then perform demo_load(); end if;
    j := ai_context();
    perform t.ok(j->>'company' = 'Sample Electric' and jsonb_array_length(j->'jobs') >= 8 and (j->'jobs'->0) ? 'contract', 'the owner''s question sees the jobs with their contract amounts');
    perform t.ok(jsonb_array_length(j->'work_orders') >= 5 and (j->'work_orders'->0) ? 'pay' and jsonb_array_length(j->'crews') >= 3 and (j->'crews'->0) ? 'booked_days_next_14', 'and the work orders, their pay, and each crew''s load');
    perform t.ok(jsonb_array_length(j->'profit_and_loss_this_year'->'accounts') >= 3 and jsonb_array_length(j->'profit_and_loss_this_year'->'jobs') >= 3 and jsonb_array_length(j->'balance_sheet'->'accounts') >= 3 and (j->'balance_sheet') ? 'receivable' and jsonb_array_length(j->'open_invoices') >= 1 and j ? 'open_leads', 'and the books: profit and loss, balance sheet, open invoices; and the leads');
    perform t.ok(not (j->'profit_and_loss_this_year') ? 'job_list' and not (j->'profit_and_loss_last_30_days') ? 'jobs' and length(j::text) < 60000, 'without the repeated job lists, and small enough to send');
    perform ai_log('ask', 'Which jobs are at risk?', 4200, 310); perform ai_log('', repeat('x', 900), -5, null);
    j := ai_usage_month();
    perform t.ok((j->>'questions')::int = 2 and (j->>'input_tokens')::int = 4200 and (j->>'output_tokens')::int = 310 and (j->'people'->0->>'questions')::int = 2, 'each question is counted for the month, by person');
    perform t.ok((select max(length(question)) = 500 and bool_and(company_id = co and user_id = so) from ai_usage), 'the stored question is cut to 500 characters and belongs to the asker''s company');
    -- a scheduler: jobs, work orders and crews, but no money and no leads
    perform t.as_admin(); select id into u from auth.users where email = 'sched@a.test';
    perform t.as_user(u); j := ai_context();
    perform t.ok(j ? 'work_orders' and j ? 'crews' and not j ? 'profit_and_loss_this_year' and not j ? 'balance_sheet' and not j ? 'open_invoices' and not j ? 'open_leads', 'a scheduler''s question gets the schedule and crews, not the books or the leads');
    perform t.ok(not coalesce((j->'jobs'->0) ? 'contract', false) and not coalesce((j->'work_orders'->0) ? 'pay', false) and j->>'company' <> 'Sample Electric', 'no contract amounts or crew pay, and only their own company');
    perform t.refused($q$select ai_usage_month()$q$, 'only the owner sees the usage count');
    perform t.ok((select count(*) = 0 from ai_usage), 'and cannot read anyone''s questions');
    -- an estimator: jobs and leads, no schedule, no money
    perform t.as_admin(); select id into u from auth.users where email = 'est@a.test';
    perform t.as_user(u); j := ai_context();
    perform t.ok(j ? 'open_leads' and not j ? 'work_orders' and not j ? 'balance_sheet', 'an estimator''s question gets jobs and leads only');
    -- crews and field employees have no assistant
    perform t.as_admin(); select id into u from auth.users where email = 'lead1@crew.test'; perform t.as_user(u);
    perform t.refused($q$select ai_context()$q$, 'a crew lead cannot use it');
    perform t.refused($q$select ai_log('ask', 'x', 1, 1)$q$, 'or add to the count');
    -- the monthly cap
    perform t.as_admin(); insert into ai_usage (company_id, user_id) select co, so from generate_series(1, 1500);
    perform t.as_user(so); perform t.refused($q$select ai_context()$q$, 'after 1,500 questions in a month the next one is refused');
    raise exception 'undo';
  exception when others then if sqlerrm <> 'undo' then raise; end if; end;
  perform t.as_admin();
end $$;
-- the API runs "stable" functions read-only, and the books functions ai_context calls may write the starter accounts
do $$ begin
  perform t.ok((select provolatile = 'v' from pg_proc where proname = 'ai_context'), 'ai_context is not marked read-only, so the API can run the books functions inside it');
end $$;
