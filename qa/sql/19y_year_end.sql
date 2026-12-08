-- Year end: the 1099 list, the trial balance and the general ledger.
do $$
declare u_o uuid; u_a uuid; u_p uuid; u_s uuid; co uuid; j jsonb; x jsonb; tb jsonb; gl jsonb; bs jsonb; v1 uuid; v2 uuid; v3 uuid; bank uuid; card uuid; acct uuid; b uuid; crew uuid; yr int := extract(year from current_date)::int; d0 date; n numeric;
begin
  perform t.as_admin();
  select id into u_o from auth.users where email = 'owner@a.test'; select id into u_a from auth.users where email = 'acct@a.test'; select id into u_p from auth.users where email = 'pm@a.test'; select id into u_s from auth.users where email = 'sched@a.test';
  select company_id into co from profiles where id = u_o; d0 := make_date(yr, 1, 1);
  begin
    perform t.ok(_1099_threshold(2025) = 600 and _1099_threshold(2026) = 2000 and _1099_threshold(2031) = 2000, 'a 1099 is due from $600 through 2025 and from $2,000 after');
    perform t.as_user(u_s); perform t.refused(format('select fin_1099(%s)', yr), 'the scheduler can''t see who was paid what');
    perform t.refused(format($q$select fin_trial_balance(%L)$q$, current_date), 'or the trial balance'); perform t.refused(format($q$select fin_general_ledger(%L, %L)$q$, d0, current_date), 'or the ledger');
    perform t.as_user(u_p); perform t.refused(format('select fin_1099(%s)', yr), 'a project manager can''t see the 1099 list');
    perform t.as_user(u_a); perform t.refused('select fin_1099(null)', 'the year is needed'); perform t.refused(format($q$select fin_general_ledger(%L, %L)$q$, current_date, d0), 'the dates must run forward');
    -- three vendors: an electrician paid by check and by card, a corporation, and a supply house nobody marked
    perform fin_balance(current_date);
    select id into bank from fin_accounts where company_id = co and type = 'bank' order by code limit 1;
    perform t.as_admin();
    if bank is null then insert into fin_accounts (company_id, code, name, type) values (co, '1010', 'Test checking', 'bank') returning id into bank; end if;
    insert into fin_accounts (company_id, code, name, type) values (co, '2190', 'Test card', 'credit_card') returning id into card;
    select id into acct from fin_accounts where company_id = co and type = 'expense' order by code limit 1;
    perform t.as_user(u_a);
    insert into vendors (name, is_1099, w9_on_file, tax_class) values ('Sparks Helper', true, false, 'individual') returning id into v1;
    insert into vendors (name, is_1099, w9_on_file, tax_class) values ('Trench Corp', true, true, 'corporation') returning id into v2;
    insert into vendors (name) values ('Big Supply House') returning id into v3;
    perform t.refused($q$insert into vendors (name, tax_class) values ('x', 'church')$q$, 'a made-up tax class is refused');
    perform t.as_admin();
    insert into bills (company_id, vendor_id, bill_date, total) values (co, v1, current_date, 0) returning id into b; insert into bill_lines (company_id, bill_id, account_id, amount) values (co, b, acct, 3000);
    update bills set total = 3000 where id = b; insert into bill_payments (company_id, bill_id, paid_on, amount, account_id) values (co, b, current_date, 1200, bank); update bills set paid_amount = 0 where id = b;
    update bills set status = 'paid', paid_on = current_date, paid_account_id = bank where id = b;
    insert into bills (company_id, vendor_id, bill_date, total, kind, status, paid_on, paid_account_id) values (co, v1, current_date, 0, 'receipt', 'open', null, null) returning id into b; insert into bill_lines (company_id, bill_id, account_id, amount) values (co, b, acct, 500);
    update bills set total = 500, status = 'paid', paid_on = current_date, paid_account_id = card where id = b;
    insert into bills (company_id, vendor_id, bill_date, total) values (co, v2, current_date, 0) returning id into b; insert into bill_lines (company_id, bill_id, account_id, amount) values (co, b, acct, 9000);
    update bills set total = 9000, status = 'paid', paid_on = current_date, paid_account_id = bank where id = b;
    insert into bills (company_id, vendor_id, bill_date, total) values (co, v3, current_date, 0) returning id into b; insert into bill_lines (company_id, bill_id, account_id, amount) values (co, b, acct, 2500);
    update bills set total = 2500, status = 'paid', paid_on = current_date, paid_account_id = bank where id = b;
    insert into bills (company_id, vendor_id, bill_date, total) values (co, v1, current_date - 400, 0) returning id into b; insert into bill_lines (company_id, bill_id, account_id, amount) values (co, b, acct, 700);
    update bills set total = 700, status = 'paid', paid_on = d0 - 5, paid_account_id = bank where id = b;
    perform t.as_user(u_a);
    j := fin_1099(yr);
    select v into x from jsonb_array_elements(j->'payees') v where v->>'id' = v1::text;
    perform t.ok((j->>'threshold')::numeric = (case when yr >= 2026 then 2000 else 600 end) and (x->>'paid')::numeric = 3000 and (x->>'by_card')::numeric = 500 and (x->>'payments')::int = 3 and x->>'status' = 'need_w9',
      'a marked vendor: the part payment and the rest add to 3,000, the card receipt is set apart, last year''s payment stays in last year, and the W-9 is missing');
    update vendors set w9_on_file = true where id = v1;
    j := fin_1099(yr);
    perform t.ok((select v->>'status' = 'file' from jsonb_array_elements(j->'payees') v where v->>'id' = v1::text) and (select v->>'status' = 'exempt' and (v->>'paid')::numeric = 9000 from jsonb_array_elements(j->'payees') v where v->>'id' = v2::text)
      and (select v->>'status' = 'review' and not (v->>'marked')::boolean from jsonb_array_elements(j->'payees') v where v->>'id' = v3::text),
      'with the W-9 in, it is ready to file; a corporation is listed as not required; an unmarked vendor paid over the line is flagged to check');
    perform t.ok((select (v->>'paid')::numeric = 700 and v->>'status' = (case when yr - 1 >= 2026 then 'below' else 'file' end) from jsonb_array_elements(fin_1099(yr - 1)->'payees') v where v->>'id' = v1::text), 'last year''s list has last year''s payment');
    -- crews by the crew invoices paid, with the W-9 from their documents
    perform t.ok((select count(*) = (select count(distinct i.crew_id) from crew_invoices i where i.company_id = co and i.status = 'paid' and extract(year from (coalesce(i.paid_at, i.created_at) at time zone 'America/Chicago')) = yr)
        and coalesce(sum((v->>'paid')::numeric), 0) = (select coalesce(sum(i.amount), 0) from crew_invoices i where i.company_id = co and i.status = 'paid' and extract(year from (coalesce(i.paid_at, i.created_at) at time zone 'America/Chicago')) = yr)
      from jsonb_array_elements(j->'payees') v where v->>'kind' = 'crew'), 'every crew paid this year is on the list for exactly what its paid invoices add to');
    perform t.ok((select bool_and(v->>'status' in ('file_check','below')) from jsonb_array_elements(j->'payees') v where v->>'kind' = 'worker') is not false, 'hourly workers are listed by their hours, to be checked against what was paid');
    -- trial balance: debits equal credits and agree with the balance sheet
    tb := fin_trial_balance(current_date); bs := fin_balance(current_date);
    select sum((v->>'debit')::numeric) - sum((v->>'credit')::numeric) into n from jsonb_array_elements(tb->'accounts') v;
    perform t.ok(n = 0 and jsonb_array_length(tb->'accounts') > 3 and (select bool_and((v->>'debit')::numeric = 0 or (v->>'credit')::numeric = 0) from jsonb_array_elements(tb->'accounts') v), 'the trial balance balances, each account on one side');
    perform t.ok((select bool_and((select greatest((w->>'debit')::numeric, 0) - (w->>'credit')::numeric from jsonb_array_elements(tb->'accounts') w where w->>'id' = v->>'id')
        = (case when v->>'type' in ('bank','asset') then 1 else -1 end) * (v->>'balance')::numeric) from jsonb_array_elements(bs->'accounts') v where (v->>'balance')::numeric <> 0), 'and every balance sheet account agrees with it');
    -- general ledger: opening plus the entries gives the trial balance
    gl := fin_general_ledger(d0, current_date);
    perform t.ok((gl->>'count')::int > 0 and (select bool_and((v->>'opening')::numeric + coalesce((select sum((l->>'debit')::numeric - (l->>'credit')::numeric) from jsonb_array_elements(v->'lines') l), 0)
        = coalesce((select (w->>'debit')::numeric - (w->>'credit')::numeric from jsonb_array_elements(tb->'accounts') w where w->>'id' = v->>'id'), 0)) from jsonb_array_elements(gl->'accounts') v)
      and (select count(*) from jsonb_array_elements(tb->'accounts') w where not exists (select 1 from jsonb_array_elements(gl->'accounts') v where v->>'id' = w->>'id')) = 0,
      'in the general ledger, each account''s opening balance plus its entries comes to its trial balance figure');
    perform t.ok((select sum((l->>'debit')::numeric) = sum((l->>'credit')::numeric) from jsonb_array_elements(gl->'accounts') v, jsonb_array_elements(v->'lines') l), 'and the period''s debits equal its credits');
    perform t.as_user(u_p); perform t.ok(jsonb_array_length(fin_trial_balance(current_date)->'accounts') > 0, 'a project manager can read the trial balance, as with the other statements');
    perform t.as_admin(); perform t.ok(not has_function_privilege('anon', 'public.fin_1099(int)', 'execute') and not has_function_privilege('authenticated', 'public._1099_threshold(int)', 'execute'), 'none of it is open to the public');
    raise exception 'undo';
  exception when others then if sqlerrm <> 'undo' then raise; end if; end;
  raise notice 'ALL CHECKS PASSED';
end $$;
