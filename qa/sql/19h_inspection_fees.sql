-- Inspection fees: the office sees every fee owed and paid; others don't.
do $$
declare u_o uuid; u_p uuid; u_l uuid; u_s uuid; w work_orders; i1 uuid; j jsonb;
begin
  perform t.as_admin();
  select id into u_o from auth.users where email = 'owner@a.test'; select id into u_p from auth.users where email = 'pm@a.test'; select id into u_l from auth.users where email = 'lead2@crew.test'; select id into u_s from auth.users where email = 'sched@a.test';
  begin
    select * into w from work_orders where phase = 'rough' order by created_at limit 1;
    perform t.as_user(u_p); i1 := work_inspection_schedule(w.job_id, w.id, 'post', u_l, now());
    perform work_inspection_schedule(w.job_id, w.id, 'pre', u_p, now());   -- an employee: no fee, so not on the list
    j := work_inspection_fees();
    perform t.ok(jsonb_array_length(j) = 1 and (j->0->>'fee')::numeric = 150 and j->0->>'who' = 'Lee Lead' and j->0->>'crew' is not null and j->0->>'status' = 'scheduled' and j->0->>'fee_paid_at' is null and j->0->>'work_order' like 'WO-%',
      'the fee list shows each inspection that carries a fee, who walks it and for which crew');
    perform t.as_user(u_l); perform work_inspection_done(i1, '', '[{"thumb":"data:image/jpeg;base64,AAAA"}]');
    perform t.refused('select work_inspection_fees()', 'a crew lead can''t see the company''s fee list');
    perform t.as_user(u_s); perform t.refused('select work_inspection_fees()', 'nor can a scheduler');
    perform t.as_user(u_o); perform work_inspection_fee_paid(i1);
    perform t.ok((work_inspection_fees()->0->>'fee_paid_at') is not null and work_inspection_fees()->0->>'status' = 'done', 'once signed off the owner marks it paid, and the list shows it');
    perform t.as_admin();
    raise exception 'undo';
  exception when others then if sqlerrm <> 'undo' then raise; end if; end;
  raise notice 'ALL CHECKS PASSED';
end $$;
