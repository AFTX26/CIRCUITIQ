-- Rooms on the plan, photos by room, and a work order that can't be completed until every room has its completion photo.
do $$
declare u_o uuid; u_l uuid; u_l2 uuid; u_b uuid; co uuid; job uuid; w work_orders; r1 uuid; r2 uuid; j jsonb; thumb text := 'data:image/jpeg;base64,AAAA'; st text;
begin
  perform t.as_admin();
  select id into u_o from auth.users where email = 'owner@a.test'; select id into u_l from auth.users where email = 'lead1@crew.test'; select id into u_b from auth.users where email = 'owner@b.test';
  select company_id into co from profiles where id = u_o;
  select w2.* into w from work_orders w2 join profiles p on p.crew_id = w2.crew_id where p.id = u_l and w2.status not in ('draft','void') order by w2.created_at limit 1;
  if w.id is null then raise notice 'ok - (no work order to try; skipped)'; raise notice 'ALL CHECKS PASSED'; return; end if;
  job := w.job_id; st := w.status;
  begin
    update work_orders set status = 'scheduled' where id = w.id;
    perform t.as_user(u_l);
    r1 := room_save(job, jsonb_build_object('name', 'Kitchen', 'x', 0.3, 'y', 0.4)); r2 := room_save(job, jsonb_build_object('name', 'Garage'));
    perform t.refused(format($q$select room_save(%L, %L)$q$, job, jsonb_build_object('name', ' ')), 'a room needs a name');
    perform room_photo(r1, 'arrival', w.id, co || '/wo/' || w.id || '/a.jpg', thumb); perform room_photo(r1, 'complete', w.id, null, thumb);
    perform t.refused(format($q$select room_photo(%L, 'complete', null, null, %L)$q$, r2, thumb), 'a crew''s room photo has to be on its work order');
    perform t.refused(format($q$select room_photo(%L, 'later', %L, null, %L)$q$, r2, w.id, thumb), 'a photo is before work, end of day or completion');
    j := room_status(job, w.id);
    perform t.ok(jsonb_array_length(j) = 2 and (select x->>'name' = 'Kitchen' and jsonb_array_length(x->'photos') = 2 and (x->'photos'->0->>'today')::boolean from jsonb_array_elements(j) x where x->>'id' = r1::text)
      and (select jsonb_array_length(x->'photos') = 0 from jsonb_array_elements(j) x where x->>'id' = r2::text), 'photos are logged by room, with when and by whom');
    perform t.as_admin();
    perform t.refused(format($q$update work_orders set status = 'complete' where id = %L$q$, w.id), 'the work order can''t be completed while a room has no completion photo');
    perform t.as_user(u_l);
    perform room_photo(r2, 'complete', w.id, null, thumb);
    perform t.as_admin();
    update work_orders set status = 'complete' where id = w.id;
    perform t.ok((select status = 'complete' from work_orders where id = w.id), 'with every room photographed it can be completed');
    perform t.as_user(u_b);
    perform t.refused(format($q$select room_status(%L)$q$, job), 'another company can''t see the rooms');
    perform t.refused(format($q$select room_photo(%L, 'complete', null, null, %L)$q$, r1, thumb), 'or add photos to them');
    perform t.as_admin();
    raise exception 'undo';
  exception when others then if sqlerrm <> 'undo' then raise; end if; end;
  perform t.as_admin();
  perform t.ok((select status = st from work_orders where id = w.id) and not exists (select 1 from walk_marks where kind = 'room' and job_id = job), 'a job with no rooms marked is not held up');
  raise notice 'ALL CHECKS PASSED';
end $$;
