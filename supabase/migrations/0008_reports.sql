-- Job costing, the dashboard and crew scorecards. Each function checks the caller's role and company itself.

-- One row per job: budget, actual cost (in-house labor from the time clock, crew work orders, entered costs),
-- cost still committed on open work orders, billing, and the per-square-foot numbers the office watches.
create function public.job_costing(p_job uuid default null) returns table (
  job_id uuid, number int, name text, customer_id uuid, customer_name text, status text, sqft numeric, contract_amount numeric,
  budget_total numeric, actual_labor numeric, labor_hours numeric, actual_sub numeric, committed_sub numeric, actual_material numeric, actual_other numeric,
  actual_total numeric, billed numeric, received numeric, margin numeric, cost_per_sqft numeric, sub_cost_per_sqft numeric, price_per_sqft numeric, over_budget boolean)
language sql stable security definer set search_path = public as $$
  with j as (select * from jobs where company_id = my_company() and has_role('owner','pm','accounting') and (p_job is null or id = p_job)),
  b as (select job_id, sum(labor_amount + sub_amount + material_amount + other_amount) t from job_budget_lines where job_id in (select id from j) group by 1),
  l as (select job_id, sum(hours * hourly_cost) amt, sum(hours) hrs from time_entries where clock_out is not null and job_id in (select id from j) group by 1),
  w as (select job_id, sum(total_amount) filter (where status in ('invoiced','paid')) as done_amt,
               sum(total_amount) filter (where status in ('sent','accepted','date_proposed','scheduled','complete','rework')) as open_amt
        from work_orders where job_id in (select id from j) group by 1),
  c as (select job_id, sum(amount) filter (where kind = 'material') mat, sum(amount) filter (where kind = 'other') oth from job_costs where job_id in (select id from j) group by 1),
  i as (select job_id, sum(total) filter (where status in ('sent','paid')) billed, sum(paid_amount) filter (where status = 'paid') received from invoices where job_id in (select id from j) group by 1),
  x as (
    select j.id, j.number, j.name, j.customer_id, cu.name cname, j.status, j.sqft_under_roof sqft, j.contract_amount,
      coalesce(b.t, 0) budget, round(coalesce(l.amt, 0), 2) labor, coalesce(l.hrs, 0) hrs, coalesce(w.done_amt, 0) sub, coalesce(w.open_amt, 0) committed,
      coalesce(c.mat, 0) mat, coalesce(c.oth, 0) oth, coalesce(i.billed, 0) billed, coalesce(i.received, 0) received
    from j left join customers cu on cu.id = j.customer_id left join b on b.job_id = j.id left join l on l.job_id = j.id
      left join w on w.job_id = j.id left join c on c.job_id = j.id left join i on i.job_id = j.id)
  select id, number, name, customer_id, cname, status, sqft, contract_amount, budget, labor, hrs, sub, committed, mat, oth,
    labor + sub + mat + oth, billed, received, contract_amount - (labor + sub + committed + mat + oth),
    case when sqft > 0 then round((labor + sub + committed + mat + oth) / sqft, 2) else 0 end,
    case when sqft > 0 then round((sub + committed) / sqft, 2) else 0 end,
    case when sqft > 0 then round(contract_amount / sqft, 2) else 0 end,
    budget > 0 and (labor + sub + committed + mat + oth) > budget
  from x order by number desc
$$;

-- Budget against actual by phase for one job.
create function public.job_cost_by_phase(p_job uuid) returns table (phase text, budget numeric, actual_labor numeric, actual_sub numeric, committed_sub numeric, actual_material numeric, actual_other numeric)
language sql stable security definer set search_path = public as $$
  with ok as (select id from jobs where id = p_job and company_id = my_company() and has_role('owner','pm','accounting')),
  p as (select unnest(array['rough','trim','service','other']) phase)
  select p.phase,
    coalesce((select sum(labor_amount + sub_amount + material_amount + other_amount) from job_budget_lines where job_id in (select id from ok) and job_budget_lines.phase = p.phase), 0),
    coalesce((select round(sum(hours * hourly_cost), 2) from time_entries where job_id in (select id from ok) and clock_out is not null and time_entries.phase = p.phase), 0),
    coalesce((select sum(total_amount) from work_orders where job_id in (select id from ok) and work_orders.phase = p.phase and status in ('invoiced','paid')), 0),
    coalesce((select sum(total_amount) from work_orders where job_id in (select id from ok) and work_orders.phase = p.phase and status in ('sent','accepted','date_proposed','scheduled','complete','rework')), 0),
    coalesce((select sum(amount) from job_costs where job_id in (select id from ok) and job_costs.phase = p.phase and kind = 'material'), 0),
    coalesce((select sum(amount) from job_costs where job_id in (select id from ok) and job_costs.phase = p.phase and kind = 'other'), 0)
  from p where exists (select 1 from ok)
