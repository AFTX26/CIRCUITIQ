-- One statement line for several bills, several invoices, or part of an invoice.
do $$
declare u_a uuid; u_p uuid; co uuid; job uuid; chk uuid; mat uuid; v uuid; b1 uuid; b2 uuid; b3 uuid; t1 uuid; t2 uuid; t3 uuid; t4 uuid; n1 uuid; j jsonb; tot numeric;
begin
  perform t.as_admin();
  select id into u_a from auth.users where email = 'acct@a.test'; select id into u_p from auth.users where email = 'pm@a.test';
  select company_id into co from profiles where id = u_a; select id into job from jobs where company_id = co order by created_at limit 1;
  begin
    perform t.as_user(u_a); perform fin_bills();
    select id into chk from fin_accounts where company_id = co and code = '1000'; select id into mat from fin_accounts where company_id = co and sys = 'materials';
    insert into vendors (name) values ('Elliott Electric Supply') returning id into v;
    b1 := bill_save(jsonb_build_object('vendor_id', v, 'number', 'S1', 'bill_date', '2031-05-01', 'lines', jsonb_build_array(jsonb_build_object('account_id', mat, 'amount', 100))));
    b2 := bill_save(jsonb_build_object('vendor_id', v, 'number', 'S2', 'bill_date', '2031-05-02', 'lines', jsonb_build_array(jsonb_build_object('account_id', mat, 'amount', 250.5))));
    b3 := bill_save(jsonb_build_object('vendor_id', v, 'number', 'S3', 'bill_date', '2031-05-03', 'lines', jsonb_build_array(jsonb_build_object('account_id', mat, 'amount', 40))));
    perform bill_pay(b3, '2031-05-09', chk, 'Check 77');   -- already marked paid by hand
    perform t.as_admin();
    insert into invoices (company_id, job_id, number, title, issue_date, due_date, total, status) values (co, job, 9901, 'Split test', '2031-05-01', '2031-05-11', 1000, 'sent') returning id into n1;
    perform t.as_user(u_a);
    perform bank_import(chk, 'x.ofx', 'ofx', jsonb_build_array(jsonb_build_object('date', '2031-05-10', 'amount', -390.5, 'description', 'CHECK 77', 'fit_id', 'S-1', 'check_no', '77'),
      jsonb_build_object('date', '2031-05-12', 'amount', 400, 'description', 'DEPOSIT', 'fit_id', 'S-2'), jsonb_build_object('date', '2031-05-20', 'amount', 600, 'description', 'DEPOSIT', 'fit_id', 'S-3'), jsonb_build_object('date', '2031-05-21', 'amount', -350.5, 'description', 'X', 'fit_id', 'S-4')));
    perform t.as_admin(); select id into t1 from bank_txns where fit_id = 'S-1'; select id into t2 from bank_txns where fit_id = 'S-2'; select id into t3 from bank_txns where fit_id = 'S-3'; select id into t4 from bank_txns where fit_id = 'S-4';
    perform t.ok((select status = 'review' from bank_txns where id = t1), 'a check for three bills matches nothing by itself');
    perform t.as_user(u_a);
    j := bank_open_docs(t1);
    perform t.ok(jsonb_array_length(j) = 3 and (select count(*) = 1 from jsonb_array_elements(j) x where (x->>'paid')::boolean), 'the picker offers the bills to pay and the one paid by hand and not yet seen at the bank');
    perform t.refused(format('select bank_match_many(%L, %L)', t1, jsonb_build_array(jsonb_build_object('kind', 'bill', 'id', b1), jsonb_build_object('kind', 'bill', 'id', b2))), 'the parts have to add up to the line');
    perform t.refused(format('select bank_match_many(%L, %L)', t1, jsonb_build_array(jsonb_build_object('kind', 'invoice', 'id', n1))), 'money out can''t be matched to an invoice');
    perform t.as_user(u_p); perform t.refused(format('select bank_match_many(%L, %L)', t1, jsonb_build_array(jsonb_build_object('kind', 'bill', 'id', b1))), 'a project manager can''t match');
    perform t.as_user(u_a);
    perform bank_match_many(t1, jsonb_build_array(jsonb_build_object('kind', 'bill', 'id', b1), jsonb_build_object('kind', 'bill', 'id', b2), jsonb_build_object('kind', 'bill', 'id', b3)));
    perform t.as_admin();
    perform t.ok((select count(*) = 3 from bills where id in (b1, b2, b3) and status = 'paid') and (select paid_on = '2031-05-10' and paid_account_id = chk and paid_reference = 'Check 77' from bills where id = b1) and (select paid_on = '2031-05-09' from bills where id = b3)
      and (select status = 'matched' and match_kind = 'split' and match_label = '3 bills: Elliott Electric Supply S1, Elliott Electric Supply S2, Elliott Electric Supply S3' from bank_txns where id = t1),
      'one check pays three bills: the open ones are marked paid on the line''s date, the one already paid keeps its date');
    perform t.as_user(u_a);
    perform t.ok(jsonb_array_length(bank_get(chk)->'not_at_bank') = 0 and not exists (select 1 from jsonb_array_elements(bank_open_docs(t4)) x where x->>'id' in (b1::text, b2::text)), 'those bills are seen at the bank now and aren''t offered to another line');
    perform t.refused(format('select bank_match_many(%L, %L)', t4, jsonb_build_array(jsonb_build_object('kind', 'bill', 'id', b1), jsonb_build_object('kind', 'bill', 'id', b2))), 'a bill is matched to one line only');
    -- a customer pays an invoice in two parts
    perform t.refused(format('select bank_match_many(%L, %L)', t2, jsonb_build_array(jsonb_build_object('kind', 'invoice', 'id', n1, 'amount', 1400))), 'an invoice can''t take more than is left on it');
    perform bank_match_many(t2, jsonb_build_array(jsonb_build_object('kind', 'invoice', 'id', n1, 'amount', 400)));
    perform t.as_admin();
    perform t.ok((select status = 'sent' and paid_amount = 400 and paid_on = '2031-05-12' from invoices where id = n1) and (select match_label = 'Part of invoice INV-9901' from bank_txns where id = t2)
      and exists (select 1 from bank_txns t, _bank_candidates(t) k where t.id = t3 and k.kind = 'invoice' and k.id = n1), 'a part payment leaves the invoice open for the rest, and the rest is offered to the next deposit');
    perform t.as_user(u_a); perform bank_match(t3, 'invoice', n1);
    perform t.as_admin();
    perform t.ok((select status = 'paid' and paid_amount = 1000 and paid_on = '2031-05-20' from invoices where id = n1) and (select count(*) = 2 from bank_txn_parts where doc_id = n1), 'matching the rest pays the invoice off');
    perform t.ok((select sum(amount) = 0 from _gl_lines(co)) and (select coalesce(sum(l.amount), 0) = 0 from _gl_lines(co) l where l.account_id = (select id from fin_accounts where company_id = co and sys = 'clearing') and l.ref in (b1, b2, b3, n1, t1, t2, t3)),
      'the ledger balances and nothing from these is left in transit');
    perform t.as_user(u_a); perform bank_unmatch(t3);
    perform t.as_admin(); perform t.ok((select status = 'sent' and paid_amount = 400 from invoices where id = n1), 'undoing the second deposit puts the invoice back to its first part payment, not to zero');
    perform t.as_user(u_a); perform bank_unmatch(t1);
    perform t.as_admin();
    perform t.ok((select count(*) = 2 from bills where id in (b1, b2) and status = 'open' and paid_on is null) and (select status = 'paid' and paid_on = '2031-05-09' from bills where id = b3) and not exists (select 1 from bank_txn_parts where txn_id = t1)
      and (select status = 'review' and match_kind is null from bank_txns where id = t1), 'undoing the check reopens the bills it had paid and leaves the one paid by hand as it was');
    raise exception 'undo';
  exception when others then if sqlerrm <> 'undo' then raise; end if; end;
  raise notice 'ALL CHECKS PASSED';
end $$;
