-- The sample data includes the schedule's crew details, order of work, and books; removing it takes all of that out.
do $$
declare so uuid; co uuid; j jsonb; n int; chk uuid;
begin
  perform t.as_admin();
  select id into so from auth.users where email = 'sampleowner@sample.test'; select company_id into co from profiles where id = so;
  begin
    perform t.as_user(so); if (demo_status()->>'loaded')::boolean then perform demo_clear(); end if;
    perform demo_load();
    perform t.as_admin();
    perform t.ok((select count(*) >= 3 and bool_and(specialty <> '' and headcount >= 2) from crews where company_id = co and id in (select id from demo_rows where tbl = 'crews')) and (select count(distinct specialty) >= 2 from crews where company_id = co),
      'the sample crews have a kind of work and a headcount');
    perform t.ok((select count(*) > 0 from wo_links where company_id = co) and not exists (select 1 from wo_links l join work_orders a on a.id = l.before_id join work_orders b on b.id = l.after_id where l.company_id = co and (a.job_id <> b.job_id or a.phase <> 'rough' or b.phase <> 'trim')),
      'each sample house''s trim-out follows its rough-in');
    perform t.ok((select count(*) = 4 from vendors where company_id = co) and (select count(*) = 5 from bills where company_id = co) and (select count(*) = 1 from bills where company_id = co and status = 'open' and paid_amount = 300 and total = 795.75)
      and (select count(*) = 1 from bills where company_id = co and status = 'open' and due_date < current_date and paid_amount = 0) and (select count(*) = 1 from bills where company_id = co and kind = 'receipt' and status = 'paid')
      and (select count(*) >= 3 from job_costs where company_id = co and bill_line_id is not null), 'the books have vendors and bills: one paid, one paid in part, one past due, one not due, and a receipt; job lines show in job costs');
    select id into chk from fin_accounts where company_id = co and type = 'bank' order by code limit 1;
    perform t.ok((select count(*) >= 5 from bank_txns where account_id = chk) and (select count(*) = 3 from bank_txns where account_id = chk and amount < 0 and status = 'matched' and auto and match_kind in ('bill','bill_part'))
      and (select count(*) = 2 from bank_txns where account_id = chk and amount < 0 and status = 'review') and (select opening_balance = 25000 from fin_accounts where id = chk),
      'a sample statement: the check, the part payment and the receipt match by themselves, and two lines wait for a person');
    perform t.ok((select sum(amount) = 0 from _gl_lines(co)), 'the ledger balances with the sample books in it');
    perform t.as_user(so); j := fin_balance(current_date);
    perform t.ok((select (x->>'balance')::numeric = 1120.95 from jsonb_array_elements(j->'accounts') x where x->>'sys' = 'ap') and jsonb_array_length(j->'payable') = 3, 'three bills are owed on, for what is left on each');
    perform demo_clear();
    perform t.as_admin();
    perform t.ok((select count(*) = 0 from bills where company_id = co) and (select count(*) = 0 from vendors where company_id = co) and (select count(*) = 0 from bank_txns where company_id = co) and (select count(*) = 0 from bill_payments where company_id = co)
      and (select count(*) = 0 from wo_links where company_id = co) and (select count(*) = 0 from demo_rows where company_id = co) and (select opening_date is null and opening_balance = 0 from fin_accounts where id = chk)
      and (select count(*) = 0 from job_costs where company_id = co and bill_line_id is not null), 'removing the sample data takes the bills, vendors, statement lines, links and opening balance back out');
    perform t.as_user(so); perform demo_load(); perform t.as_admin();
    perform t.ok((select count(*) = 5 from bills where company_id = co), 'and it loads again cleanly');
    raise exception 'undo';
  exception when others then if sqlerrm <> 'undo' then raise; end if; end;
  raise notice 'ALL CHECKS PASSED';
end $$;
