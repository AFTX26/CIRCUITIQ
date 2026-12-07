-- Closing out a change order: a finished photo for every item, then complete, then a before-and-after report the
-- customer can open but not sign. Runs after 15 (which leaves a sent change order with two items on the crew's job).
do $$
declare u_o uuid; u_p uuid; u_e uuid; u_m uuid; u_l uuid; u_b uuid; u_a uuid; co uuid; job uuid; cid uuid; typed uuid; l1 uuid; l2 uuid; lt uuid; j jsonb; tok text; rep text; rep2 text; contract numeric; n int; oco uuid; lo uuid;
  thumb text := 'data:image/jpeg;base64,/9j/4AAQSkZJRgABAQ=='; after1 text := 'data:image/jpeg;base64,AAAA'; after2 text := 'data:image/jpeg;base64,BBBB';
begin
  perform t.as_admin();
  select id into u_o from auth.users where email = 'owner@a.test'; select id into u_p from auth.users where email = 'pm@a.test'; select id into u_e from auth.users where email = 'est@a.test';
  select id into u_m from auth.users where email = 'emp@a.test'; select id into u_l from auth.users where email = 'lead1@crew.test';
  select id into u_b from auth.users where email = 'owner@b.test'; select id into u_a from auth.users where email = 'acct@a.test';
  select company_id into co from profiles where id = u_o;
  select id, job_id into cid, job from change_orders where title = 'Walkthrough extras' and company_id = co;
  select id into l1 from change_order_lines where change_order_id = cid and position = 1; select id into l2 from change_order_lines where change_order_id = cid and position = 2;
  select token into tok from sign_links where kind = 'change_order' and ref_id = cid and revoked_at is null and signed_at is null;
  select contract_amount into contract from jobs where id = job;

  -- nothing to close out until the customer approves
  perform t.as_user(u_l);
  perform t.ok(not exists (select 1 from jsonb_array_elements(walk_get(job)->'closeout') x where x->>'id' = cid::text), 'a change order that isn''t approved yet isn''t on the close-out list');
  perform t.refused(format($q$select co_line_done(%L, %L)$q$, l1, jsonb_build_object('photo_thumb', after1)), 'a finished photo can''t go on a change order the customer hasn''t approved');
  perform t.as_user(u_o);
  perform t.refused(format($q$select change_order_complete(%L)$q$, cid), 'and it can''t be marked complete');
  perform t.refused(format($q$update change_orders set completed_at = now() where id = %L$q$, cid), 'completion can''t be set by editing the row');

  -- the customer signs; a change order typed in the office gets one item when it is approved
  perform t.as_anon();
  perform sign_submit(tok, 'accepted', 'Bo Builder', 'Superintendent', 'data:image/png;base64,iVBORw0KGgo=');
  perform t.as_user(u_o);
  insert into change_orders (job_id, title, description, amount) values (job, 'Move the panel', 'Relocate the panel to the garage wall.', 900) returning id into typed;
  perform change_order_approve(typed, 'Bo Builder');
  select id into lt from change_order_lines where change_order_id = typed;
  insert into change_orders (job_id, title, amount) values ((select id from jobs where name = 'Walk test job' and company_id = co), 'Other job extra', 100) returning id into oco;
  perform change_order_approve(oco, 'Bo Builder');
  select id into lo from change_order_lines where change_order_id = oco;
  perform t.ok((select count(*) = 1 and min(description) = 'Move the panel' and min(amount) = 900 and min(note) = 'Relocate the panel to the garage wall.' from change_order_lines where change_order_id = typed)
    and (select count(*) = 2 from change_order_lines where change_order_id = cid) and (select contract_amount = contract + 770 + 900 from jobs where id = job),
    'an approved change order typed in the office gets a single item; one built on the walkthrough keeps its own');

  -- the crew lead closes out the items, without seeing a price
  perform t.as_user(u_l);
  j := walk_get(job)->'closeout'; n := jsonb_array_length(j);
  select x into j from jsonb_array_elements(j) x where x->>'id' = cid::text;
  perform t.ok(n = 3 and jsonb_array_length(j->'lines') = 2 and j->'lines'->0->>'before' = thumb and j->'lines'->0->>'after' is null
    and j->'lines'->0->>'description' = 'Add 3-way switch' and j->'lines'->0->>'location' = 'Kitchen island' and j->'lines'->0->>'mark_id' is not null
    and (select bool_and(x->>'amount' is null) from jsonb_array_elements(j->'lines') x) and j->>'completed_at' is null,
    'the crew lead sees the approved change orders item by item, with the before photo and no prices');
  perform t.refused(format($q$select co_line_done(%L, %L)$q$, l1, jsonb_build_object('note', 'done')), 'closing out an item takes a photo');
  perform t.refused(format($q$select co_line_done(%L, %L)$q$, l1, jsonb_build_object('photo_thumb', after1, 'photo_path', gen_random_uuid() || '/wo/x/after.jpg')), 'the photo has to be in this company''s files');
  perform co_line_done(l1, jsonb_build_object('photo_thumb', after1, 'photo_path', co || '/wo/x/after.jpg', 'note', 'Both ends wired and trimmed.'));
  perform t.refused(format($q$select change_order_complete(%L)$q$, cid), 'it can''t be marked complete while an item has no finished photo');
  perform t.as_admin();
  perform t.ok((select done_thumb = after1 and done_name = 'Lou Lead' and done_by = u_l and done_note = 'Both ends wired and trimmed.' and done_at is not null and photo_thumb = thumb from change_order_lines where id = l1),
    'the finished photo is saved on the item with who took it and when; the before photo stays');

  -- who may touch someone else's photo
  perform t.as_user(u_m);
  perform t.refused(format($q$select co_line_done(%L, %L)$q$, l1, jsonb_build_object('photo_thumb', after2)), 'a field employee can''t replace the crew''s photo');
  perform t.refused(format($q$select co_line_done(%L, %L)$q$, l1, jsonb_build_object('clear', true)), 'or take it back');
  perform co_line_done(l2, jsonb_build_object('photo_thumb', after2));
  perform t.as_user(u_l);
  perform t.refused(format($q$select co_line_done(%L, %L)$q$, lo, jsonb_build_object('photo_thumb', after2)), 'a crew lead can''t close out items on a job they have no work order on');
  perform t.refused(format($q$select change_order_complete(%L)$q$, oco), 'or mark its change order complete');
  perform t.as_user(u_b);
  perform t.refused(format($q$select co_line_done(%L, %L)$q$, lt, jsonb_build_object('photo_thumb', after2)), 'another company can''t close out this job''s items');
  perform t.refused(format($q$select change_order_complete(%L)$q$, cid), 'or complete its change order');
  perform t.as_user(u_p);
  perform co_line_done(l2, jsonb_build_object('clear', true));
  perform t.ok((select done_at is null and done_thumb is null and done_by is null from change_order_lines where id = l2), 'the office can take a finished photo back');
  perform t.refused(format($q$select change_order_report(%L)$q$, cid), 'there is no completion report before the change order is closed out');
  perform t.as_user(u_l);
  perform co_line_done(l2, jsonb_build_object('photo_thumb', after2, 'photo_path', co || '/wo/x/after2.jpg'));
  perform co_line_done(l1, jsonb_build_object('photo_thumb', after1, 'photo_path', co || '/wo/x/after.jpg', 'note', 'Both ends wired and trimmed.'));

  -- complete: the crew lead marks it, the office hears about it, and it is frozen
  perform change_order_complete(cid);
  perform t.refused(format($q$select co_line_done(%L, %L)$q$, l1, jsonb_build_object('photo_thumb', after2)), 'a closed-out change order''s photos are frozen');
  perform t.refused(format($q$select change_order_complete(%L)$q$, cid), 'it can''t be closed out twice');
  perform t.refused(format($q$select change_order_reopen(%L)$q$, cid), 'a crew lead can''t reopen it');
  perform t.refused(format($q$select change_order_report(%L)$q$, cid), 'or make the customer''s report link');
  j := walk_get(job)->'closeout';
  perform t.ok((select x->>'completed_at' is not null and x->>'completed_by' = 'Lou Lead' and x->'lines'->1->>'after' = after2 from jsonb_array_elements(j) x where x->>'id' = cid::text)
    and (select x->>'completed_at' is null from jsonb_array_elements(j) x where x->>'id' = typed::text), 'the walkthrough shows it complete, by whom; the other change order is still open');
  perform t.as_admin();
  perform t.ok((select status = 'approved' and completed_at is not null and completed_by_name = 'Lou Lead' from change_orders where id = cid)
    and (select contract_amount = contract + 770 + 900 from jobs where id = job)
    and exists (select 1 from activity where entity = 'job' and entity_id = job and action = 'change_order_completed' and actor_name = 'Lou Lead')
    and (select count(*) = 2 from notifications where title = 'Change order ' || (select number from change_orders where id = cid) || ' complete' and link = '/jobs/' || job || '?tab=changes'),
    'completing it changes no money, logs it on the job and tells the owner and the PM');

  -- the report: before and after for every item, open to the customer, nothing to sign
  perform t.as_user(u_a);
  rep := change_order_report(cid);
  perform t.as_anon();
  j := sign_get(rep);
  perform t.ok(j->>'kind' = 'co_report' and j->>'state' = 'open' and jsonb_array_length(j->'snapshot'->'lines') = 2 and j->'snapshot'->'lines'->0->>'before' = thumb and j->'snapshot'->'lines'->0->>'after' = after1
    and j->'snapshot'->'lines'->0->>'done_by' = 'Lou Lead' and j->'snapshot'->'lines'->0->>'done_note' = 'Both ends wired and trimmed.' and j->'snapshot'->'lines'->1->>'after' = after2
    and j->'snapshot'->>'completed_by' = 'Lou Lead' and j->'snapshot'->>'approved_by' = 'Bo Builder' and (j->'snapshot'->>'amount')::numeric = 770 and j->'snapshot'->'company'->>'name' is not null,
    'the report link shows every item before and after, who approved it and who finished it');
  perform t.refused(format($q$select sign_submit(%L, 'accepted', 'Bo Builder', '', 'data:image/png;base64,iVBORw0KGgo=')$q$, rep), 'a report link can''t be signed');
  perform t.refused(format($q$select sign_submit(%L, 'declined', 'Bo Builder', '', null)$q$, rep), 'or declined');
  perform t.refused(format($q$select co_line_done(%L, %L)$q$, lt, jsonb_build_object('photo_thumb', after2)), 'a visitor can''t close out an item');
  perform t.refused(format($q$select change_order_complete(%L)$q$, typed), 'or complete a change order');
  perform t.as_user(u_e);
  rep2 := change_order_report(cid);
  perform t.as_anon();
  perform t.ok(sign_get(rep)->>'state' = 'revoked' and sign_get(rep2)->>'state' = 'open', 'a new report link replaces the old one');

  -- reopening
  perform t.as_user(u_e);
  perform t.refused(format($q$select change_order_reopen(%L)$q$, cid), 'an estimator can''t reopen a closed-out change order');
  perform t.as_user(u_p);
  perform change_order_reopen(cid);
  perform t.refused(format($q$select change_order_reopen(%L)$q$, cid), 'only a closed-out change order can be reopened');
  perform co_line_done(l2, jsonb_build_object('photo_thumb', after1));
  perform t.as_anon();
  perform t.ok(sign_get(rep2)->>'state' = 'revoked', 'reopening takes the report link down');
  perform t.as_admin();
  perform t.ok((select completed_at is null and completed_by_name is null and status = 'approved' from change_orders where id = cid) and (select done_name = 'Pat PM' and done_thumb = after1 from change_order_lines where id = l2),
    'a reopened change order can have its photos replaced by the office');

  -- the office closes out the typed one in a single step; voiding still works afterwards
  perform t.as_user(u_o);
  perform co_line_done(lt, jsonb_build_object('photo_thumb', after2));
  perform change_order_complete(typed);
  update change_orders set status = 'void' where id = typed;
  perform t.ok((select contract_amount = contract + 770 from jobs where id = job) and jsonb_array_length(walk_get(job)->'closeout') = 2, 'a voided change order comes out of the contract and off the close-out list');
  perform t.as_admin();
  raise notice 'ALL CHECKS PASSED';
end $$;