$$;

create function public.crew_scorecards() returns table (crew_id uuid, crew_name text, status text, blockers text[], sent int, accepted int, declined int, expired int,
  acceptance_rate numeric, completed int, on_time int, on_time_rate numeric, reworks int, inspections int, inspections_passed int, pass_rate numeric, paid_ytd numeric, scheduled_now int)
language sql stable security definer set search_path = public as $$
  with c as (select * from crews where company_id = my_company() and has_role('owner','pm','scheduler','accounting')),
  -- every answer a crew ever gave, from the log (a reassigned order still counts for the crew that answered it)
  ans as (select w.crew_id,
      count(*) filter (where a.action = 'sent') as n_sent, count(*) filter (where a.action in ('accepted','date_confirmed')) as n_acc,
      count(*) filter (where a.action = 'declined') as n_dec, count(*) filter (where a.action = 'expired') as n_exp
    from activity a join work_orders w on w.id = a.entity_id where a.entity = 'work_order' and w.company_id = my_company() group by 1),
  wk as (select crew_id, count(*) filter (where completed_at is not null) as n_done,
      count(*) filter (where completed_at is not null and scheduled_end is not null and (completed_at at time zone 'America/Chicago')::date <= scheduled_end) as n_ontime,
      sum(rework_count) as n_rework, count(*) filter (where status = 'scheduled') as n_sched
    from work_orders where company_id = my_company() and status <> 'void' group by 1),
  ins as (select w.crew_id, count(*) filter (where i.result <> 'pending') as n_ins, count(*) filter (where i.result = 'passed') as n_pass
    from inspections i join work_orders w on w.id = i.work_order_id where w.company_id = my_company() group by 1),
  pay as (select crew_id, sum(amount) amt from crew_invoices where company_id = my_company() and status = 'paid' and paid_at >= date_trunc('year', now()) group by 1)
  select c.id, c.name, c.status, crew_compliance(c.id), coalesce(ans.n_sent, 0)::int, coalesce(ans.n_acc, 0)::int, coalesce(ans.n_dec, 0)::int, coalesce(ans.n_exp, 0)::int,
    case when coalesce(ans.n_acc, 0) + coalesce(ans.n_dec, 0) + coalesce(ans.n_exp, 0) > 0 then round(100.0 * ans.n_acc / (ans.n_acc + ans.n_dec + ans.n_exp), 0) end,
    coalesce(wk.n_done, 0)::int, coalesce(wk.n_ontime, 0)::int, case when coalesce(wk.n_done, 0) > 0 then round(100.0 * wk.n_ontime / wk.n_done, 0) end,
    coalesce(wk.n_rework, 0)::int, coalesce(ins.n_ins, 0)::int, coalesce(ins.n_pass, 0)::int, case when coalesce(ins.n_ins, 0) > 0 then round(100.0 * ins.n_pass / ins.n_ins, 0) end,
    coalesce(pay.amt, 0), coalesce(wk.n_sched, 0)::int
  from c left join ans on ans.crew_id = c.id left join wk on wk.crew_id = c.id left join ins on ins.crew_id = c.id left join pay on pay.crew_id = c.id
  order by c.name
$$;

