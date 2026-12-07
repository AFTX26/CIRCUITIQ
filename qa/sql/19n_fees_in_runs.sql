-- Inspection fees are paid in payment runs, next to crew invoices.
do $$
declare u_o uuid; u_p uuid; u_l uuid; co uuid; crew uuid; w work_orders; i1 uuid; j jsonb; run uuid; base numeric; n0 int; chk uuid; t1 uuid;
begin
  perform t.as_admin();
  select id into u_o from auth.users where email = 'owner@a.test'; select id into u_p from auth.users where email = 'pm@a.test'; select id into u_l from auth.users where email = 'lead2@crew.test';
  select company_id, crew_id into co, crew from profiles where id = u_l;
  begin
    select * into w from work_orders where phase = 'rough' order by created_at limit 1;
    perform t.as_user(u_p); i1 := work_inspection_schedule(w.job_id, w.id, 'post', u_l, now());
    perform t.as_user(u_l); perform work_inspection_done(i1, '', '[{"thumb":"data:image/jpeg;base64,AAAA"}]');
    perform t.as_admin(); select coalesce(sum(amount), 0) into base from crew_invoices where company_id = co and status = 'confirmed' and payment_run_id is null and array_length(crew_compliance(crew_id), 1) is null;
    select count(*) into n0 from notifications where user_id = u_l;
    update crews set status = 'inactive' where id = crew;
    perform t.as_user(u_o); j := payment_run_create(current_date);
    perform t.ok((j->>'fees')::int = 0 and (j->>'held')::int >= 1, 'a fee walked by someone on a crew whose paperwork has lapsed is held back');
    perform t.as_admin(); update crews set status = 'active' where id = crew; delete from payment_runs where id = (j->>'run')::uuid; update crew_invoices set status = 'confirmed' where status = 'scheduled' and payment_run_id is null;
    perform t.as_user(u_o); j := payment_run_create(current_date); run := (j->>'run')::uuid;
    perform t.as_admin();
    perform t.ok((j->>'fees')::int = 1 and (select total from payment_runs where id = run) >= 150 and (select payment_run_id = run and fee_paid_at is null from work_inspections where id = i1), 'a signed-off fee goes into the payment run and its total');
    perform t.as_user(u_o);
    perform t.ok((select (x->>'run')::int = (select number from payment_runs where id = run) from jsonb_array_elements(work_inspection_fees()) x where x->>'id' = i1::text), 'the fee list says which run it is in');
    perform t.refused(format('select work_inspection_fee_paid(%L)', i1), 'a fee in a run is paid with the run, not by itself');
    select total into base from payment_runs where id = run;
    perform payment_run_remove_fee(i1); perform t.as_admin();
    perform t.ok((select total = base - 150 from payment_runs where id = run) and (select payment_run_id is null from work_inspections where id = i1), 'a fee can be taken out of an open run');
    perform t.as_user(u_l); perform t.refused(format('select payment_run_remove_fee(%L)', i1), 'a crew lead can''t change a run');
    perform t.as_admin(); update work_inspections set payment_run_id = run where id = i1; update payment_runs set total = base where id = run;
    perform t.as_user(u_o); perform payment_run_pay(run, 'ACH', 'B-1');
    perform t.as_admin();
    perform t.ok((select fee_paid_at is not null from work_inspections where id = i1) and (select status = 'paid' and total = base from payment_runs where id = run)
      and exists (select 1 from notifications where user_id = u_l and title = 'Paid: inspection fee'),
      'paying the run pays the fee and tells the inspector');
    perform t.as_user(u_o); perform t.refused(format('select payment_run_remove_fee(%L)', i1), 'a paid fee stays in its run');
    select id into chk from fin_accounts where company_id = co and code = '1000';
    if chk is null then perform fin_bills(); select id into chk from fin_accounts where company_id = co and code = '1000'; end if;
    perform bank_import(chk, 'x.ofx', 'ofx', jsonb_build_array(jsonb_build_object('date', to_char(current_date, 'YYYY-MM-DD'), 'amount', -150, 'description', 'ACH', 'fit_id', 'N1'), jsonb_build_object('date', to_char(current_date, 'YYYY-MM-DD'), 'amount', -base, 'description', 'ACH BATCH', 'fit_id', 'N2')));
    perform t.as_admin();
    perform t.ok(not exists (select 1 from bank_txns t, _bank_candidates(t) k where t.fit_id = 'N1' and k.kind = 'fee') and (select match_kind = 'run' and match_id = run from bank_txns where fit_id = 'N2'),
      'at the bank the run matches as one payment; the fee inside it isn''t offered by itself');
    perform t.ok((select sum(amount) = 0 from _gl_lines(co)), 'the ledger still balances');
    raise exception 'undo';
  exception when others then if sqlerrm <> 'undo' then raise; end if; end;
  raise notice 'ALL CHECKS PASSED';
end $$;
