-- The schedule's warnings, wherever a date is set. wo_schedule_check() says what putting a work order on given days
-- would run into, without changing anything: its crew already on other work, the work it follows not finished (or the
-- gap after it not kept), and work that follows it starting too early. wo_links_get() is what a work order follows,
-- what follows it, and what it could be linked after, for the work order's own page.
create function public.wo_schedule_check(p_id uuid, p_start date, p_end date default null) returns jsonb language plpgsql stable security definer set search_path = public as $$
declare w work_orders; v_end date := coalesce(p_end, p_start); out jsonb := '[]'; r record;
begin
  perform _need('owner','pm','scheduler','accounting');
  select * into w from work_orders where id = p_id and company_id = my_company();
  if not found then raise exception 'Work order not found.'; end if;
  if p_start is null or v_end < p_start then return out; end if;
  for r in select o.number, _wo_label(o) as label, s.d1, s.d2 from work_orders o cross join lateral _wo_span(o) s
           where o.company_id = w.company_id and o.crew_id = w.crew_id and o.id <> w.id and o.status in ('sent','accepted','date_proposed','scheduled','complete','rework') and s.d1 <= v_end and s.d2 >= p_start order by s.d1 limit 5 loop
    out := out || to_jsonb((select name from crews where id = w.crew_id) || ' is already on WO-' || r.number || ' (' || r.label || ') ' || to_char(r.d1, 'Mon FMDD') || case when r.d2 <> r.d1 then ' to ' || to_char(r.d2, 'Mon FMDD') else '' end || '.');
  end loop;
  for r in select o.number, _wo_label(o) as label, s.d2, x.lag from (
             select l.before_id as id, l.lag_days as lag from wo_links l where l.after_id = w.id
             union all select o2.id, 0 from work_orders o2 where w.phase = 'trim' and o2.job_id = w.job_id and o2.phase = 'rough' and o2.id <> w.id and not exists (select 1 from wo_links l where l.after_id = w.id and l.before_id = o2.id)) x
           join work_orders o on o.id = x.id cross join lateral _wo_span(o) s where o.status not in ('void','declined','expired','draft') and s.d2 is not null and p_start <= s.d2 + x.lag order by s.d2 loop
    out := out || to_jsonb('It follows WO-' || r.number || ' (' || r.label || '), which finishes ' || to_char(r.d2, 'Mon FMDD') || case when r.lag > 0 then ', and is meant to start at least ' || r.lag || ' day' || case when r.lag = 1 then '' else 's' end || ' after that' else '' end || '.');
  end loop;
  for r in select o.number, _wo_label(o) as label, s.d1 from wo_links l join work_orders o on o.id = l.after_id cross join lateral _wo_span(o) s
           where l.before_id = w.id and o.status not in ('void','declined','expired','invoiced','paid') and s.d1 is not null and s.d1 <= v_end + l.lag_days order by s.d1 loop
    out := out || to_jsonb('WO-' || r.number || ' (' || r.label || ') follows it and starts ' || to_char(r.d1, 'Mon FMDD') || '.');
  end loop;
  return out;
end $$;

create function public.wo_links_get(p_id uuid) returns jsonb language plpgsql stable security definer set search_path = public as $$
declare w work_orders;
begin
  perform _need('owner','pm','scheduler','accounting');
  select * into w from work_orders where id = p_id and company_id = my_company();
  if not found then raise exception 'Work order not found.'; end if;
  return jsonb_build_object('can_edit', has_role('owner','pm','scheduler'),
    'follows', (select coalesce(jsonb_agg(jsonb_build_object('id', o.id, 'number', o.number, 'label', _wo_label(o), 'job', o.job_name, 'start', s.d1, 'end', s.d2, 'lag', l.lag_days, 'late', (select d1 from _wo_span(w)) <= s.d2 + l.lag_days) order by s.d2), '[]')
      from wo_links l join work_orders o on o.id = l.before_id cross join lateral _wo_span(o) s where l.after_id = w.id),
    'then', (select coalesce(jsonb_agg(jsonb_build_object('id', o.id, 'number', o.number, 'label', _wo_label(o), 'job', o.job_name, 'start', s.d1, 'end', s.d2, 'lag', l.lag_days, 'late', s.d1 <= (select d2 from _wo_span(w)) + l.lag_days) order by s.d1), '[]')
      from wo_links l join work_orders o on o.id = l.after_id cross join lateral _wo_span(o) s where l.before_id = w.id),
    'options', (select coalesce(jsonb_agg(jsonb_build_object('id', o.id, 'number', o.number, 'label', _wo_label(o), 'job', o.job_name, 'same_job', o.job_id = w.job_id) order by (o.job_id = w.job_id) desc, o.number desc), '[]')
      from (select * from work_orders o where o.company_id = w.company_id and o.id <> w.id and o.status not in ('void','declined','expired') and not exists (select 1 from wo_links l where l.after_id = w.id and l.before_id = o.id)
            order by (o.job_id = w.job_id) desc, o.number desc limit 200) o));
end $$;

revoke execute on function public.wo_schedule_check(uuid, date, date), public.wo_links_get(uuid) from public, anon;
grant execute on function public.wo_schedule_check(uuid, date, date), public.wo_links_get(uuid) to authenticated, service_role;