-- The owner dashboard. Money figures come back null for roles that don't see money.
create function public.dashboard() returns jsonb language plpgsql stable security definer set search_path = public as $$
declare v_co uuid := my_company(); v_money boolean := has_role('owner','pm','accounting'); v_ops boolean := has_role('owner','pm','scheduler','accounting'); out jsonb;
begin
  if v_co is null or my_role() in ('employee','crew_lead') then raise exception 'Not available.' using errcode = '42501'; end if;
  out := jsonb_build_object(
    'jobs_by_status', (select coalesce(jsonb_object_agg(status, n), '{}') from (select status, count(*) n from jobs where company_id = v_co group by 1) s),
    'leads_by_stage', (select coalesce(jsonb_agg(jsonb_build_object('stage', s.name, 'color', s.color, 'count', (select count(*) from leads l where l.stage_id = s.id), 'value', (select coalesce(sum(est_value), 0) from leads l where l.stage_id = s.id)) order by s.position), '[]')
                       from lead_stages s where s.company_id = v_co and not s.is_lost),
    'ready_unassigned', (select count(*) from job_phases p join jobs j on j.id = p.job_id where p.company_id = v_co and p.ready and j.status not in ('closed','canceled')
                          and not exists (select 1 from work_orders w where w.job_id = p.job_id and w.phase = p.phase and w.status <> 'void')));
  if v_ops then
    out := out || jsonb_build_object(
      'wo_by_status', (select coalesce(jsonb_object_agg(status, n), '{}') from (select status, count(*) n from work_orders where company_id = v_co and status <> 'void' group by 1) s),
      'awaiting_approval', (select count(*) from work_orders where company_id = v_co and status = 'complete'),
      'dates_to_confirm', (select count(*) from work_orders where company_id = v_co and status = 'date_proposed'),
      'no_answer', (select count(*) from work_orders where company_id = v_co and status in ('declined','expired')),
      'extras_requested', (select count(*) from work_order_adders where company_id = v_co and status = 'requested'),
      'docs_to_review', (select count(*) from crew_documents where company_id = v_co and status = 'submitted'),
      'crews_blocked', (select count(*) from crews where company_id = v_co and status = 'active' and array_length(crew_compliance(id), 1) > 0));
  end if;
  if v_money then
    out := out || jsonb_build_object(
      'backlog', (select coalesce(sum(greatest(c.contract_amount - c.billed, 0)), 0) from job_costing() c where c.status not in ('closed','canceled')),
      'receivables', (select coalesce(sum(total - paid_amount), 0) from invoices where company_id = v_co and status = 'sent'),
      'crew_pay_due', (select coalesce(sum(amount), 0) from crew_invoices where company_id = v_co and status in ('pending_confirm','confirmed','scheduled')),
      'over_budget', (select coalesce(jsonb_agg(jsonb_build_object('job_id', c.job_id, 'number', c.number, 'name', c.name, 'budget', c.budget_total, 'cost', c.actual_total + c.committed_sub)), '[]')
                      from job_costing() c where c.over_budget and c.status not in ('closed','canceled')),
      'margin_by_customer', (select coalesce(jsonb_agg(x order by (x->>'contract')::numeric desc), '[]') from (
          select jsonb_build_object('customer', coalesce(c.customer_name, 'No customer'), 'jobs', count(*), 'contract', sum(c.contract_amount),
            'cost', sum(c.actual_total + c.committed_sub), 'margin', sum(c.margin),
            'margin_pct', case when sum(c.contract_amount) > 0 then round(100 * sum(c.margin) / sum(c.contract_amount), 1) else 0 end) x
          from job_costing() c where c.status <> 'canceled' group by c.customer_name) q));
  end if;
  return out;
end $$;

-- Daily: tell the crew lead and the office about insurance certificates and licenses about to lapse or lapsed.
create function public.compliance_remind() returns int language plpgsql security definer set search_path = public as $$
declare r record; n int := 0; u uuid;
begin
  for r in
    select c.company_id, c.id crew_id, c.name crew_name, 'Insurance certificate' what, d.expires_on, (d.expires_on - current_date) days, co.reminder_days
    from crews c join companies co on co.id = c.company_id
    join lateral (select max(expires_on) expires_on from crew_documents where crew_id = c.id and kind = 'coi' and status = 'approved') d on d.expires_on is not null
    where c.status <> 'inactive' and co.require_coi
    union all
    select c.company_id, c.id, c.name, m.name || '''s license', m.license_expires, (m.license_expires - current_date), co.reminder_days
    from crews c join companies co on co.id = c.company_id join crew_members m on m.crew_id = c.id and m.active and m.license_expires is not null
    where c.status <> 'inactive' and co.require_licenses
  loop
    if r.days in (r.reminder_days, 14, 7, 1, 0) or (r.days < 0 and r.days % 7 = 0) then
      for u in select * from _wo_lead(r.crew_id) loop
        perform _notify(u, case when r.days < 0 then r.what || ' expired' else r.what || ' expires ' || to_char(r.expires_on, 'Mon FMDD') end,
          case when r.days < 0 then 'New work orders and payments are on hold until it''s renewed.' else 'Upload the renewal before then to keep work orders and payments moving.' end, '/crew/compliance');
      end loop;
      insert into notifications (company_id, user_id, title, body, link)
      select r.company_id, p.id, r.crew_name || ': ' || lower(r.what) || case when r.days < 0 then ' expired' else ' expires ' || to_char(r.expires_on, 'Mon FMDD') end, '', '/crews/' || r.crew_id
      from profiles p where p.company_id = r.company_id and p.active and p.role in ('owner','accounting');
      n := n + 1;
    end if;
  end loop;
  return n;
end $$;
