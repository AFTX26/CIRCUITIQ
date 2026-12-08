-- The sample data grows with the system. Loading it now also gives the sample crews a kind of work and a headcount
-- (so the schedule has colors and a manpower line), ties each house's trim-out after its rough-in, and puts a few
-- vendors, bills, a receipt and bank statement lines in the books: one bill paid by check, one paid in part, one
-- past due, and a statement with lines that match by themselves and one that needs a person. Removing the sample
-- data removes all of it. The original loader and remover are kept as they were and called from the new ones.
alter function public.demo_load() rename to _demo_load_base;
alter function public.demo_clear() rename to _demo_clear_base;
revoke execute on function public._demo_load_base(), public._demo_clear_base() from public, anon, authenticated;

create function public._demo_extras() returns void language plpgsql security definer set search_path = public as $$
declare co uuid := my_company(); d date := current_date; v_chk uuid; v_mat uuid; v_tools uuid; v_fuel uuid; v_rent uuid; e uuid; c uuid; q uuid; s uuid; b uuid; j uuid[]; r record; n int := 0; v_fresh boolean;
begin
  -- crews: what they do and how many people
  update crews k set specialty = case when k.name ilike '%trim%' then 'Trim-out' when k.status = 'onboarding' then 'Service' else 'Rough-in' end,
    headcount = case when k.name ilike '%trim%' then 2 when k.name ilike 'Rough Riders%' then 4 else 3 end
  where k.company_id = co and k.id in (select id from demo_rows where company_id = co and tbl = 'crews');
  -- each house: trim-out follows rough-in
  insert into wo_links (company_id, before_id, after_id, created_name)
  select co, a.id, t.id, 'Sample data' from work_orders a join work_orders t on t.job_id = a.job_id and t.phase = 'trim' and t.status <> 'void'
  where a.phase = 'rough' and a.status <> 'void' and a.company_id = co and a.job_id in (select id from demo_rows where company_id = co and tbl = 'jobs') on conflict do nothing;

  -- the books
  perform _fin_starter(co);
  select id into v_chk from fin_accounts where company_id = co and type = 'bank' and active order by code limit 1;
  select id into v_mat from fin_accounts where company_id = co and sys = 'materials';
  select id into v_tools from fin_accounts where company_id = co and code = '6100'; select id into v_fuel from fin_accounts where company_id = co and code = '6000'; select id into v_rent from fin_accounts where company_id = co and code = '5300';
  -- houses with crew work already approved, newest first, leaving out the first (finished) house so its numbers stay as they were
  select array_agg(x.id order by x.number desc) into j from (select jb.id, jb.number from jobs jb where jb.company_id = co and jb.id in (select id from demo_rows where company_id = co and tbl = 'jobs')
      and exists (select 1 from crew_invoices i join work_orders w on w.id = i.work_order_id where w.job_id = jb.id and i.status <> 'void')
      and jb.number > (select min(number) from jobs where company_id = co and id in (select id from demo_rows where company_id = co and tbl = 'jobs')) order by jb.number desc limit 3) x;
  if v_chk is null or v_mat is null or j is null then return; end if;
  insert into vendors (company_id, name, contact, phone, terms_days, default_account_id) values (co, 'Elliott Electric Supply', 'Counter sales', '(972) 555-0190', 30, v_mat) returning id into e; perform _demo_mark('vendors', e);
  insert into vendors (company_id, name, phone, terms_days, default_account_id) values (co, 'Crawford Electric Supply', '(214) 555-0164', 30, v_mat) returning id into c; perform _demo_mark('vendors', c);
  insert into vendors (company_id, name, terms_days, default_account_id) values (co, 'QuikTrip', 0, coalesce(v_fuel, v_mat)) returning id into q; perform _demo_mark('vendors', q);
  insert into vendors (company_id, name, phone, terms_days, default_account_id) values (co, 'Sunbelt Rentals', '(469) 555-0133', 15, coalesce(v_rent, v_mat)) returning id into s; perform _demo_mark('vendors', s);

  b := bill_save(jsonb_build_object('vendor_id', e, 'number', 'S-48213', 'bill_date', d - 40, 'notes', 'Sample bill: paid by check.', 'lines', jsonb_build_array(jsonb_build_object('account_id', v_mat, 'job_id', j[1], 'phase', 'rough', 'description', 'Wire, boxes and staples', 'amount', 486.40))));
  perform _demo_mark('bills', b); perform bill_pay(b, d - 12, v_chk, 'Check 2041');
  b := bill_save(jsonb_build_object('vendor_id', e, 'number', 'S-48977', 'bill_date', d - 24, 'notes', 'Sample bill: paid in part.', 'lines', jsonb_build_array(
    jsonb_build_object('account_id', v_mat, 'job_id', j[least(2, array_length(j, 1))], 'phase', 'rough', 'description', 'Wire and panel', 'amount', 615.75), jsonb_build_object('account_id', coalesce(v_tools, v_mat), 'description', 'Fish tape and drill bits', 'amount', 180.00))));
  perform _demo_mark('bills', b); perform bill_pay_part(b, d - 5, 300, v_chk, 'ACH');
  b := bill_save(jsonb_build_object('vendor_id', c, 'number', 'INV-7719', 'bill_date', d - 45, 'notes', 'Sample bill: past due.', 'lines', jsonb_build_array(jsonb_build_object('account_id', v_mat, 'job_id', j[least(3, array_length(j, 1))], 'phase', 'trim', 'description', 'Devices and plates', 'amount', 240.20))));
  perform _demo_mark('bills', b);
  b := bill_save(jsonb_build_object('vendor_id', s, 'number', 'R-20311', 'bill_date', d - 8, 'notes', 'Sample bill: not due yet.', 'lines', jsonb_build_array(jsonb_build_object('account_id', coalesce(v_rent, v_mat), 'job_id', j[1], 'phase', 'rough', 'description', 'Scissor lift, two days', 'amount', 385.00))));
  perform _demo_mark('bills', b);
  b := bill_save(jsonb_build_object('kind', 'receipt', 'vendor_id', q, 'bill_date', d - 3, 'paid_account_id', v_chk, 'notes', 'Sample receipt.', 'lines', jsonb_build_array(jsonb_build_object('account_id', coalesce(v_fuel, v_mat), 'description', 'Fuel', 'amount', 64.20))));
  perform _demo_mark('bills', b);

  -- a bank statement, only where the account has none of its own
  select not exists (select 1 from bank_txns where account_id = v_chk) and opening_date is null into v_fresh from fin_accounts where id = v_chk;
  if v_fresh then
    update fin_accounts set opening_balance = 25000, opening_date = d - 60 where id = v_chk; perform _demo_mark('fin_opening', v_chk);
    for r in select * from (values (d - 11, -486.40, 'CHECK 2041', '2041'), (d - 4, -300.00, 'ELLIOTT ELECTRIC ACH PMT', ''), (d - 3, -64.20, 'QT 4412 OUTSIDE', ''), (d - 2, -129.99, 'SOFTWARE SUBSCRIPTION', ''), (d - 1, -1500.00, 'TRANSFER TO SAVINGS', '')) x(dt, amt, descr, chk) loop
      n := n + 1;
      insert into bank_txns (company_id, account_id, txn_date, amount, description, check_no, fit_id) values (co, v_chk, r.dt, r.amt, r.descr, r.chk, 'SAMPLE-' || n) returning id into b; perform _demo_mark('bank_txns', b);
    end loop;
    for r in select i.paid_on, i.paid_amount, i.number from invoices i where i.company_id = co and i.status = 'paid' and i.paid_amount > 0 and i.paid_on is not null and i.job_id in (select id from demo_rows where company_id = co and tbl = 'jobs') order by i.paid_on desc limit 2 loop
      n := n + 1;
      insert into bank_txns (company_id, account_id, txn_date, amount, description, fit_id) values (co, v_chk, least(d, r.paid_on + 1), r.paid_amount, 'DEPOSIT', 'SAMPLE-' || n) returning id into b; perform _demo_mark('bank_txns', b);
    end loop;
    perform _bank_automatch(v_chk);
  end if;
