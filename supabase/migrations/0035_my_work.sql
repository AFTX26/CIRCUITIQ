-- Everyone's home page shows their work on a map and on a calendar. my_work() is the one list behind both: what the
-- person signed in is doing or has been assigned, and, for the office, the company's schedule. Each row is something
-- at a place on a day: a work order, a pre-work or post-work inspection, a city inspection, a day of scheduled work, a
-- site visit or a lead to follow up. It returns everything still open, plus whatever falls between the two dates.
--   crew lead        their crew's work orders, and inspections they are assigned to walk
--   field employee   their scheduled days, and inspections and visits assigned to them
--   office           all of it for the company (leads only for the roles that work leads); "mine" marks what is
--                    assigned to the person or on a job they manage
create function public.my_work(p_from date, p_to date) returns jsonb language plpgsql stable security definer set search_path = public as $$
declare co uuid := my_company(); r text := my_role(); me uuid := auth.uid(); v_crew uuid := my_crew(); v_office boolean; v_sales boolean;
begin
  if co is null or r is null then raise exception 'Not available.' using errcode = '42501'; end if;
  if p_from is null or p_to is null or p_to < p_from or p_to - p_from > 400 then raise exception 'Choose the dates.'; end if;
  v_office := r in ('owner','pm','scheduler','accounting'); v_sales := r in ('owner','estimator','pm');
  return (select coalesce(jsonb_agg(to_jsonb(x) order by x.d1 nulls last, x.at nulls last, x.title), '[]') from (
    select * from (
      select 'work_order'::text as kind, w.id, 'WO-' || w.number || ' ' || case w.phase when 'rough' then 'Rough-in' when 'trim' then 'Trim-out' else 'Other work' end as title, w.job_name as sub, w.address, w.city,
        coalesce(w.scheduled_start, w.proposed_start, w.target_start) as d1,
        greatest(coalesce(w.scheduled_start, w.proposed_start, w.target_start), coalesce(w.scheduled_end, case when w.scheduled_start is null and w.proposed_start is null then w.target_end end, coalesce(w.scheduled_start, w.proposed_start, w.target_start))) as d2,
        null::timestamptz as at, w.status, w.status in ('sent','accepted','date_proposed','scheduled','complete','rework') as active, (r = 'crew_lead' or j.pm_id = me) as mine,
        case when r = 'crew_lead' then '' else c.name end as who, w.job_id, w.id as work_order_id, null::uuid as lead_id
      from work_orders w join jobs j on j.id = w.job_id join crews c on c.id = w.crew_id
      where w.company_id = co and w.status not in ('draft','declined','expired','void') and (v_office or (r = 'crew_lead' and w.crew_id = v_crew))
      union all
      select 'work_inspection', i.id, case i.kind when 'pre' then 'Pre-work inspection' else 'Post-work inspection' end, j.name, j.address, j.city, (i.scheduled_for at time zone 'America/Chicago')::date, (i.scheduled_for at time zone 'America/Chicago')::date,
        i.scheduled_for, i.status, i.status = 'scheduled', i.assigned_to = me, coalesce(nullif(p.full_name, ''), p.email), i.job_id, i.work_order_id, null::uuid
      from work_inspections i join jobs j on j.id = i.job_id join profiles p on p.id = i.assigned_to where i.company_id = co and (v_office or i.assigned_to = me)
      union all
      select 'inspection', i.id, 'City inspection: ' || i.kind, j.name, j.address, j.city, i.scheduled_for, i.scheduled_for, null::timestamptz, i.result, i.result = 'pending', j.pm_id = me, i.inspector, i.job_id, i.work_order_id, null::uuid
      from inspections i join jobs j on j.id = i.job_id where i.company_id = co and v_office and i.scheduled_for is not null
      union all
      select 'schedule', s.id, case when s.task <> '' then s.task else 'Scheduled work' end, j.name, j.address, j.city, s.work_date, s.work_date, null::timestamptz, case when s.done then 'done' else 'scheduled' end,
        (not s.done and s.work_date >= current_date - 1), s.employee_id = me, coalesce(nullif(p.full_name, ''), p.email), s.job_id, null::uuid, null::uuid
      from schedule_items s join jobs j on j.id = s.job_id join profiles p on p.id = s.employee_id where s.company_id = co and (v_office or s.employee_id = me)
      union all
      select 'visit', v.id, case v.kind when 'site_visit' then 'Site visit' when 'walkthrough' then 'Walkthrough' when 'meeting' then 'Meeting' else 'Call' end, l.title, l.address, l.city, (v.at at time zone 'America/Chicago')::date, (v.at at time zone 'America/Chicago')::date,
        v.at, case when v.done then 'done' else 'scheduled' end, not v.done, (v.assigned_to = me or l.estimator_id = me), coalesce((select coalesce(nullif(p.full_name, ''), p.email) from profiles p where p.id = v.assigned_to), ''), null::uuid, null::uuid, v.lead_id
      from lead_visits v join leads l on l.id = v.lead_id where v.company_id = co and (v_sales or v.assigned_to = me)
      union all
      select 'follow_up', l.id, 'Follow up', l.title, l.address, l.city, l.next_follow_up, l.next_follow_up, null::timestamptz, 'open', true, l.estimator_id = me, coalesce((select coalesce(nullif(p.full_name, ''), p.email) from profiles p where p.id = l.estimator_id), ''), null::uuid, null::uuid, l.id
      from leads l where l.company_id = co and v_sales and l.next_follow_up is not null and l.closed_at is null
    ) a where a.active or (a.d1 <= p_to and a.d2 >= p_from) order by a.active desc, a.d1 desc nulls last limit 1500) x);
end $$;
revoke execute on function public.my_work(date, date) from public, anon;
grant execute on function public.my_work(date, date) to authenticated, service_role;
