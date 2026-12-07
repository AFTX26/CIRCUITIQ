-- Takeoff extras: a detail at another scale, suggestions that don't count until accepted, and inspection fees in 1099 totals.
do $$
declare u_o uuid; u_e uuid; u_l uuid; u_l2 uuid; co uuid; lead uuid; path text; sh uuid; runs uuid; rec uuid; j jsonb; ids uuid[]; w work_orders; i1 uuid; before numeric;
begin
  perform t.as_admin();
  select id into u_o from auth.users where email = 'owner@a.test'; select id into u_e from auth.users where email = 'est@a.test'; select id into u_l from auth.users where email = 'lead1@crew.test'; select id into u_l2 from auth.users where email = 'lead2@crew.test';
  select company_id into co from profiles where id = u_e;
  begin
    perform t.as_user(u_e);
    insert into leads (title, stage_id) values ('4 Wren Way', (select id from lead_stages where company_id = co and not is_won and not is_lost order by position limit 1)) returning id into lead;
    path := co || '/leads/' || lead || '/p.pdf'; insert into lead_files (lead_id, kind, name, path) values (lead, 'plan', 'p.pdf', path);
    j := takeoff_load(lead);
    select (x->>'id')::uuid into runs from jsonb_array_elements(j->'items') x where x->>'name' = 'Service and feeder conduit'; select (x->>'id')::uuid into rec from jsonb_array_elements(j->'items') x where x->>'name' = 'Receptacles';
    sh := takeoff_sheet_save(lead, jsonb_build_object('file_path', path, 'page', 1, 'scale', 1.0 / 18, 'scale_label', '1/4"'));
    perform takeoff_sheet_save(lead, jsonb_build_object('file_path', path, 'page', 1, 'zones', jsonb_build_array(jsonb_build_object('x', 1000, 'y', 1000, 'w', 500, 'h', 500, 'scale', 1.0 / 36, 'label', '1/2" = 1''-0"'))));
    perform t.refused(format($q$select takeoff_sheet_save(%L, %L)$q$, lead, jsonb_build_object('file_path', path, 'page', 1, 'zones', '[{"x":1}]'::jsonb)), 'a detail box needs its corners and a scale');
    perform takeoff_mark_save(jsonb_build_object('sheet_id', sh, 'item_id', runs, 'points', '[[0,0],[720,0]]'::jsonb));          -- 40 ft at the sheet's scale
    perform takeoff_mark_save(jsonb_build_object('sheet_id', sh, 'item_id', runs, 'points', '[[1100,1100],[1820,1100]]'::jsonb));  -- starts in the detail: 20 ft
    perform t.as_admin();
    perform t.ok((select tt.qty = 63 from _takeoff_totals(lead) tt where tt.item_id = runs) and (select jsonb_array_length(zones) = 1 and round(scale, 6) = 0.055556 from takeoff_sheets where id = sh),
      'a run that starts inside a detail box measures at the detail''s scale: 40 ft + 20 ft, plus 5% waste, is 63');
    perform t.as_user(u_e);
    perform takeoff_mark_save(jsonb_build_object('sheet_id', sh, 'item_id', rec, 'points', '[[10,10]]'::jsonb));
    j := takeoff_suggest(sh, rec, '[{"x":50.123,"y":60,"score":0.91},{"x":70,"y":80,"score":0.62},{"x":90,"y":95,"score":1.4}]');
    select array_agg((x->>'id')::uuid) into ids from jsonb_array_elements(j) x;
    perform t.ok(jsonb_array_length(j) = 3 and j->0->>'status' = 'suggested' and (j->0->'points'->0->>0)::numeric = 50.12 and (j->2->>'confidence')::numeric = 1
      and (select count(*) = 3 from jsonb_array_elements(takeoff_load(lead)->'marks') x where x->>'status' = 'suggested'), 'what find-all-like-this finds is saved as suggestions with how sure each is');
    perform t.refused(format($q$select takeoff_suggest(%L, %L, '[{"x":1,"y":1}]')$q$, sh, runs), 'only count items take suggestions');
    perform t.as_admin(); perform t.ok((select tt.qty = 1 and tt.marks = 1 from _takeoff_totals(lead) tt where tt.item_id = rec), 'suggestions don''t count until accepted');
    perform t.as_user(u_l); perform t.refused(format('select takeoff_suggest_decide(%L, true)', ids), 'someone who can''t measure can''t accept them');
    perform t.as_user(u_e);
    perform t.ok(takeoff_suggest_decide(ids[1:2], true) = 2 and takeoff_suggest_decide(ids[3:3], false) = 1 and takeoff_suggest_decide(ids, false) = 0, 'two accepted, one rejected, and a decided one can''t be decided again');
    perform t.as_admin(); perform t.ok((select tt.qty = 3 and tt.marks = 3 from _takeoff_totals(lead) tt where tt.item_id = rec) and not exists (select 1 from takeoff_marks where id = ids[3]), 'accepted ones count; the rejected one is gone');
    -- 1099: every amount paid to a crew or individual counts, inspection fees included
    select * into w from work_orders where phase = 'rough' order by created_at limit 1;
    perform t.as_user(u_o); select total_paid into before from crew_1099(extract(year from now())::int) where crew_id = (select crew_id from profiles where id = u_l2);
    i1 := work_inspection_schedule(w.job_id, w.id, 'post', u_l2, now());
    perform t.as_user(u_l2); perform work_inspection_done(i1, '', '[{"thumb":"data:image/jpeg;base64,AAAA"}]');
    perform t.as_user(u_o);
    perform t.ok((select total_paid = before from crew_1099(extract(year from now())::int) where crew_id = (select crew_id from profiles where id = u_l2)), 'a fee that is earned but not paid isn''t in the 1099 total');
    perform work_inspection_fee_paid(i1);
    perform t.ok((select total_paid = before + 150 from crew_1099(extract(year from now())::int) where crew_id = (select crew_id from profiles where id = u_l2)), 'once paid, the inspection fee is part of that crew''s 1099 total');
    perform t.as_admin();
    raise exception 'undo';
  exception when others then if sqlerrm <> 'undo' then raise; end if; end;
  raise notice 'ALL CHECKS PASSED';
end $$;
