-- Marking work complete is the request for payment: the office is told so.
do $$
declare u_l uuid; w work_orders;
begin
  perform t.as_admin();
  select id into u_l from auth.users where email = 'lead1@crew.test';
  begin
    select * into w from work_orders where crew_id = (select crew_id from profiles where id = u_l) order by created_at limit 1;
    update work_orders set status = 'scheduled', checklist = '[]', completed_at = null where id = w.id;
    delete from walk_marks where kind = 'room' and job_id = w.job_id;
    update companies set require_photos_on_complete = false where id = w.company_id;
    perform t.as_user(u_l); perform wo_complete(w.id, 'All done.');
    perform t.as_admin();
    perform t.ok((select status = 'complete' from work_orders where id = w.id) and exists (select 1 from notifications where title like 'Payment requested: WO-%' and body like '%asked to be paid%' and link = '/work-orders/' || w.id),
      'finishing the work tells the office payment was requested');
    perform t.ok(_wo_label((select x from work_orders x where x.id = w.id)) like '%rough-in,%' or _wo_label((select x from work_orders x where x.id = w.id)) like '%trim,%', 'rough-in and trim keep their names in notices');
    raise exception 'undo';
  exception when others then if sqlerrm <> 'undo' then raise; end if; end;
  raise notice 'ALL CHECKS PASSED';
end $$;
