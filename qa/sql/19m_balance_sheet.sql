-- Financials part 4: the general ledger balances, agrees with the profit and loss, and makes the balance sheet.
do $$
declare u_a uuid; u_s uuid; u_b uuid; co uuid; job uuid; j jsonb; mat uuid; trk uuid; chk uuid; v uuid; b1 uuid; b2 uuid; t1 uuid; a numeric; l numeric; e numeric; k jsonb;
begin
  perform t.as_admin();
  select id into u_a from auth.users where email = 'acct@a.test'; select id into u_s from auth.users where email = 'sched@a.test'; select id into u_b from auth.users where email = 'owner@b.test';
  select company_id into co from profiles where id = u_a; select id into job from jobs where company_id = co order by created_at limit 1;
  begin
    perform t.as_user(u_s); perform t.refused($q$select fin_balance('2035-12-31')$q$, 'a scheduler can''t open the balance sheet');
    perform t.as_user(u_a); j := fin_balance('2035-12-31');
    perform t.as_admin();
    perform t.ok((select sum(amount) = 0 and count(*) > 0 from _gl_lines(co)) and not exists (select 1 from _gl_lines(co) where account_id is null)
      and not exists (select 1 from (select ref, source, sum(amount) s from _gl_lines(co) group by 1, 2) x where s <> 0), 'every document posts both ways, so the ledger adds to zero, document by document');
    perform t.ok(not exists (select 1 from (select l.account_id, sum(case a.type when 'income' then -l.amount else l.amount end) g from _gl_lines(co) l join fin_accounts a on a.id = l.account_id where a.type in ('income','cogs','expense') group by 1) g
        full join (select account_id, sum(amount) p from _pnl_lines(co) group by 1) p using (account_id) where g.g is distinct from p.p), 'the ledger''s income and costs are the profit and loss, account by account');
    select coalesce(sum((x->>'balance')::numeric) filter (where x->>'type' in ('bank','asset')), 0), coalesce(sum((x->>'balance')::numeric) filter (where x->>'type' in ('credit_card','liability')), 0), coalesce(sum((x->>'balance')::numeric) filter (where x->>'type' = 'equity'), 0)
      into a, l, e from jsonb_array_elements(j->'accounts') x;
    perform t.ok(a = l + e + (j->>'net_income')::numeric + (j->>'prior_earnings')::numeric and a <> 0, 'assets equal liabilities plus equity');
    perform t.ok((select (x->>'balance')::numeric from jsonb_array_elements(j->'accounts') x where x->>'sys' = 'ar') = (select sum(total - paid_amount) from invoices where company_id = co and status in ('sent','paid'))
      and (select coalesce(sum((x->>'open')::numeric), 0) from jsonb_array_elements(j->'receivable') x) = (select sum(total - paid_amount) from invoices where company_id = co and status in ('sent','paid'))
      and coalesce((select (x->>'balance')::numeric from jsonb_array_elements(j->'accounts') x where x->>'sys' = 'crew_pay'), 0) = (select coalesce(sum(amount), 0) from crew_invoices where company_id = co and status not in ('void','paid')) + (select coalesce(sum(fee), 0) from work_inspections where company_id = co and status = 'done' and fee_paid_at is null),
      'receivables are the invoices not yet collected, listed one by one; crew pay owed is the approved work and fees not yet paid');
    perform t.as_user(u_a);
    select id into mat from fin_accounts where company_id = co and sys = 'materials'; select id into trk from fin_accounts where company_id = co and code = '1500'; select id into chk from fin_accounts where company_id = co and code = '1000';
    insert into vendors (name) values ('Elliott Electric Supply') returning id into v;
    b1 := bill_save(jsonb_build_object('vendor_id', v, 'number', 'B1', 'bill_date', '2031-03-10', 'lines', jsonb_build_array(jsonb_build_object('account_id', mat, 'job_id', job, 'amount', 400))));
    b2 := bill_save(jsonb_build_object('vendor_id', v, 'number', 'B2', 'bill_date', '2031-03-11', 'lines', jsonb_build_array(jsonb_build_object('account_id', trk, 'amount', 2500))));   -- a trailer: an asset, not a cost
    perform bill_pay(b1, '2031-03-20', chk, 'Check 9');
    perform bank_opening_set(chk, '2031-02-28', 5000);
    k := fin_balance('2031-03-31');
    perform t.ok((select (x->>'balance')::numeric = 5000 from jsonb_array_elements(k->'accounts') x where x->>'code' = '1000') and (select (x->>'balance')::numeric = 5000 from jsonb_array_elements(k->'accounts') x where x->>'sys' = 'opening')
      and (select (x->>'balance')::numeric - (select (y->>'balance')::numeric from jsonb_array_elements(j->'accounts') y where y->>'sys' = 'clearing') = -400 from jsonb_array_elements(k->'accounts') x where x->>'sys' = 'clearing')
      and (select (x->>'balance')::numeric = 2500 from jsonb_array_elements(k->'accounts') x where x->>'sys' = 'ap') and (select (x->>'balance')::numeric = 2500 from jsonb_array_elements(k->'accounts') x where x->>'code' = '1500')
      and jsonb_array_length(k->'payable') = 1 and k->'payable'->0->>'number' = 'B2' and jsonb_array_length(fin_balance('2031-03-15')->'payable') = 2,
      'a check written but not yet at the bank is a payment in transit; an unpaid bill for equipment is an asset and a payable; a bill paid later was still owed on an earlier date');
    perform bank_import(chk, 'x.ofx', 'ofx', jsonb_build_array(jsonb_build_object('date', '2031-03-22', 'amount', -400, 'description', 'CHECK 9', 'fit_id', 'G1', 'check_no', '9'), jsonb_build_object('date', '2031-03-25', 'amount', -75, 'description', 'MYSTERY', 'fit_id', 'G2'),
      jsonb_build_object('date', '2031-02-10', 'amount', -999, 'description', 'BEFORE OPENING', 'fit_id', 'G0')));
    k := fin_balance('2031-03-31');
    perform t.ok((select (x->>'balance')::numeric = 4525 from jsonb_array_elements(k->'accounts') x where x->>'code' = '1000') and (bank_recon_get(chk)->>'balance')::numeric = 4525
      and (select (x->>'balance')::numeric = (select (y->>'balance')::numeric from jsonb_array_elements(j->'accounts') y where y->>'sys' = 'clearing') from jsonb_array_elements(k->'accounts') x where x->>'sys' = 'clearing')
      and (select (x->>'balance')::numeric - coalesce((select (y->>'balance')::numeric from jsonb_array_elements(j->'accounts') y where y->>'sys' = 'suspense'), 0) = 75 from jsonb_array_elements(k->'accounts') x where x->>'sys' = 'suspense'),
      'when the check clears and matches, it leaves payments in transit; a line nobody has explained sits in Not yet explained; the bank balance is the reconciliation''s');
    select coalesce(sum((x->>'balance')::numeric) filter (where x->>'type' in ('bank','asset')), 0), coalesce(sum((x->>'balance')::numeric) filter (where x->>'type' in ('credit_card','liability')), 0), coalesce(sum((x->>'balance')::numeric) filter (where x->>'type' = 'equity'), 0)
      into a, l, e from jsonb_array_elements(k->'accounts') x;
    perform t.ok(a = l + e + (k->>'net_income')::numeric + (k->>'prior_earnings')::numeric and (k->>'net_income')::numeric = -400, 'it still balances, and this year''s result is separate from earlier years''');
    k := fin_gl('2031-03-31', chk);
    perform t.ok((k->>'count')::int = 3 and k->'lines'->0->>'label' = 'Bank: MYSTERY' and (k->'lines'->0->>'amount')::numeric = -75, 'an account opens to its lines');
    perform t.as_admin(); select id into t1 from bank_txns where fit_id = 'G2'; perform t.as_user(u_a);
    perform t.refused(format('select bank_categorize(%L, %L)', t1, jsonb_build_object('account_id', (select id from fin_accounts where company_id = co and sys = 'clearing'))), 'a statement line can''t be put straight to an account the system keeps');
    perform bank_categorize(t1, jsonb_build_object('account_id', (select id from fin_accounts where company_id = co and sys = 'payroll')));
    perform t.ok((select (x->>'balance')::numeric from jsonb_array_elements(fin_balance('2031-03-31')->'accounts') x where x->>'sys' = 'payroll') = (select (x->>'balance')::numeric - 75 from jsonb_array_elements(j->'accounts') x where x->>'sys' = 'payroll')
      and jsonb_array_length(fin_pnl('2031-03-01', '2031-03-31')->'accounts') = 1, 'payroll paid from the bank goes against payroll clearing, so the hours are not counted as a cost twice');
    perform t.as_user(u_b); perform t.ok((select coalesce(sum(abs((x->>'balance')::numeric)), 0) = 0 from jsonb_array_elements(fin_balance('2035-12-31')->'accounts') x), 'another company''s balance sheet is its own');
    perform t.as_admin();
    raise exception 'undo';
  exception when others then if sqlerrm <> 'undo' then raise; end if; end;
  raise notice 'ALL CHECKS PASSED';
end $$;
