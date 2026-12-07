-- The field walkthrough: who can mark a job's plan, that crews never see customer prices, and that the change items
-- become a change order whose signing page carries every line with its photo.
do $$
declare u_o uuid; u_e uuid; u_m uuid; u_l uuid; u_l2 uuid; u_b uuid; co uuid; job uuid; other uuid; plan uuid; plan2 uuid; j jsonb; it uuid; it2 uuid;
  a uuid; b uuid; c uuid; d uuid; cid uuid; tok text; thumb text := 'data:image/jpeg;base64,/9j/4AAQSkZJRgABAQ==';
begin
  perform t.as_admin();
  select id into u_o from auth.users where email = 'owner@a.test'; select id into u_e from auth.users where email = 'est@a.test'; select id into u_m from auth.users where email = 'emp@a.test';
  select id into u_l from auth.users where email = 'lead1@crew.test'; select id into u_l2 from auth.users where email = 'lead2@crew.test'; select id into u_b from auth.users where email = 'owner@b.test';
  select company_id into co from profiles where id = u_o;
  select w.job_id into job from work_orders w join profiles p on p.crew_id = w.crew_id where p.id = u_l and w.status not in ('draft','void') limit 1;

  perform t.as_user(u_o);
  insert into jobs (name) values ('Walk test job') returning id into other;
  insert into job_files (job_id, kind, name, path) values (job, 'plan', 'Electrical plan.pdf', co || '/jobs/' || job || '/plan.pdf') returning id into plan;
  insert into job_files (job_id, kind, name, path) values (other, 'plan', 'Other plan.pdf', co || '/jobs/' || other || '/plan.pdf') returning id into plan2;
  j := walk_items_list();
  perform t.ok(jsonb_array_length(j) = 28 and (select bool_and(x->>'price' is not null) from jsonb_array_elements(j) x) and (select count(*) from walk_items) = 28, 'the office gets a starter item list, with prices');
  perform t.ok(jsonb_array_length(walk_items_list()) = 28 and (select count(*) from walk_items) = 28, 'the starter list is added only once');
  select (x->>'id')::uuid into it from jsonb_array_elements(j) x where x->>'name' = 'Add 3-way switch';
  select (x->>'id')::uuid into it2 from jsonb_array_elements(j) x where x->>'name' = 'Add recessed can';
  a := walk_save(job, jsonb_build_object('file_id', plan, 'page', 1, 'x', 0.25, 'y', 0.4, 'kind', 'device', 'item_id', it));
  j := walk_get(job);
  perform t.ok(j->>'access' = 'office' and (j->>'prices')::boolean and jsonb_array_length(j->'plans') = 1 and jsonb_array_length(j->'marks') = 1
    and j->'marks'->0->>'symbol' = 'square:S3' and j->'marks'->0->>'label' = 'Add 3-way switch' and (j->'marks'->0->>'unit_price')::numeric = 0 and (j->'marks'->0->>'x')::numeric = 0.25,
    'the office drops a symbol on the plan; a layout symbol carries no price');
  perform t.refused(format($q$select walk_save(%L, %L)$q$, job, jsonb_build_object('file_id', plan2, 'x', 0.5, 'y', 0.5, 'item_id', it)), 'a mark can''t go on another job''s plan');
  perform t.refused(format($q$select walk_save(%L, %L)$q$, job, jsonb_build_object('kind', 'change')), 'a change item has to say what it is');
  perform t.refused(format($q$select walk_save(%L, %L)$q$, job, jsonb_build_object('kind', 'issue', 'photo_path', gen_random_uuid() || '/jobs/x/y.jpg')), 'a photo has to be in this company''s files');
  perform t.refused(format($q$select walk_save(%L, %L)$q$, job, jsonb_build_object('kind', 'sticker')), 'only the four kinds of mark exist');
  perform t.refused(format($q$select walk_save(%L, %L)$q$, job, jsonb_build_object('x', 1.5, 'y', 0.5, 'item_id', it)), 'a mark has to be on the page');

  -- a crew lead with a work order on the job: can add, never sees or sets prices
  perform t.as_user(u_l);
  j := walk_items_list();
  perform t.ok(jsonb_array_length(j) = 28 and (select bool_and(x->>'price' is null) from jsonb_array_elements(j) x), 'a crew lead gets the item list without prices');
  perform t.ok((select count(*) from walk_items) = 0 and (select count(*) from walk_marks) = 0 and (select count(*) from change_order_lines) = 0, 'and can''t read the price list or the marks directly');
  b := walk_save(job, jsonb_build_object('file_id', plan, 'x', 0.6, 'y', 0.7, 'kind', 'change', 'item_id', it, 'qty', 2, 'unit_price', 1, 'location', 'Kitchen, north wall', 'note', 'Buyer wants the island switched from both ends.',
    'photo_path', co || '/wo/x/photo.jpg', 'photo_thumb', thumb));
  j := walk_get(job);
  perform t.ok(j->>'access' = 'crew' and not (j->>'prices')::boolean and jsonb_array_length(j->'marks') = 2 and (select bool_and(x->>'unit_price' is null) from jsonb_array_elements(j->'marks') x)
    and (select x->>'mine' from jsonb_array_elements(j->'marks') x where x->>'id' = b::text) = 'true', 'the crew lead sees the job''s marks, their own flagged, and no prices');
  perform t.refused(format($q$select walk_save(%L, %L)$q$, job, jsonb_build_object('id', a, 'note', 'mine now')), 'a crew lead can''t change the office''s mark');
  perform t.refused(format($q$select walk_delete(%L)$q$, a), 'or remove it');
  perform walk_save(job, jsonb_build_object('id', b, 'location', 'Kitchen island'));
  perform t.refused(format($q$select walk_get(%L)$q$, other), 'a crew lead can''t open a job they have no work order on');
  perform t.refused(format($q$select walk_save(%L, %L)$q$, other, jsonb_build_object('kind', 'photo')), 'or add to it');
  perform t.refused(format($q$select change_order_from_walk(%L, 'Extras', array[%L]::uuid[])$q$, job, b), 'a crew lead can''t create the change order');
  perform t.ok(_file_ok(co || '/jobs/' || job || '/plan.pdf', false) and not _file_ok(co || '/jobs/' || job || '/plan.pdf', true) and not _file_ok(co || '/jobs/' || other || '/plan.pdf', false),
    'a crew lead can open, but not replace, the plans of a job they''re working, and no other job''s');
  c := walk_save(job, jsonb_build_object('kind', 'photo', 'tag', 'arrival', 'work_order_id', (select w.id from work_orders w where w.job_id = job and w.crew_id = my_crew() limit 1), 'photo_path', co || '/wo/x/arrive.jpg', 'photo_thumb', thumb));
  perform t.as_admin();
  perform t.ok((select unit_price = 165 and qty = 2 and location = 'Kitchen island' and created_name = 'Lou Lead' from walk_marks where id = b) and (select tag = 'arrival' and work_order_id is not null and kind = 'photo' from walk_marks where id = c),
    'the price comes from the list, not from what the crew sent; an arrival photo carries its work order');

  -- a field employee: adds an issue, resolves it, can't touch other people's marks
  perform t.as_user(u_m);
  j := walk_get(job);
  perform t.ok(j->>'access' = 'field' and not (j->>'prices')::boolean and jsonb_array_length(j->'marks') = 3, 'a field employee sees the job''s marks without prices');
  d := walk_save(job, jsonb_build_object('file_id', plan, 'x', 0.1, 'y', 0.9, 'kind', 'issue', 'note', 'Box set too low at the vanity.', 'photo_thumb', thumb));
  perform walk_save(job, jsonb_build_object('id', d, 'status', 'resolved'));
  perform t.refused(format($q$select walk_delete(%L)$q$, b), 'a field employee can''t remove a crew''s item');
  perform t.as_admin(); perform t.ok((select status = 'resolved' and kind = 'issue' and unit_price = 0 from walk_marks where id = d), 'an issue is marked resolved by the person who raised it');

  -- the office turns the change items into a change order
  perform t.as_user(u_e);
  perform t.refused(format($q$select change_order_from_walk(%L, 'Extras', array[%L]::uuid[])$q$, job, a), 'only change items can go on a change order');
  perform walk_save(job, jsonb_build_object('kind', 'change', 'item_id', it2, 'qty', 4, 'unit_price', 110, 'location', 'Game room'));
  cid := change_order_from_walk(job, 'Walkthrough extras', array(select (x->>'id')::uuid from jsonb_array_elements(walk_get(job)->'marks') x where x->>'kind' = 'change'));
  perform t.ok((select amount = 2 * 165 + 4 * 110 and status = 'draft' and title = 'Walkthrough extras' and description like '2 items from the site walkthrough on %' from change_orders where id = cid)
    and (select count(*) = 2 and sum(amount) = 770 and bool_or(photo_thumb = thumb) and bool_or(location = 'Kitchen island') from change_order_lines where change_order_id = cid),
    'the change order totals the items (list price, or the office''s own), one line each with photo and location');
  perform t.refused(format($q$select change_order_from_walk(%L, 'Again', array[%L]::uuid[])$q$, job, b), 'an item can''t go on two change orders');
  perform t.as_user(u_l);
  perform t.refused(format($q$select walk_save(%L, %L)$q$, job, jsonb_build_object('id', b, 'qty', 9)), 'an item on a change order is frozen');
  perform t.refused(format($q$select walk_delete(%L)$q$, b), 'and can''t be removed');
  perform t.as_user(u_o);
  tok := change_order_send(cid);
  perform t.as_anon();
  j := sign_get(tok)->'snapshot';
  perform t.ok(jsonb_array_length(j->'lines') = 2 and j->'lines'->0->>'description' = 'Add 3-way switch' and j->'lines'->0->>'location' = 'Kitchen island' and (j->'lines'->0->>'amount')::numeric = 330
    and j->'lines'->0->>'photo' = thumb and (j->>'amount')::numeric = 770, 'the customer''s signing page gets every line: what, where, the photo and the price');
  perform t.refused(format($q$select walk_get(%L)$q$, job), 'a visitor can''t open a walkthrough');
  perform t.as_user(u_b);
  perform t.refused(format($q$select walk_get(%L)$q$, job), 'another company can''t open this job''s walkthrough');
  perform t.refused(format($q$select walk_delete(%L)$q$, a), 'or remove its marks');
  j := walk_items_list();
  perform t.ok(jsonb_array_length(j) = 28 and (select count(*) from walk_items) = 28, 'another company gets its own item list');
  perform t.as_user(u_o);
  perform walk_delete(a);
  perform t.ok(jsonb_array_length(walk_get(job)->'marks') = 4, 'the office can remove a layout mark');
  perform t.as_admin();
  raise notice 'ALL CHECKS PASSED';
end $$;
