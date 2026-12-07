-- Post-work inspection: scheduled by an admin, signed off with photos by the person assigned, fee, and the payment gate.
do $$
declare u_o uuid; u_p uuid; u_l uuid; u_l2 uuid; u_m uuid; u_b uuid; co uuid; w work_orders; i1 uuid; i2 uuid; j jsonb; ph jsonb := '[{"thumb":"data:image/jpeg;base64,AAAA","path":null}]';
begin
  perform t.as_admin();
  select id into u_o from auth.users where email = 'owner@a.test'; select id into u_p from auth.users where email = 'pm@a.test'; select id into u_l from auth.users where email = 'lead1@crew.test';
  select id into u_l2 from auth.users where email = 'lead2@crew.test'; select id into u_m from auth.users where email = 'emp@a.test'; select id into u_b from auth.users where email = 'owner@b.test';
  select company_id into co from profiles where id = u_o;
  select w2.* into w from work_orders w2 join profiles p on p.crew_id = w2.crew_id where p.id = u_l and w2.status not in ('draft','void') order by w2.created_at limit 1;
  perform t.ok((select inspection_fee = 150 and not require_post_inspection from companies where id = co), 'the inspection fee starts at 150; requiring the inspection is a company choice');
  begin
    update work_orders set status = 'complete' where id = w.id; update companies set require_post_inspection = true where id = co;
    perform t.refused(format($q$update work_orders set status = 'invoiced' where id = %L$q$, w.id), 'with the rule on, a work order can''t be approved for payment before its post-work inspection');
    perform t.as_user(u_l);
    perform t.refused(format($q$select work_inspection_schedule(%L, %L, 'post', %L, now())$q$, w.job_id, w.id, u_l2), 'a crew lead can''t schedule an inspection');
    perform t.as_user(u_p);
    perform t.refused(format($q$select work_inspection_schedule(%L, null, 'post', %L, now())$q$, w.job_id, u_l2), 'a post-work inspection names its work order');
    perform t.refused(format($q$select work_inspection_schedule(%L, %L, 'post', %L, now())$q$, w.job_id, w.id, u_b), 'and is assigned to someone in the company');
    i1 := work_inspection_schedule(w.job_id, w.id, 'post', u_l2, now() + interval '1 day');
    i2 := work_inspection_schedule(w.job_id, null, 'pre', u_m, now() + interval '1 day');
    perform t.refused(format($q$select work_inspection_schedule(%L, %L, 'post', %L, now())$q$, w.job_id, w.id, u_m), 'one post-work inspection at a time per work order');
    j := work_inspection_list(null, w.id);
    perform t.ok(jsonb_array_length(j) = 1 and (j->0->>'fee')::numeric = 150 and j->0->>'who' = 'Lee Lead' and j->0->>'status' = 'scheduled' and j->0->>'work_order' like 'WO-%', 'the office sees it on the work order; a crew is paid the fee');
    perform t.ok((select (x->>'fee')::numeric = 0 from jsonb_array_elements(work_inspection_list(w.job_id)) x where x->>'kind' = 'pre'), 'an employee on the payroll is not paid a fee');
    perform t.as_user(u_l);
    perform t.ok(jsonb_array_length(work_inspection_list()) = 0, 'the crew whose work it is doesn''t see the inspection');
    perform t.refused(format($q$select work_inspection_done(%L, 'ok', %L)$q$, i1, ph), 'and can''t sign it off');
    perform t.as_user(u_l2);
    j := work_inspection_list();
    perform t.ok(jsonb_array_length(j) = 1 and (j->0->>'mine')::boolean and j->0->>'job' is not null, 'the person assigned sees it, with the job and address');
    perform t.refused(format($q$select work_inspection_done(%L, 'ok', '[]')$q$, i1), 'signing off takes at least one photo');
    perform work_inspection_done(i1, 'Walked every room. Complete.', ph);
    perform t.refused(format($q$select work_inspection_done(%L, 'again', %L)$q$, i1, ph), 'an inspection is signed off once');
    perform t.as_admin();
    perform t.ok((select status = 'done' and signed_name = 'Lee Lead' and signed_at is not null from work_inspections where id = i1)
      and (select count(*) = 2 from notifications where title like 'Ready to pay: %' and link = '/work-orders/' || w.id)
      and exists (select 1 from notifications where user_id = u_l2 and title like 'Post-work inspection: %'), 'signing off is recorded; the owner and PM are told it is ready to pay; the inspector had been told of the assignment');
    update work_orders set status = 'invoiced' where id = w.id;
    perform t.ok((select status = 'invoiced' from work_orders where id = w.id), 'after the sign-off the work order can be approved for payment');
    perform t.as_user(u_p); perform t.refused(format($q$select work_inspection_cancel(%L)$q$, i1), 'a signed-off inspection can''t be cancelled');
    perform work_inspection_cancel(i2);
    perform t.refused(format($q$select work_inspection_fee_paid(%L)$q$, i1), 'a PM doesn''t mark the fee paid');
    perform t.as_user(u_o); perform work_inspection_fee_paid(i1);
    perform t.refused(format($q$select work_inspection_fee_paid(%L)$q$, i1), 'a fee is paid once');
    perform t.as_user(u_b);
    perform t.ok(jsonb_array_length(work_inspection_list(w.job_id)) = 0, 'another company sees none of it');
    perform t.as_admin();
    raise exception 'undo';
  exception when others then if sqlerrm <> 'undo' then raise; end if; end;
  raise notice 'ALL CHECKS PASSED';
end $$;
