-- The material order sheet: counted from the plan's symbols, split rough-in / trim-out, finished by the pre-work walker.
do $$
declare u_o uuid; u_p uuid; u_l uuid; u_l2 uuid; u_e uuid; u_b uuid; w work_orders; it uuid; j jsonb; i1 uuid; ln uuid; n int; ph jsonb := '[{"thumb":"data:image/jpeg;base64,AAAA"}]';
begin
  perform t.as_admin();
  select id into u_o from auth.users where email = 'owner@a.test'; select id into u_p from auth.users where email = 'pm@a.test'; select id into u_l from auth.users where email = 'lead1@crew.test';
  select id into u_l2 from auth.users where email = 'lead2@crew.test'; select id into u_e from auth.users where email = 'est@a.test'; select id into u_b from auth.users where email = 'owner@b.test';
  begin
    select * into w from work_orders where phase = 'rough' and crew_id = (select crew_id from profiles where id = u_l) order by created_at limit 1;
    delete from walk_marks where job_id = w.job_id and kind in ('device', 'length');
    perform t.as_user(u_o); perform walk_items_list();
    select id into it from walk_items where name = 'Add duplex receptacle' and company_id = w.company_id;
    perform t.as_admin();
    insert into walk_marks (company_id, job_id, page, x, y, kind, item_id, symbol, qty, created_name) select w.company_id, w.job_id, 1, 0.1 * g, 0.2, 'device', it, 'circle:R', 1, 'T' from generate_series(1, 3) g;
    perform t.as_user(u_o); perform takeoff_load(w.job_id); perform t.as_admin();
    insert into job_files (company_id, job_id, kind, name, path) values (w.company_id, w.job_id, 'plan', 'm.pdf', w.company_id || '/jobs/' || w.job_id || '/m.pdf');
    insert into takeoff_sheets (company_id, job_id, file_path, page, scale) values (w.company_id, w.job_id, w.company_id || '/jobs/' || w.job_id || '/m.pdf', 1, 1.0 / 18) returning id into i1;
    insert into takeoff_marks (company_id, sheet_id, item_id, kind, points) select w.company_id, i1, id, kind, '[[0,0],[720,0]]' from takeoff_items where company_id = w.company_id and name = 'Home runs';
    perform t.as_user(u_e); perform t.refused(format('select material_sheet_pull(%L)', w.job_id), 'an estimator can look but not change the sheet');
    perform t.ok((material_sheet_get(w.job_id)->>'can_edit')::boolean = false, 'and sees it read-only');
    perform t.as_user(u_p); perform material_sheet_pull(w.job_id);
    j := material_sheet_get(w.job_id);
    perform t.ok((j->>'can_edit')::boolean and (select (x->>'qty')::numeric = 3 and x->>'source' = 'plan' from jsonb_array_elements(j->'phases'->'rough'->'lines') x where x->>'material' = 'Device box: duplex receptacle')
      and (select (x->>'qty')::numeric = 44 and x->>'unit' = 'lf' from jsonb_array_elements(j->'phases'->'rough'->'lines') x where x->>'material' = 'Takeoff: Home runs')
      and (select count(*) = 2 and min((x->>'qty')::numeric) = 3 from jsonb_array_elements(j->'phases'->'trim'->'lines') x where x->>'material' in ('Duplex receptacle', 'Cover plate: duplex receptacle')),
      'an admin counts the plan: three receptacles give three boxes and the takeoff''s home runs (40 ft plus waste) at rough-in, three devices and three plates at trim');
    select (x->>'id')::uuid into ln from jsonb_array_elements(j->'phases'->'rough'->'lines') x where x->>'material' = 'Device box: duplex receptacle';
    perform material_line_save(w.job_id, jsonb_build_object('id', ln, 'qty', 5)); perform material_sheet_pull(w.job_id);
    perform t.as_admin(); perform t.ok((select qty = 5 and counted = 3 from material_lines where id = ln), 'a quantity someone adjusted survives a recount while the plan is unchanged');
    insert into walk_marks (company_id, job_id, page, x, y, kind, item_id, symbol, qty, created_name) values (w.company_id, w.job_id, 1, 0.5, 0.5, 'device', it, 'circle:R', 1, 'T');
    perform t.as_user(u_p); perform material_sheet_pull(w.job_id);
    perform t.as_admin(); perform t.ok((select qty = 4 and counted = 4 from material_lines where id = ln), 'and follows the plan when a symbol is added');
    -- the pre-work walker: someone not on this job's crew
    perform t.as_user(u_l2); perform t.ok((material_sheet_get(w.job_id)->>'can_edit')::boolean = false, 'before being assigned the walk, the other crew on the job sees it read-only');
    perform t.as_user(u_p); i1 := work_inspection_schedule(w.job_id, w.id, 'pre', u_l2, now() + interval '1 day');
    perform t.ok(material_sheet_get(w.job_id)->>'responsible' = 'Lee Lead', 'the sheet names the pre-work walker as responsible');
    perform t.as_user(u_l2);
    perform t.refused(format('select work_inspection_done(%L, %L, %L)', i1, '', ph), 'the pre-work walk can''t be signed off before the rough-in sheet is complete');
    perform material_line_save(w.job_id, jsonb_build_object('phase', 'rough', 'material', 'Romex staples', 'unit', 'box', 'qty', 2));
    perform t.refused(format($q$select material_line_save(%L, '{"phase":"trim","material":"","qty":1}')$q$, w.job_id), 'a line needs a name');
    perform material_sheet_complete(w.job_id, 'rough');
    perform t.refused(format($q$select material_line_save(%L, '{"phase":"rough","material":"More","qty":1}')$q$, w.job_id), 'a complete sheet is locked until reopened');
    perform material_line_save(w.job_id, jsonb_build_object('phase', 'trim', 'material', 'Wire nuts', 'qty', 1));
    perform work_inspection_done(i1, 'Walked.', ph);
    perform t.as_admin();
    perform t.ok((select status = 'done' from work_inspections where id = i1) and (select completed_name = 'Lee Lead' from material_sheets where job_id = w.job_id and phase = 'rough')
      and not exists (select 1 from material_sheets where job_id = w.job_id and phase = 'trim' and completed_at is not null)
      and exists (select 1 from notifications where title like 'Material sheet ready:%'), 'the walker adds lines, completes the rough-in sheet (trim stays open) and then signs off the walk; the office is told');
    insert into walk_marks (company_id, job_id, page, x, y, kind, item_id, symbol, qty, created_name) values (w.company_id, w.job_id, 1, 0.6, 0.5, 'device', it, 'circle:R', 1, 'T');
    perform t.as_user(u_p); perform material_sheet_pull(w.job_id);
    perform t.as_admin(); perform t.ok((select qty = 4 from material_lines where id = ln) and (select qty = 5 from material_lines where job_id = w.job_id and phase = 'trim' and material = 'Duplex receptacle'), 'a recount leaves the complete rough-in sheet alone and updates the open trim sheet');
    select id into ln from material_lines where job_id = w.job_id and material = 'Romex staples';
    perform t.as_user(u_p); perform t.refused(format('select material_line_delete(%L)', ln), 'a line on a complete sheet can''t be removed'); perform material_sheet_complete(w.job_id, 'rough', false); perform material_line_delete(ln);
    perform t.as_user(u_l); perform t.ok((material_sheet_get(w.job_id)->>'can_edit')::boolean = false and jsonb_array_length(material_sheet_get(w.job_id)->'phases'->'trim'->'lines') >= 3, 'the crew doing the work sees the sheet, read-only');
    perform t.refused(format('select material_sheet_complete(%L, %L)', w.job_id, 'trim'), 'and can''t complete it');
    perform t.as_user(u_b); perform t.refused(format('select material_sheet_get(%L)', w.job_id), 'another company sees none of it');
    perform t.as_admin();
    raise exception 'undo';
  exception when others then if sqlerrm <> 'undo' then raise; end if; end;
  raise notice 'ALL CHECKS PASSED';
end $$;
