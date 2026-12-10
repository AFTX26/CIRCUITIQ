-- Markup on the plans: pen, highlighter and notes.
do $$
declare u_e uuid; u_a uuid; u_b uuid; co uuid; lead uuid; path text; sh uuid; a uuid; b uuid; c uuid; j jsonb; t0 jsonb;
begin
  perform t.as_admin();
  select id into u_e from auth.users where email = 'est@a.test'; select id into u_a from auth.users where email = 'acct@a.test'; select id into u_b from auth.users where email = 'owner@b.test';
  select company_id into co from profiles where id = u_e;
  begin
    perform t.as_user(u_e);
    insert into leads (title, stage_id) values ('4 Ink Ct', (select id from lead_stages where company_id = co and not is_won and not is_lost order by position limit 1)) returning id into lead;
    path := co || '/leads/' || lead || '/plan.pdf'; insert into lead_files (lead_id, kind, name, path) values (lead, 'plan', 'Ink plan.pdf', path);
    perform takeoff_load(lead); sh := takeoff_sheet_save(lead, jsonb_build_object('file_path', path, 'page', 1, 'page_w', 2592, 'page_h', 1728));
    t0 := takeoff_load(lead)->'marks';
    perform t.refused(format($q$select takeoff_ink_save('{"sheet_id":"%s","kind":"pen","points":[[1,1]]}')$q$, sh), 'a stroke needs at least two points');
    perform t.refused(format($q$select takeoff_ink_save('{"sheet_id":"%s","kind":"note","points":[[1,1]]}')$q$, sh), 'a note needs words');
    perform t.refused(format($q$select takeoff_ink_save('{"sheet_id":"%s","kind":"pen","points":[[1,1],["x",2]]}')$q$, sh), 'points must be numbers');
    perform t.refused(format($q$select takeoff_ink_save('{"sheet_id":"%s","kind":"spray","points":[[1,1],[2,2]]}')$q$, sh), 'only the pen, highlighter and notes exist');
    a := takeoff_ink_save(jsonb_build_object('sheet_id', sh, 'kind', 'pen', 'color', '#1570EF', 'points', '[[10,10],[20,24.5],[31,40]]'::jsonb));
    b := takeoff_ink_save(jsonb_build_object('sheet_id', sh, 'kind', 'highlight', 'color', 'javascript:1', 'points', '[[100,100],[300,100]]'::jsonb));
    c := takeoff_ink_save(jsonb_build_object('sheet_id', sh, 'kind', 'note', 'points', '[[400,200]]'::jsonb, 'body', '  Move the panel to this wall  '));
    j := takeoff_ink_list(lead);
    perform t.ok(jsonb_array_length(j) = 3 and exists (select 1 from jsonb_array_elements(j) x where x->>'id' = a::text and x->>'color' = '#1570EF' and x->'points'->1->>1 = '24.5') and exists (select 1 from jsonb_array_elements(j) x where x->>'id' = b::text and x->>'color' = '#D92D20')
      and exists (select 1 from jsonb_array_elements(j) x where x->>'id' = c::text and x->>'body' = 'Move the panel to this wall' and x->>'by' <> ''), 'strokes and a note are kept on the sheet, with a safe color and who drew them');
    perform t.ok(takeoff_load(lead)->'marks' = t0, 'markup changes no measurement');
    perform t.refused('select * from takeoff_ink', 'the table is reached only through the functions');
    perform t.as_user(u_a); perform t.refused(format($q$select takeoff_ink_save('{"sheet_id":"%s","kind":"pen","points":[[1,1],[2,2]]}')$q$, sh), 'someone who can''t edit the takeoff can''t draw on it');
    perform t.refused(format('select takeoff_ink_list(%L)', lead), 'or see a lead''s markup');
    perform t.as_user(u_b); perform t.refused(format('select takeoff_ink_list(%L)', lead), 'another company sees none of it'); perform t.ok(takeoff_ink_delete(array[a]) = 0, 'and can''t erase it');
    perform t.as_user(u_e); perform t.ok(takeoff_ink_delete(array[a, c]) = 2, 'the person who can edit erases markup');
    perform t.ok(jsonb_array_length(takeoff_ink_list(lead)) = 1, 'and only what was erased is gone');
    raise exception 'undo';
  exception when others then if sqlerrm <> 'undo' then raise; end if; end;
  perform t.as_admin();
end $$;
