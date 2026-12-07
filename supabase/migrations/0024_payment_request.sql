-- Request for payment. When a crew or individual finishes, marking the work complete is their request to be paid:
-- the office is told payment was requested and reviews the finished photos, room by room, against the photos taken
-- on arrival, then schedules the post-work inspection. Also: a flat-amount work order is named for what it is.
create or replace function public._wo_label(w public.work_orders) returns text language sql immutable as
$$ select 'WO-' || w.number || ' ' || case w.phase when 'rough' then 'rough-in' when 'trim' then 'trim' else 'work' end || ', ' || w.address $$;

create or replace function public.wo_complete(p_id uuid, p_note text default '') returns void language plpgsql security definer set search_path = public as $$
declare w work_orders := _wo_crew(p_id); co companies;
begin
  if w.status not in ('scheduled','rework') then raise exception 'Only scheduled work can be marked complete (this order is %).', replace(w.status, '_', ' '); end if;
  if exists (select 1 from jsonb_array_elements(w.checklist) x where not coalesce((x->>'done')::boolean, false)) then
    raise exception 'Finish the checklist first.'; end if;
  select * into co from companies where id = w.company_id;
  if co.require_photos_on_complete and not exists (select 1 from work_order_files where work_order_id = p_id and kind = 'photo'
       and created_at >= coalesce((select max(at) from activity where entity = 'work_order' and entity_id = p_id and action = 'rework'), '-infinity')) then
    raise exception 'Add at least one photo of the finished work.'; end if;
  update work_orders set status = 'complete', completed_at = now(), completed_note = left(trim(coalesce(p_note, '')), 2000) where id = p_id returning * into w;
  perform _log(w.company_id, 'work_order', p_id, 'completed', jsonb_build_object('note', w.completed_note));
  perform _wo_tell_office(w, 'Payment requested: ' || _wo_label(w), 'The work is finished and ' || coalesce(nullif(my_name(), ''), 'the crew') || ' asked to be paid. Review the photos and schedule the post-work inspection.');
end $$;
