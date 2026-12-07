-- Financials part 3: the profit and loss comes from the documents, on the accrual method; an account reconciles to its statement.
do $$
declare u_a uuid; u_p uuid; u_s uuid; u_b uuid; co uuid; job uuid; j jsonb; k jsonb; mat uuid; fuel uuid; chk uuid; inc uuid; crews uuid; v uuid; b1 uuid; t1 uuid; base jsonb; r jsonb;
  amt numeric; function_ok boolean;
begin
  perform t.as_admin();
  select id into u_a from auth.users where email = 'acct@a.test'; select id into u_p from auth.users where email = 'pm@a.test'; select id into u_s from auth.users where email = 'sched@a.test'; select id into u_b from auth.users where email = 'owner@b.test';
  select company_id into co from profiles where id = u_a; select id into job from jobs where company_id = co order by created_at limit 1;
  begin
    perform t.as_user(u_s); perform t.refused($q$select fin_pnl('2020-01-01', '2035-12-31')$q$, 'a scheduler can''t run the profit and loss');
    perform t.as_user(u_a);
    base := fin_pnl('2020-01-01', '2035-12-31');   -- the one-house scenario: invoices, a crew invoice, time, typed job costs
    select (x->>'id')::uuid into inc from jsonb_array_elements(base->'accounts') x where x->>'type' = 'income';
    perform t.as_admin();
    perform t.ok((select sum((x->>'amount')::numeric) from jsonb_array_elements(base->'accounts') x where x->>'type' = 'income') = (select sum(total) from invoices where company_id = co and status in ('sent','paid'))
      and (select (x->>'amount')::numeric from jsonb_array_elements(base->'accounts') x where x->>'code' = '5100') = (select sum(amount) from crew_invoices where company_id = co and status <> 'void')
      and coalesce((select (x->>'amount')::numeric from jsonb_array_elements(base->'accounts') x where x->>'code' = '5400'), 0) = coalesce((select sum(round(hours * hourly_cost, 2)) from time_entries where company_id = co and clock_out is not null), 0)
      and (select count(*) = 1 from fin_accounts where company_id = co and sys = 'labor') and (select count(*) = 1 from fin_accounts where company_id = co and sys = 'job_other'),
      'income is what was invoiced, crew cost is what was approved, in-house labor comes from the time clock; the accounts the system posts to exist once');
    perform t.ok((select (x->>'income')::numeric = (select sum(total) from invoices where job_id = job and status in ('sent','paid')) from jsonb_array_elements(base->'jobs') x where x->>'job_id' = job::text), 'the company report has a line per job');
    perform t.as_user(u_a);
    select id into mat from fin_accounts where company_id = co and sys = 'materials'; select id into fuel from fin_accounts where company_id = co and code = '6000'; select id into chk from fin_accounts where company_id = co and code = '1000';
    insert into vendors (name) values ('Elliott Electric Supply') returning id into v;
    b1 := bill_save(jsonb_build_object('vendor_id', v, 'number', 'P1', 'bill_date', '2031-03-10', 'lines', jsonb_build_array(jsonb_build_object('account_id', mat, 'job_id', job, 'amount', 400), jsonb_build_object('account_id', fuel, 'amount', 55.5))));   -- not paid: accrual counts it anyway
    perform bank_import(chk, 'x.ofx', 'ofx', jsonb_build_array(jsonb_build_object('date', '2031-03-12', 'amount', -19, 'description', 'SERVICE FEE', 'fit_id', 'P-F1'), jsonb_build_object('date', '2031-03-15', 'amount', 7.25, 'description', 'INTEREST', 'fit_id', 'P-F2'),
      jsonb_build_object('date', '2031-03-20', 'amount', -1000, 'description', 'OWNER DRAW', 'fit_id', 'P-F3')));
    perform t.as_admin(); select id into t1 from bank_txns where fit_id = 'P-F1';
    perform t.as_user(u_a);
    perform bank_categorize(t1, jsonb_build_object('account_id', (select id from fin_accounts where company_id = co and code = '6700'), 'vendor_name', 'First Bank'));
    perform t.as_admin(); select id into t1 from bank_txns where fit_id = 'P-F2'; perform t.as_user(u_a); perform bank_categorize(t1, jsonb_build_object('account_id', (select id from fin_accounts where company_id = co and code = '4900')));
    perform t.as_admin(); select id into t1 from bank_txns where fit_id = 'P-F3'; perform t.as_user(u_a); perform bank_categorize(t1, jsonb_build_object('account_id', (select id from fin_accounts where company_id = co and code = '3100')));
    j := fin_pnl('2031-03-01', '2031-03-31');
    perform t.ok(jsonb_array_length(j->'accounts') = 4 and (select (x->>'amount')::numeric = 400 from jsonb_array_elements(j->'accounts') x where x->>'code' = '5000') and (select (x->>'amount')::numeric = 55.5 from jsonb_array_elements(j->'accounts') x where x->>'code' = '6000')
      and (select (x->>'amount')::numeric = 19 from jsonb_array_elements(j->'accounts') x where x->>'code' = '6700') and (select (x->>'amount')::numeric = 7.25 from jsonb_array_elements(j->'accounts') x where x->>'code' = '4900'),
      'an unpaid bill counts in its month (accrual); a bank fee and interest put straight to accounts count; an owner draw is not an expense');
    k := fin_pnl('2031-03-01', '2031-03-31', job);
    perform t.ok(jsonb_array_length(k->'accounts') = 1 and (k->'accounts'->0->>'amount')::numeric = 400 and jsonb_array_length(fin_pnl('2031-04-01', '2031-04-30')->'accounts') = 0, 'a job''s report has only what was charged to the job; another month has none of it');
    k := fin_ledger('2031-03-01', '2031-03-31', mat);
    perform t.ok(jsonb_array_length(k) = 1 and k->0->>'label' like 'Bill: Elliott Electric Supply P1%' and k->0->>'job' like 'J-%' and (k->0->>'ref')::uuid = b1, 'an account''s figure opens to the documents behind it');
    perform bill_undo(b1, true);
    perform t.ok(jsonb_array_length(fin_pnl('2031-03-01', '2031-03-31')->'accounts') = 2, 'a voided bill leaves the report');
    -- reconciling
    perform t.refused(format('select bank_reconcile(%L, %L, 0)', chk, '2031-03-31') || ' where (bank_reconcile(' || quote_literal(chk) || ', ''2031-03-31'', 0)->>''ok'')::boolean is null', 'an account needs an opening balance before it can be reconciled');
    perform bank_opening_set(chk, '2031-02-28', 5000);
    r := bank_reconcile(chk, '2031-03-31', 3900);
    perform t.ok(not (r->>'ok')::boolean and (r->>'computed')::numeric = 3988.25 and (r->>'difference')::numeric = -88.25 and (r->>'lines')::int = 3, 'a wrong ending balance is reported with the difference: 5,000 - 19 + 7.25 - 1,000 is 3,988.25');
    r := bank_reconcile(chk, '2031-03-31', 3988.25);
    perform t.ok((r->>'ok')::boolean and (bank_recon_get(chk)->'history'->0->>'balance')::numeric = 3988.25 and (bank_recon_get(chk)->>'balance')::numeric = 3988.25, 'with every line accounted for and the balance agreeing, the statement is reconciled');
    perform t.refused(format('select bank_opening_set(%L, %L, 1)', chk, '2031-01-31'), 'the opening balance is fixed once a statement has been reconciled from it');
    perform bank_import(chk, 'y.ofx', 'ofx', jsonb_build_array(jsonb_build_object('date', '2031-04-02', 'amount', -40, 'description', 'UNKNOWN', 'fit_id', 'P-F4')));
    r := bank_reconcile(chk, '2031-04-30', 3948.25);
    perform t.ok(not (r->>'ok')::boolean and (r->>'review')::int = 1 and (r->>'difference')::numeric = 0, 'a statement whose balance agrees still isn''t reconciled while a line is waiting for review');
    perform t.as_admin(); update fin_accounts set sys = null where company_id = co and sys = 'labor'; update time_entries set hourly_cost = hourly_cost where false; delete from fin_accounts where company_id = co and sys = 'job_other' and not exists (select 1 from job_costs where company_id = co and bill_line_id is null and kind = 'other');
    perform t.as_user(u_a); perform fin_pnl('2031-03-01', '2031-03-31'); perform t.as_admin();
    perform t.ok((select code = '5400' from fin_accounts where company_id = co and sys = 'labor') and (select count(*) = 1 from fin_accounts where company_id = co and sys = 'job_other'), 'a chart of accounts made before this gets the two accounts the system posts to, on the accounts it already has');
    perform t.as_user(u_p); perform t.ok(jsonb_array_length(fin_pnl('2031-03-01', '2031-03-31')->'accounts') = 2, 'a project manager can read the report');
    perform t.refused(format('select bank_reconcile(%L, %L, 1)', chk, '2031-04-30'), 'but not reconcile');
    perform t.as_user(u_b); perform t.ok(jsonb_array_length(fin_pnl('2020-01-01', '2035-12-31')->'accounts') = 0, 'another company''s report is its own');
    perform t.as_admin();
    raise exception 'undo';
  exception when others then if sqlerrm <> 'undo' then raise; end if; end;
  raise notice 'ALL CHECKS PASSED';
end $$;
