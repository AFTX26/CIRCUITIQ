-- Plan revisions carry the takeoff to the new sheet; the estimate reads what was measured.
do $$
declare u_e uuid; u_l uuid; u_b uuid; co uuid; lead uuid; p1 text; p2 text; j jsonb; sh uuid; rv uuid; other uuid; living uuid; rec uuid; m1 uuid; n int;
  sq jsonb := '[[0,0],[720,0],[720,360],[0,360]]';   -- 800 sq ft at 1/4" = 1'-0"
begin
  perform t.as_admin();
  select id into u_e from auth.users where email = 'est@a.test'; select id into u_l from auth.users where email = 'lead1@crew.test'; select id into u_b from auth.users where email = 'owner@b.test';
  select company_id into co from profiles where id = u_e;
  begin
    perform t.as_user(u_e);
    insert into leads (title, stage_id) values ('4 Wren Ct', (select id from lead_stages where company_id = co and not is_won and not is_lost order by position limit 1)) returning id into lead;
    p1 := co || '/leads/' || lead || '/rev-a.pdf'; p2 := co || '/leads/' || lead || '/rev-b.pdf';
    insert into lead_files (lead_id, kind, name, path) values (lead, 'plan', 'Rev A.pdf', p1), (lead, 'plan', 'Rev B.pdf', p2);
    j := takeoff_load(lead);
    select (x->>'id')::uuid into living from jsonb_array_elements(j->'items') x where x->>'name' = 'Living area'; select (x->>'id')::uuid into rec from jsonb_array_elements(j->'items') x where x->>'name' = 'Receptacles';
    sh := takeoff_sheet_save(lead, jsonb_build_object('file_path', p1, 'page', 1, 'sheet_no', 'E1', 'title', 'Power Plan', 'page_w', 2592, 'page_h', 1728));
    perform takeoff_sheet_save(lead, jsonb_build_object('file_path', p1, 'page', 1, 'scale', 1.0 / 18, 'scale_label', '1/4" = 1''-0"', 'scale_method', 'preset'));
    perform takeoff_mark_save(jsonb_build_object('sheet_id', sh, 'item_id', living, 'kind', 'area', 'points', sq));
    perform takeoff_mark_save(jsonb_build_object('sheet_id', sh, 'item_id', rec, 'kind', 'count', 'points', '[[10,10],[20,20],[30,30]]'::jsonb));
    j := takeoff_totals(lead);
    perform t.ok(jsonb_array_length(j) = 2 and (select (x->>'qty')::numeric = 800 and x->>'unit' = 'SF' from jsonb_array_elements(j) x where x->>'name' = 'Living area') and (select (x->>'qty')::numeric = 3 from jsonb_array_elements(j) x where x->>'name' = 'Receptacles'),
      'the estimate can read what was measured: 800 sq ft of living area and 3 receptacles');
    perform t.refused(format('select takeoff_revise(%L, %L)', sh, jsonb_build_object('file_path', p1, 'page', 1)), 'a sheet can''t be a revision of itself');
    perform t.refused(format('select takeoff_revise(%L, %L)', sh, jsonb_build_object('file_path', 'x/other.pdf', 'page', 1)), 'the revised plan has to be one of this lead''s plans');
    rv := takeoff_revise(sh, jsonb_build_object('file_path', p2, 'page', 1, 'rev_label', 'Rev B'));
    perform t.as_admin();
    perform t.ok((select superseded from takeoff_sheets where id = sh) and (select prev_sheet_id = sh and rev_label = 'Rev B' and sheet_no = 'E1' and title = 'Power Plan' and round(scale, 6) = 0.055556 and scale_method = 'preset' and not superseded and lead_id = lead from takeoff_sheets where id = rv)
      and (select count(*) = 2 from takeoff_marks where sheet_id = rv) and (select count(*) = 2 from takeoff_marks where sheet_id = sh),
      'the revision takes the sheet''s name, scale and every mark; the old sheet keeps its marks for reference');
    perform t.as_user(u_e);
    perform t.ok((select (x->>'qty')::numeric = 800 from jsonb_array_elements(takeoff_totals(lead)) x where x->>'name' = 'Living area') and (select (x->>'qty')::numeric = 3 from jsonb_array_elements(takeoff_totals(lead)) x where x->>'name' = 'Receptacles'),
      'the totals count the new sheet only, so nothing is doubled');
    perform t.as_admin(); select id into m1 from takeoff_marks where sheet_id = rv and kind = 'count'; perform t.as_user(u_e);
    perform takeoff_mark_save(jsonb_build_object('id', m1, 'points', '[[10,10],[20,20],[30,30],[40,40],[50,50]]'::jsonb));
    perform t.ok((select (x->>'qty')::numeric = 5 from jsonb_array_elements(takeoff_totals(lead)) x where x->>'name' = 'Receptacles'), 'two receptacles added on the revision make five');
    perform t.refused(format('select takeoff_revise(%L, %L)', sh, jsonb_build_object('file_path', p2, 'page', 2)), 'a sheet that has been replaced can''t be revised again; the newest one is');
    other := takeoff_sheet_save(lead, jsonb_build_object('file_path', p2, 'page', 3));
    perform takeoff_mark_save(jsonb_build_object('sheet_id', other, 'item_id', rec, 'kind', 'count', 'points', '[[5,5]]'::jsonb));
    perform t.refused(format('select takeoff_revise(%L, %L)', rv, jsonb_build_object('file_path', p2, 'page', 3)), 'a page that already has measurements can''t become the revision');
    perform t.refused(format('select takeoff_revise_undo(%L)', other), 'only a revision can be taken back');
    perform t.as_user(u_l); perform t.refused(format('select takeoff_revise(%L, %L)', rv, jsonb_build_object('file_path', p2, 'page', 2)), 'someone who can''t measure can''t revise');
    perform t.as_user(u_b); perform t.refused(format('select takeoff_totals(%L)', lead), 'another company can''t read the totals');
    perform t.as_user(u_e); perform t.ok(takeoff_revise_undo(rv) = sh, 'taking the revision back');
    perform t.as_admin();
    perform t.ok(not exists (select 1 from takeoff_sheets where id = rv) and (select not superseded from takeoff_sheets where id = sh), 'removes the revised sheet and the earlier one counts again');
    perform t.as_user(u_e); perform t.ok((select (x->>'qty')::numeric = 4 from jsonb_array_elements(takeoff_totals(lead)) x where x->>'name' = 'Receptacles'), 'so the totals are the earlier sheet''s again (3, and 1 on the other page)');
    perform t.as_admin();
    raise exception 'undo';
  exception when others then if sqlerrm <> 'undo' then raise; end if; end;
  raise notice 'ALL CHECKS PASSED';
end $$;
