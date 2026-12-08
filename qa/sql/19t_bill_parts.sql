-- Paying a bill in part: what is left, the ledger, what is owed on a date, and the bank statement.
do $$
declare u_a uuid; u_p uuid; co uuid; chk uuid; mat uuid; v uuid; b1 uuid; p1 uuid; p2 uuid; t1 uuid; t2 uuid; j jsonb; ap0 numeric; cl0 numeric;
begin
  perform t.as_admin();
  select id into u_a from auth.users where email = 'acct@a.test'; select id into u_p from auth.users where email = 'pm@a.test'; select company_id into co from profiles where id = u_a;
  begin
    perform t.as_user(u_a); j := fin_balance('2031-12-31');
    select coalesce(sum((x->>'balance')::numeric) filter (where x->>'sys' = 'ap'), 0), coalesce(sum((x->>'balance')::numeric) filter (where x->>'sys' = 'clearing'), 0) into ap0, cl0 from jsonb_array_elements(j->'accounts') x;
    select id into chk from fin_accounts where company_id = co and code = '1000'; select id into mat from fin_accounts where company_id = co and sys = 'materials';
    insert into vendors (name) values ('Elliott Electric Supply') returning id into v;
    b1 := bill_save(jsonb_build_object('vendor_id', v, 'number', 'PP1', 'bill_date', '2031-11-01', 'lines', jsonb_build_array(jsonb_build_object('account_id', mat, 'amount', 1000))));
    perform t.refused(format('select bill_pay_part(%L, %L, 1000, %L)', b1, '2031-11-05', chk), 'the whole amount is not a part payment');
    perform t.refused(format('select bill_pay_part(%L, %L, 0, %L)', b1, '2031-11-05', chk), 'nor is nothing');
    perform t.as_user(u_p); perform t.refused(format('select bill_pay_part(%L, %L, 300, %L)', b1, '2031-11-05', chk), 'a project manager can''t pay');
    perform t.as_user(u_a);
    p1 := bill_pay_part(b1, '2031-11-05', 300, chk, 'Check 501'); p2 := bill_pay_part(b1, '2031-11-12', 200, chk, 'Check 507');
    perform t.as_admin(); perform t.ok((select status = 'open' and paid_amount = 500 from bills where id = b1) and (select count(*) = 2 from bill_payments where bill_id = b1), 'two part payments leave the bill open with 500 paid');
    perform t.as_user(u_a);
    perform t.ok((select count(*) = 2 from bill_payments where bill_id = b1), 'accounting reads the payments');
    perform t.refused(format('select bill_pay_part(%L, %L, 500, %L)', b1, '2031-11-20', chk), 'a part can''t be all that is left');
    perform t.refused(format('select bill_undo(%L, true)', b1), 'a bill with part payments can''t be voided until they are taken back');
    j := fin_balance('2031-11-08');
    perform t.ok((select (x->>'open')::numeric = 700 from jsonb_array_elements(j->'payable') x where x->>'number' = 'PP1') and (select (x->>'balance')::numeric - ap0 = 700 from jsonb_array_elements(j->'accounts') x where x->>'sys' = 'ap')
      and (select (x->>'open')::numeric = 500 from jsonb_array_elements(fin_balance('2031-11-30')->'payable') x where x->>'number' = 'PP1'),
      'what is owed on a date is the bill less the part payments made by then: 700 after the first, 500 after the second');
    perform bank_import(chk, 'x.ofx', 'ofx', jsonb_build_array(jsonb_build_object('date', '2031-11-06', 'amount', -300, 'description', 'CHECK 501', 'fit_id', 'PP-1', 'check_no', '501'), jsonb_build_object('date', '2031-11-25', 'amount', -500, 'description', 'CHECK 515', 'fit_id', 'PP-2')));
    perform t.as_admin(); select id into t1 from bank_txns where fit_id = 'PP-1'; select id into t2 from bank_txns where fit_id = 'PP-2';
    perform t.ok((select status = 'matched' and match_kind = 'bill_part' and match_id = p1 and auto from bank_txns where id = t1), 'a part payment matches its own line on the statement by itself');
    perform t.ok((select count(*) = 1 from bank_txns x, _bank_candidates(x) k where x.id = t2 and k.kind = 'bill' and k.id = b1), 'the line for what is left is offered the bill');
    perform t.as_user(u_a);
    perform t.refused(format('select bill_part_undo(%L)', p1), 'a part payment matched at the bank can''t be taken back until the match is undone');
    perform bank_match(t2, 'bill', b1);
    perform t.as_admin();
    perform t.ok((select status = 'paid' and paid_amount = 1000 and paid_on = '2031-11-25' from bills where id = b1), 'matching the last 500 pays the bill off');
    perform t.ok((select sum(amount) = 0 from _gl_lines(co)) and (select sum(l.amount) = 1000 from _gl_lines(co) l join fin_accounts a on a.id = l.account_id where a.sys = 'ap' and l.ref = b1 and l.source = 'bill_paid')
      and (select count(*) = 3 from _gl_lines(co) l join fin_accounts a on a.id = l.account_id where a.sys = 'ap' and l.ref = b1 and l.source = 'bill_paid'), 'the ledger has the three payments on their own dates and still balances');
    perform t.as_user(u_a); j := fin_balance('2031-12-31');
    perform t.ok(coalesce((select (x->>'balance')::numeric from jsonb_array_elements(j->'accounts') x where x->>'sys' = 'ap'), 0) = ap0 and coalesce((select (x->>'balance')::numeric from jsonb_array_elements(j->'accounts') x where x->>'sys' = 'clearing'), 0) - cl0 = -200
      and not exists (select 1 from jsonb_array_elements(j->'payable') x where x->>'number' = 'PP1'), 'nothing is owed on it now, and the one payment not yet seen at the bank (200) is in transit');
    perform bank_unmatch(t2);
    perform t.as_admin(); perform t.ok((select status = 'open' and paid_amount = 500 from bills where id = b1), 'undoing that match reopens the bill with its part payments intact');
    perform t.as_user(u_a); perform bill_part_undo(p2);
    perform t.as_admin(); perform t.ok((select paid_amount = 300 from bills where id = b1) and (select count(*) = 1 from bill_payments where bill_id = b1), 'a part payment can be taken back');
    raise exception 'undo';
  exception when others then if sqlerrm <> 'undo' then raise; end if; end;
  raise notice 'ALL CHECKS PASSED';
end $$;
