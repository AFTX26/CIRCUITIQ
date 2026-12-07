-- Financials part 2: statement lines imported once, matched to bills, invoices and crew pay, or put to an account.
do $$
declare u_a uuid; u_p uuid; u_b uuid; co uuid; job uuid; j jsonb; chk uuid; card uuid; mat uuid; fuel uuid; draws uuid; v uuid; b1 uuid; b2 uuid; b3 uuid; r jsonb; t1 uuid; t2 uuid; t3 uuid; t4 uuid; t5 uuid; inv invoices; n numeric;
begin
  perform t.as_admin();
  select id into u_a from auth.users where email = 'acct@a.test'; select id into u_p from auth.users where email = 'pm@a.test'; select id into u_b from auth.users where email = 'owner@b.test';
  select company_id into co from profiles where id = u_a; select id into job from jobs where company_id = co order by created_at limit 1;
  begin
    perform t.as_user(u_a); j := fin_bills();
    select (x->>'id')::uuid into chk from jsonb_array_elements(j->'accounts') x where x->>'code' = '1000'; select (x->>'id')::uuid into card from jsonb_array_elements(j->'accounts') x where x->>'code' = '2100';
    select (x->>'id')::uuid into mat from jsonb_array_elements(j->'accounts') x where x->>'code' = '5000'; select (x->>'id')::uuid into fuel from jsonb_array_elements(j->'accounts') x where x->>'code' = '6000';
    select (x->>'id')::uuid into draws from jsonb_array_elements(j->'accounts') x where x->>'code' = '3100';
    insert into vendors (name, default_account_id) values ('Elliott Electric Supply', mat) returning id into v;
    b1 := bill_save(jsonb_build_object('vendor_id', v, 'number', 'A1', 'bill_date', '2026-11-20', 'lines', jsonb_build_array(jsonb_build_object('account_id', mat, 'job_id', job, 'amount', 500))));
    perform bill_pay(b1, '2026-12-01', chk, 'Check 1042');                                                                                    -- paid in the books already
    b2 := bill_save(jsonb_build_object('vendor_id', v, 'number', 'A2', 'bill_date', '2026-11-25', 'lines', jsonb_build_array(jsonb_build_object('account_id', mat, 'amount', 310.55))));   -- still open
    b3 := bill_save(jsonb_build_object('vendor_id', v, 'number', 'A3', 'bill_date', '2026-11-10', 'lines', jsonb_build_array(jsonb_build_object('account_id', mat, 'amount', 75))));
    perform bill_pay(b3, '2026-11-12', chk, '');                                                                                              -- paid, and never shows at the bank below
    perform t.refused(format($q$select bank_import(%L, 'x.csv', 'csv', %L)$q$, mat, '[{"date":"2026-12-02","amount":-5,"fit_id":"a"}]'), 'a statement goes to a bank account or card');
    perform t.refused(format($q$select bank_import(%L, 'x.csv', 'csv', %L)$q$, chk, '[{"date":"12/02/2026","amount":-5,"fit_id":"a"}]'), 'lines need a real date');
    r := bank_import(chk, 'dec.ofx', 'ofx', jsonb_build_array(
      jsonb_build_object('date', '2026-12-02', 'amount', -500, 'description', 'CHECK 1042', 'check_no', '1042', 'fit_id', 'F1'),
      jsonb_build_object('date', '2026-12-03', 'amount', -310.55, 'description', 'ELLIOTT ELECTRIC', 'fit_id', 'F2'),
      jsonb_build_object('date', '2026-12-03', 'amount', -64.2, 'description', 'QT 4412 FUEL', 'fit_id', 'F3'),
      jsonb_build_object('date', '2026-12-04', 'amount', -2000, 'description', 'TRANSFER TO OWNER', 'fit_id', 'F4'),
      jsonb_build_object('date', '2026-12-05', 'amount', 12.5, 'description', 'INTEREST', 'fit_id', 'F5')));
    perform t.ok((r->>'added')::int = 5 and (r->>'matched')::int = 1 and (r->>'skipped')::int = 0, 'five lines come in; the one check already recorded as paid matches by itself');
    r := bank_import(chk, 'dec-again.ofx', 'ofx', jsonb_build_array(jsonb_build_object('date', '2026-12-02', 'amount', -500, 'description', 'CHECK 1042', 'fit_id', 'F1'), jsonb_build_object('date', '2026-12-06', 'amount', -9, 'description', 'SERVICE FEE', 'fit_id', 'F6')));
    perform t.ok((r->>'added')::int = 1 and (r->>'skipped')::int = 1, 'importing an overlapping statement adds only the new line');
    perform t.as_admin();
    select id into t1 from bank_txns where fit_id = 'F1'; select id into t2 from bank_txns where fit_id = 'F2'; select id into t3 from bank_txns where fit_id = 'F3'; select id into t4 from bank_txns where fit_id = 'F4'; select id into t5 from bank_txns where fit_id = 'F5';
    perform t.ok((select status = 'matched' and auto and match_kind = 'bill' and match_id = b1 and match_label like 'Bill: Elliott%' from bank_txns where id = t1) and (select status = 'review' from bank_txns where id = t2), 'the open bill of the same amount is only suggested, not matched');
    perform t.as_user(u_a);
    j := bank_get(chk);
    perform t.ok(jsonb_array_length(j->'txns') = 6 and (select jsonb_array_length(x->'candidates') = 1 and x->'candidates'->0->>'label' like 'Bill: Elliott Electric Supply A2' and not (x->'candidates'->0->>'paid')::boolean from jsonb_array_elements(j->'txns') x where x->>'id' = t2::text)
      and (select (x->>'review')::int = 5 from jsonb_array_elements(j->'accounts') x where x->>'id' = chk::text)
      and jsonb_array_length(j->'not_at_bank') = 1 and j->'not_at_bank'->0->>'label' = 'Elliott Electric Supply A3', 'the screen gets each line with what it could be, and the bill paid in the books that never reached the bank');
    perform t.refused(format('select bank_match(%L, %L, %L)', t3, 'bill', b2), 'a line can''t be matched to something of a different amount');
    perform bank_match(t2, 'bill', b2);
    perform t.refused(format('select bank_match(%L, %L, %L)', t3, 'bill', b2), 'or to something another line already has');
    perform bank_categorize(t3, jsonb_build_object('account_id', fuel, 'vendor_name', 'QuikTrip', 'job_id', job, 'phase', 'rough', 'note', 'Fuel for the Sage Meadow run'));
    perform t.refused(format($q$select bank_categorize(%L, %L)$q$, t4, jsonb_build_object('account_id', chk)), 'a line can''t be put to its own account');
    perform bank_categorize(t4, jsonb_build_object('account_id', draws)); perform bank_categorize(t5, jsonb_build_object('account_id', (select id from fin_accounts where company_id = co and code = '4900')));
    perform t.as_admin();
    perform t.ok((select status = 'paid' and paid_on = '2026-12-03' and paid_account_id = chk from bills where id = b2) and (select paid_doc from bank_txns where id = t2)
      and (select b.kind = 'receipt' and b.total = 64.20 and b.status = 'paid' and v2.name = 'QuikTrip' from bills b join vendors v2 on v2.id = b.vendor_id where b.id = (select match_id from bank_txns where id = t3))
      and exists (select 1 from job_costs where job_id = job and amount = 64.20 and vendor = 'QuikTrip')
      and (select match_kind = 'category' and category_account_id = draws and match_id is null from bank_txns where id = t4),
      'matching the open bill pays it on the bank''s date; the fuel line becomes a receipt on the job with a new vendor; the owner draw goes straight to its account');
    perform t.as_user(u_a);
    perform bank_unmatch(t2); perform bank_unmatch(t3); perform bank_unmatch(t5, true);
    perform t.as_admin();
    perform t.ok((select status = 'open' and paid_on is null from bills where id = b2) and (select count(*) = 1 from bills where kind = 'receipt' and status = 'void' and total = 64.20) and not exists (select 1 from job_costs where amount = 64.20 and vendor = 'QuikTrip')
      and (select status = 'ignored' from bank_txns where id = t5) and (select status = 'review' and match_kind is null from bank_txns where id = t2), 'taking a match back reopens the bill it paid and voids the receipt it made; a line can be set aside');
    -- money in: a customer's invoice
    select * into inv from invoices where company_id = co and status = 'sent' order by created_at limit 1;
    if inv.id is null then update invoices set status = 'sent', paid_amount = 0, paid_on = null where id = (select id from invoices where company_id = co and total > 0 order by created_at limit 1) returning * into inv; end if;
    perform t.as_user(u_a);
    perform bank_import(chk, 'dep.csv', 'csv', jsonb_build_array(jsonb_build_object('date', '2026-12-08', 'amount', inv.total - inv.paid_amount, 'description', 'DEPOSIT', 'fit_id', 'D1')));
    perform t.as_admin(); select id into t5 from bank_txns where fit_id = 'D1' and company_id = co; perform t.as_user(u_a);
    perform t.ok((select x->'candidates'->0->>'kind' = 'invoice' from jsonb_array_elements(bank_get(chk)->'txns') x where x->>'id' = t5::text), 'a deposit the size of an unpaid invoice is offered as that invoice');
    perform bank_match(t5, 'invoice', inv.id);
    perform t.as_admin(); perform t.ok((select status = 'paid' and paid_amount = total and paid_on = '2026-12-08' from invoices where id = inv.id), 'matching it marks the invoice paid on the deposit''s date');
    perform t.as_user(u_p); perform t.ok(jsonb_array_length(bank_get(chk)->'txns') = 7 and not (bank_get(chk)->>'can_write')::boolean, 'a project manager can read the bank lines');
    perform t.refused(format('select bank_unmatch(%L)', t5), 'but not change them');
    perform t.as_user(u_b); perform t.ok(jsonb_array_length(bank_get()->'txns') = 0, 'another company sees none of it');
    perform t.as_admin();
    raise exception 'undo';
  exception when others then if sqlerrm <> 'undo' then raise; end if; end;
  raise notice 'ALL CHECKS PASSED';
end $$;
