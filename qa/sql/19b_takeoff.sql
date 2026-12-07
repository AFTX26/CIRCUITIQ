-- The takeoff workspace: sheets with a scale, items, marks, totals with factors, square feet to the job, who may measure.
do $$
declare u_o uuid; u_e uuid; u_s uuid; u_l uuid; u_l2 uuid; u_b uuid; co uuid; lead uuid; job uuid; path text; j jsonb; sh uuid; sh2 uuid; living uuid; garage uuid; rec uuid; runs uuid; walls uuid; m uuid; c uuid; q record;
  sq jsonb := '[[0,0],[720,0],[720,360],[0,360]]';   -- at 1/4" = 1'-0" (1/18 ft per point): 40 ft x 20 ft = 800 sq ft, 120 ft around
begin
  perform t.as_admin();
  select id into u_o from auth.users where email = 'owner@a.test'; select id into u_e from auth.users where email = 'est@a.test'; select id into u_s from auth.users where email = 'sched@a.test';
  select id into u_l from auth.users where email = 'lead1@crew.test'; select id into u_l2 from auth.users where email = 'lead2@crew.test'; select id into u_b from auth.users where email = 'owner@b.test';
  select company_id into co from profiles where id = u_e;
  begin
    perform t.as_user(u_e);
    insert into leads (title, stage_id) values ('9 Lark Ln', (select id from lead_stages where company_id = co and not is_won and not is_lost order by position limit 1)) returning id into lead;
    path := co || '/leads/' || lead || '/plan.pdf';
    insert into lead_files (lead_id, kind, name, path) values (lead, 'plan', 'Lark plan.pdf', path);
    j := takeoff_load(lead);
    perform t.ok((j->>'can_edit')::boolean and (j->>'lead')::boolean and jsonb_array_length(j->'items') >= 15 and jsonb_array_length(j->'files') = 1 and jsonb_array_length(j->'sheets') = 0
      and (select count(*) = 5 from jsonb_array_elements(j->'items') x where x->>'roof_part' is not null), 'opening a takeoff gives the company its starter items, the plan and no sheets yet');
    perform t.ok(jsonb_array_length(takeoff_load(lead)->'items') = jsonb_array_length(j->'items'), 'the starter list is added once');
    select (x->>'id')::uuid into living from jsonb_array_elements(j->'items') x where x->>'name' = 'Living area'; select (x->>'id')::uuid into garage from jsonb_array_elements(j->'items') x where x->>'name' = 'Garage';
    select (x->>'id')::uuid into rec from jsonb_array_elements(j->'items') x where x->>'name' = 'Receptacles'; select (x->>'id')::uuid into runs from jsonb_array_elements(j->'items') x where x->>'name' = 'Home runs';
    select (x->>'id')::uuid into walls from jsonb_array_elements(j->'items') x where x->>'name' = 'Exterior walls';
    sh := takeoff_sheet_save(lead, jsonb_build_object('file_path', path, 'page', 2, 'sheet_no', 'A1', 'title', 'Floor Plan', 'auto', true, 'page_w', 2592, 'page_h', 1728));
    perform takeoff_sheet_save(lead, jsonb_build_object('file_path', path, 'page', 2, 'sheet_no', 'ZZ', 'title', 'Wrong', 'auto', true));
    perform takeoff_sheet_save(lead, jsonb_build_object('file_path', path, 'page', 2, 'scale', 1.0 / 18, 'scale_label', '1/4" = 1''-0"', 'scale_method', 'preset'));
    sh2 := takeoff_sheet_save(lead, jsonb_build_object('file_path', path, 'page', 3));
    perform t.as_admin();
    perform t.ok((select sheet_no = 'A1' and title = 'Floor Plan' and round(scale, 6) = 0.055556 and scale_method = 'preset' and lead_id = lead and job_id is null from takeoff_sheets where id = sh) and sh2 <> sh,
      'a page becomes a sheet once: names read from the title block don''t overwrite it, and it keeps its own scale');
    perform t.as_user(u_e);
    perform t.refused(format($q$select takeoff_sheet_save(%L, %L)$q$, lead, jsonb_build_object('file_path', 'someone/else.pdf', 'page', 1)), 'a sheet has to be a page of one of the lead''s plans');
    m := takeoff_mark_save(jsonb_build_object('sheet_id', sh, 'item_id', living, 'points', sq));
    perform takeoff_mark_save(jsonb_build_object('sheet_id', sh, 'item_id', living, 'points', '[[0,0],[180,0],[180,180],[0,180]]'::jsonb, 'deduct', true));
    perform takeoff_mark_save(jsonb_build_object('sheet_id', sh, 'item_id', garage, 'points', '[[0,0],[360,0],[360,360],[0,360]]'::jsonb));
    c := takeoff_mark_save(jsonb_build_object('sheet_id', sh, 'item_id', rec, 'points', '[[10,10],[20,20],[30,30]]'::jsonb));
    perform takeoff_mark_save(jsonb_build_object('id', c, 'points', '[[10,10],[20,20],[30,30],[40,40]]'::jsonb));
    perform takeoff_mark_save(jsonb_build_object('sheet_id', sh, 'item_id', runs, 'points', '[[0,0],[540,0],[540,180]]'::jsonb));
    perform takeoff_mark_save(jsonb_build_object('sheet_id', sh, 'item_id', walls, 'points', '[[0,0],[720,0],[720,360],[0,360],[0,0]]'::jsonb));
    perform takeoff_mark_save(jsonb_build_object('sheet_id', sh2, 'item_id', runs, 'points', '[[0,0],[100,0]]'::jsonb));
    perform t.refused(format($q$select takeoff_mark_save(%L)$q$, jsonb_build_object('sheet_id', sh, 'item_id', living, 'points', '[[0,0],[1,1]]'::jsonb)), 'an area needs three corners');
    perform t.refused(format($q$select takeoff_mark_save(%L)$q$, jsonb_build_object('sheet_id', sh, 'item_id', runs, 'points', '[[0,0],["a",1]]'::jsonb)), 'points have to be numbers');
    perform t.refused(format($q$select takeoff_mark_save(%L)$q$, jsonb_build_object('id', m, 'item_id', rec)), 'an area can''t be moved to a count item');
    perform t.as_admin();
    perform t.ok((select tt.qty = 700 and tt.unit = 'SF' and tt.marks = 2 from _takeoff_totals(lead) tt where tt.item_id = living) and (select tt.qty = 400 from _takeoff_totals(lead) tt where tt.item_id = garage)
      and (select tt.qty = 4 and tt.unit = 'EA' from _takeoff_totals(lead) tt where tt.item_id = rec)
      and (select tt.qty = 44 and tt.unit = 'LF' and tt.unscaled = 1 and tt.marks = 2 from _takeoff_totals(lead) tt where tt.item_id = runs)
      and (select tt.qty = 1080 and tt.unit = 'SF' from _takeoff_totals(lead) tt where tt.item_id = walls),
      'totals: 800 less a 100 cut-out is 700 sq ft; four receptacles; a 40 ft run plus 10% waste is 44 ft, with the run on the unscaled sheet counted apart; 120 ft of wall at 9 ft is 1,080 sq ft');
    select * into q from _takeoff_qty('area', '{"pitch":6,"unit":"SQ","waste":10}', 0, 0, 2000);
    perform t.ok(q.qty = 25 and q.unit = 'SQ' and (select x.qty = 9.88 and x.unit = 'CY' from _takeoff_qty('area', '{"depth":4}', 0, 0, 800) x) and (select x.qty = 6.67 and x.unit = 'CY' from _takeoff_qty('perimeter', '{"width":12,"depth":18}', 0, 120, 0) x)
      and (select x.qty = 11 from _takeoff_qty('count', '{"waste":5}', 10, 0, 0) x), 'factors work the way the screen does: roof squares round up, slabs and footings give cubic yards, counts with spares round up');
    perform t.as_user(u_s); perform t.refused(format('select takeoff_load(%L)', lead), 'a scheduler can''t open a lead''s takeoff');
    perform t.as_user(u_b); perform t.refused(format('select takeoff_load(%L)', lead), 'another company can''t see it');
    perform t.refused(format($q$select takeoff_mark_save(%L)$q$, jsonb_build_object('id', m, 'deduct', true)), 'or change it');
    perform t.as_user(u_s); perform t.refused(format($q$select takeoff_item_save(%L)$q$, jsonb_build_object('name', 'X', 'kind', 'count')), 'a scheduler can''t change the item list');
    perform t.as_user(u_e);
    c := takeoff_item_save(jsonb_build_object('name', 'Panel', 'kind', 'count', 'color', '#123456', 'factors', jsonb_build_object('waste', 5, 'height', 9, 'bogus', 1), 'material_phase', 'rough', 'roof_part', 'living'));
    perform t.as_admin(); perform t.ok((select factors = '{"waste":5}' and roof_part is null and material_phase = 'rough' and color = '#123456' from takeoff_items where id = c), 'an item keeps only the factors that apply to its kind; only areas count toward square feet under roof');
    perform t.as_user(u_e);
    job := lead_to_job(lead);
    j := takeoff_load(job);
    perform t.ok(jsonb_array_length(j->'sheets') = 2 and jsonb_array_length(j->'marks') = 7 and jsonb_array_length(j->'files') = 1 and j->'files'->0->>'path' = path and not (j->>'lead')::boolean, 'the takeoff follows the lead into the job');
    perform t.refused(format('select takeoff_apply_sqft(%L)', job), 'an estimator can''t set the job''s square feet');
    perform t.as_user(u_o);
    perform t.ok(takeoff_apply_sqft(job) = 1100, 'the owner puts the takeoff on the job: 700 living and 400 garage is 1,100 sq ft under roof');
    perform t.ok((select sqft_living = 700 and sqft_garage = 400 and sqft_porch = 0 from jobs where id = job), 'each part lands in its own field');
    -- on a job: a scheduler may measure, a crew on the job may look, the pre-work walker may measure
    perform t.as_user(u_s); perform takeoff_mark_save(jsonb_build_object('id', m, 'note', 'First floor'));
    perform t.as_user(u_l2); perform t.refused(format('select takeoff_load(%L)', job), 'someone with nothing on the job can''t open its takeoff');
    perform t.as_admin(); insert into work_inspections (company_id, job_id, kind, assigned_to, scheduled_for) values (co, job, 'pre', u_l2, now());
    perform t.as_user(u_l2); perform t.ok((takeoff_load(job)->>'can_edit')::boolean, 'the person assigned the pre-work walk can do the takeoff');
    perform takeoff_mark_delete(c);
    c := takeoff_mark_save(jsonb_build_object('sheet_id', sh, 'item_id', rec, 'points', '[[50,50]]'::jsonb));
    perform takeoff_mark_delete(c);
    perform t.as_admin(); perform t.ok(not exists (select 1 from takeoff_marks where id = c) and (select note = 'First floor' from takeoff_marks where id = m), 'and marks can be added, noted and removed');
    raise exception 'undo';
  exception when others then if sqlerrm <> 'undo' then raise; end if; end;
  raise notice 'ALL CHECKS PASSED';
end $$;
