-- The home screen: everything dashboard() returns, plus what's waiting on the office, today's work, the active jobs,
-- the latest activity, each customer's load and the money picture. Money appears only for roles that see money.
create function public.dashboard_home() returns jsonb language plpgsql stable security definer set search_path = public as $$
declare co uuid := my_company(); out jsonb := dashboard();   -- dashboard() refuses employees and crew leads
  v_money boolean := has_role('owner','pm','accounting'); v_ops boolean := has_role('owner','pm','scheduler','accounting'); v_sales boolean := has_role('owner','estimator','pm');
  d date := (now() at time zone coalesce((select timezone from companies where id = co), 'America/Chicago'))::date; m date := date_trunc('month', d)::date;
begin
  out := out || jsonb_build_object('today', d,
    'new_leads_30', (select count(*) from leads where company_id = co and created_at >= d - 30),
    'leads_by_stage', (select coalesce(jsonb_agg(jsonb_build_object('stage', s.name, 'color', s.color, 'is_won', s.is_won, 'count', (select count(*) from leads l where l.stage_id = s.id),
        'value', (select coalesce(sum(est_value), 0) from leads l where l.stage_id = s.id)) order by s.position), '[]') from lead_stages s where s.company_id = co and not s.is_lost),
    'leads_series', (select jsonb_agg(n order by w) from (select w, (select count(*) from leads l where l.company_id = co and l.created_at::date > d - 7 * (w + 1) and l.created_at::date <= d - 7 * w) n from generate_series(0, 7) w) s),
    'active_jobs', (select coalesce(jsonb_agg(x order by ord, num desc), '[]') from (
        select array_position(array['final','trim','rough_in','pre_construction'], j.status) ord, j.number num,
          jsonb_build_object('id', j.id, 'number', j.number, 'name', j.name, 'customer', c.name, 'city', j.city, 'status', j.status,
            'pct', case j.status when 'rough_in' then case when w.phase = 'rough' and w.status in ('complete','invoiced','paid') then 50 else 25 end
                                 when 'trim' then case when w.phase = 'trim' and w.status in ('complete','invoiced','paid') then 90 else 65 end when 'final' then 95 else 0 end,
            'wo', case when w.id is not null then jsonb_build_object('id', w.id, 'number', w.number, 'phase', w.phase, 'status', w.status, 'start', w.scheduled_start, 'end', w.scheduled_end, 'crew', cr.name) end,
            'late', coalesce(w.status = 'scheduled' and w.scheduled_end < d, false),
            'ready', exists (select 1 from job_phases p where p.job_id = j.id and p.ready and not exists (select 1 from work_orders x where x.job_id = j.id and x.phase = p.phase and x.status <> 'void'))) x
        from jobs j left join customers c on c.id = j.customer_id
          left join lateral (select * from work_orders w where w.job_id = j.id and w.status <> 'void' order by w.created_at desc limit 1) w on v_ops
          left join crews cr on cr.id = w.crew_id
        where j.company_id = co and j.status not in ('closed','canceled') order by 1, 2 desc limit 8) q),
    'active_jobs_total', (select count(*) from jobs where company_id = co and status not in ('closed','canceled')),
    'by_customer', (select coalesce(jsonb_agg(x order by (x->>'active_jobs')::int desc, (x->>'open_leads')::int desc, x->>'name'), '[]') from (
        select jsonb_build_object('id', c.id, 'name', c.name, 'kind', c.kind,
          'open_leads', (select count(*) from leads l where l.customer_id = c.id and l.closed_at is null),
          'active_jobs', (select count(*) from jobs j where j.customer_id = c.id and j.status not in ('closed','canceled'))) x
        from customers c where c.company_id = co and c.active) q
      where (x->>'active_jobs')::int + (x->>'open_leads')::int > 0),
    'feed', (select coalesce(jsonb_agg(x order by at desc), '[]') from (
        select a.at, jsonb_build_object('id', a.id, 'at', a.at, 'who', a.actor_name, 'entity', a.entity, 'entity_id', a.entity_id, 'action', a.action, 'detail', a.detail,
          'label', case a.entity when 'work_order' then (select 'WO-' || w.number || ' ' || initcap(w.phase) || ' · ' || j.name from work_orders w join jobs j on j.id = w.job_id where w.id = a.entity_id)
            when 'job' then (select 'J-' || j.number || ' ' || j.name from jobs j where j.id = a.entity_id) when 'estimate' then (select e.name from estimates e where e.id = a.entity_id)
            when 'crew' then (select cr.name from crews cr where cr.id = a.entity_id) end) x
        from activity a where a.company_id = co and a.entity in ('job','estimate','crew','work_order') and (a.entity <> 'work_order' or v_ops)
        order by a.at desc limit 8) q where x->>'label' is not null),
    'today_items', (select coalesce(jsonb_agg(x), '[]') from (
        select jsonb_build_object('kind', 'work_order', 'id', w.id, 'title', initcap(w.phase) || ' · ' || j.name, 'sub', cr.name || case when w.scheduled_end > d then ', through ' || to_char(w.scheduled_end, 'Mon FMDD') else '' end) x
          from work_orders w join jobs j on j.id = w.job_id join crews cr on cr.id = w.crew_id where v_ops and w.company_id = co and w.status = 'scheduled' and d between w.scheduled_start and w.scheduled_end
        union all select jsonb_build_object('kind', 'inspection', 'id', i.job_id, 'title', initcap(i.kind) || ' inspection · ' || j.name, 'sub', nullif(i.inspector, ''))
          from inspections i join jobs j on j.id = i.job_id where j.company_id = co and i.scheduled_for = d and i.result = 'pending'
        union all select jsonb_build_object('kind', 'task', 'id', s.job_id, 'title', p.full_name || ' · ' || j.name, 'sub', nullif(s.task, ''))
          from schedule_items s join jobs j on j.id = s.job_id join profiles p on p.id = s.employee_id where v_ops and s.company_id = co and s.work_date = d
        union all select jsonb_build_object('kind', 'follow_up', 'id', l.id, 'title', 'Follow up: ' || l.title, 'sub', (select name from customers c where c.id = l.customer_id))
          from leads l where v_sales and l.company_id = co and l.closed_at is null and l.next_follow_up = d) q));
  if v_sales then
    out := out || jsonb_build_object(
      'proposals_out', (select jsonb_build_object('n', count(*), 'value', coalesce(sum(total), 0)) from estimates where company_id = co and status = 'sent'),
      'follow_ups_due', (select count(*) from leads where company_id = co and closed_at is null and next_follow_up <= d),
      'win', (select jsonb_build_object('won', count(*) filter (where status = 'accepted'), 'decided', count(*) filter (where status in ('accepted','declined')))
              from estimates where company_id = co and status in ('accepted','declined') and coalesce(accepted_at, sent_at, created_at) >= date_trunc('year', d)));
  end if;
  if v_money then
    out := out || jsonb_build_object(
      'billed', (select jsonb_agg(coalesce((select sum(total) from invoices i where i.company_id = co and i.status in ('sent','paid') and i.issue_date >= (m - make_interval(months => k))::date and i.issue_date < (m - make_interval(months => k - 1))::date), 0) order by k desc) from generate_series(0, 5) k),
      'collected', (select jsonb_agg(coalesce((select sum(paid_amount) from invoices i where i.company_id = co and i.status = 'paid' and i.paid_on >= (m - make_interval(months => k))::date and i.paid_on < (m - make_interval(months => k - 1))::date), 0) order by k desc) from generate_series(0, 5) k),
      'overdue_invoices', (select count(*) from invoices where company_id = co and status = 'sent' and due_date < d),
      'pay_ready', (select count(*) from crew_invoices where company_id = co and status = 'confirmed'),
      'snapshot', (select jsonb_build_object(
          'not_started', jsonb_build_object('n', count(*) filter (where c.status = 'pre_construction'), 'contract', coalesce(sum(c.contract_amount) filter (where c.status = 'pre_construction'), 0), 'billed', coalesce(sum(c.billed) filter (where c.status = 'pre_construction'), 0)),
          'building', jsonb_build_object('n', count(*) filter (where c.status in ('rough_in','trim','final')), 'contract', coalesce(sum(c.contract_amount) filter (where c.status in ('rough_in','trim','final')), 0), 'billed', coalesce(sum(c.billed) filter (where c.status in ('rough_in','trim','final')), 0)),
          'all', jsonb_build_object('n', count(*), 'contract', coalesce(sum(c.contract_amount), 0), 'billed', coalesce(sum(c.billed), 0), 'received', coalesce(sum(c.received), 0)))
        from job_costing() c where c.status <> 'canceled'),
      'draft_estimates', (select jsonb_build_object('n', count(*), 'value', coalesce(sum(total), 0)) from estimates where company_id = co and status = 'draft'));
  end if;
  return out;
end $$;
revoke execute on function public.dashboard_home() from public, anon;
grant execute on function public.dashboard_home() to authenticated, service_role;
