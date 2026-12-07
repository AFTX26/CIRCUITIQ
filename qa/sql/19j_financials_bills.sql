-- Financials part 1: chart of accounts, vendors, bills and receipts split across accounts and jobs, paying them.
do $$
declare u_o uuid; u_a uuid; u_p uuid; u_s uuid; u_b uuid; co uuid; job uuid; j jsonb; v uuid; mat uuid; fuel uuid; chk uuid; ap uuid; b1 uuid; r1 uuid; n numeric;
begin
  perform t.as_admin();
  select id into u_o from auth.users where email = 'owner@a.test'; select id into u_a from auth.users where email = 'acct@a.test'; select id into u_p from auth.users where email = 'pm@a.test';
  select id into u_s from auth.users where email = 'sched@a.test'; select id into u_b from auth.users where email = 'owner@b.test';
  select company_id into co from profiles where id = u_o; select id into job from jobs where company_id = co order by created_at limit 1;
  begin
    perform t.as_user(u_s); perform t.refused('select fin_bills()', 'a scheduler can''t open the books');
    perform t.as_user(u_a);
    j := fin_bills();
    perform t.ok((j->>'can_write')::boolean and jsonb_array_length(j->'accounts') = 31 and jsonb_array_length(fin_bills()->'accounts') = 31 and jsonb_array_length(j->'bills') = 0
      and (select count(*) = 2 from jsonb_array_elements(j->'accounts') x where x->>'type' = 'bank'), 'opening the books gives a standard chart of accounts, once');
    select (x->>'id')::uuid into mat from jsonb_array_elements(j->'accounts') x where x->>'sys' = 'materials'; select (x->>'id')::uuid into fuel from jsonb_array_elements(j->'accounts') x where x->>'code' = '6000';
    select (x->>'id')::uuid into chk from jsonb_array_elements(j->'accounts') x where x->>'code' = '1000'; select (x->>'id')::uuid into ap from jsonb_array_elements(j->'accounts') x where x->>'sys' = 'ap';
    insert into vendors (name, terms_days, default_account_id) values ('Elliott Electric Supply', 15, mat) returning id into v;
    select coalesce(sum(amount), 0) into n from job_costs where job_id = job;
    b1 := bill_save(jsonb_build_object('vendor_id', v, 'number', 'INV-7781', 'bill_date', '2026-12-01', 'file_path', co || '/bills/2026/x.pdf', 'file_name', 'x.pdf', 'lines', jsonb_build_array(
      jsonb_build_object('account_id', mat, 'job_id', job, 'phase', 'rough', 'description', 'Wire and boxes', 'amount', 812.4), jsonb_build_object('account_id', fuel, 'amount', 60))));
    perform t.as_admin();
    perform t.ok((select total = 872.40 and status = 'open' and due_date = '2026-12-16' and kind = 'bill' and created_name <> '' from bills where id = b1)
      and (select count(*) = 1 and min(amount) = 812.40 and min(kind) = 'material' and min(vendor) = 'Elliott Electric Supply' and min(phase) = 'rough' and min(cost_date) = '2026-12-01' from job_costs where job_id = job and bill_line_id is not null)
      and (select sum(amount) = n + 812.40 from job_costs where job_id = job), 'a bill is split across accounts; the line given to a job is a material cost on that job, dated the bill''s date; due by the vendor''s terms');
    perform t.as_user(u_a);
    perform t.refused(format($q$select bill_save(%L)$q$, jsonb_build_object('vendor_id', v, 'bill_date', '2026-12-01', 'lines', '[]'::jsonb)), 'a bill needs a line');
    perform t.refused(format($q$select bill_save(%L)$q$, jsonb_build_object('vendor_id', v, 'bill_date', '2026-12-01', 'lines', jsonb_build_array(jsonb_build_object('account_id', ap, 'amount', 5)))), 'a line goes to a cost or expense account, not accounts payable');
    perform t.refused(format($q$select bill_save(%L)$q$, jsonb_build_object('vendor_id', v, 'kind', 'receipt', 'bill_date', '2026-12-02', 'lines', jsonb_build_array(jsonb_build_object('account_id', fuel, 'amount', 5)))), 'a receipt says what paid for it');
    r1 := bill_save(jsonb_build_object('vendor_id', v, 'kind', 'receipt', 'bill_date', '2026-12-02', 'paid_account_id', chk, 'lines', jsonb_build_array(jsonb_build_object('account_id', fuel, 'amount', 48.11))));
    perform bill_save(jsonb_build_object('id', b1, 'vendor_id', v, 'number', 'INV-7781', 'bill_date', '2026-12-01', 'lines', jsonb_build_array(jsonb_build_object('account_id', mat, 'job_id', job, 'phase', 'trim', 'amount', 900))));
    perform t.as_admin();
    perform t.ok((select status = 'paid' and paid_on = '2026-12-02' and paid_account_id = chk and due_date is null from bills where id = r1) and (select total = 900 and file_name = 'x.pdf' from bills where id = b1)
      and (select count(*) = 1 and min(amount) = 900 and min(phase) = 'trim' from job_costs where job_id = job and bill_line_id is not null), 'a receipt is paid on its own date; editing a bill replaces its lines and the job cost follows');
    perform t.as_user(u_p); perform t.ok(jsonb_array_length(fin_bills()->'bills') = 2 and not (fin_bills()->>'can_write')::boolean, 'a project manager can read the books');
    perform t.refused(format('select bill_pay(%L, %L, %L)', b1, '2026-12-05', chk), 'but not pay a bill');
    perform t.refused(format($q$insert into vendors (name) values ('X')$q$), 'or add a vendor');
    perform t.as_user(u_a);
    perform t.refused(format('select bill_pay(%L, %L, %L)', b1, '2026-12-05', mat), 'a bill is paid from a bank account or card');
    perform bill_pay(b1, '2026-12-05', chk, 'Check 1042');
    perform t.refused(format('select bill_pay(%L, %L, %L)', b1, '2026-12-06', chk), 'a bill is paid once');
    perform t.refused(format($q$select bill_save(%L)$q$, jsonb_build_object('id', b1, 'vendor_id', v, 'bill_date', '2026-12-01', 'lines', jsonb_build_array(jsonb_build_object('account_id', mat, 'amount', 1)))), 'a paid bill''s total can''t change');
    perform bill_undo(b1, false); perform bill_pay(b1, '2026-12-06', chk);
    perform bill_undo(b1, true);
    perform t.as_admin();
    perform t.ok((select status = 'void' and paid_on is null from bills where id = b1) and not exists (select 1 from job_costs where job_id = job and bill_line_id is not null) and (select sum(amount) = n from job_costs where job_id = job),
      'a payment can be undone, and voiding a bill takes its cost back off the job');
    perform t.as_user(u_b); perform t.ok(jsonb_array_length(fin_bills()->'bills') = 0 and jsonb_array_length(fin_bills()->'vendors') = 0, 'another company has its own books');
    perform t.as_admin();
    raise exception 'undo';
  exception when others then if sqlerrm <> 'undo' then raise; end if; end;
  raise notice 'ALL CHECKS PASSED';
end $$;