end $$;

create function public.demo_load() returns jsonb language plpgsql security definer set search_path = public as $$
begin
  perform _demo_load_base();
  perform _demo_extras();
  delete from notifications where company_id = my_company() and created_at = now();
  return demo_status();
end $$;

create function public.demo_clear() returns jsonb language plpgsql security definer set search_path = public as $$
declare co uuid := my_company();
begin
  perform _need('owner');
  delete from bank_txns where company_id = co and id in (select id from demo_rows where company_id = co and tbl = 'bank_txns');
  update fin_accounts a set opening_balance = 0, opening_date = null where a.company_id = co and a.id in (select id from demo_rows where company_id = co and tbl = 'fin_opening')
    and not exists (select 1 from bank_txns t where t.account_id = a.id) and not exists (select 1 from bank_recons r where r.account_id = a.id);
  delete from bills where company_id = co and id in (select id from demo_rows where company_id = co and tbl = 'bills') and not exists (select 1 from bank_txns t where t.match_kind = 'bill' and t.match_id = bills.id);
  delete from vendors v where v.company_id = co and v.id in (select id from demo_rows where company_id = co and tbl = 'vendors') and not exists (select 1 from bills b where b.vendor_id = v.id);
  return _demo_clear_base();
end $$;

revoke execute on function public._demo_extras() from public, anon, authenticated;
revoke execute on function public.demo_load(), public.demo_clear() from public, anon;
grant execute on function public.demo_load(), public.demo_clear() to authenticated, service_role;
