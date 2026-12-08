-- 0051: materials on order count as committed cost on their job: each placed purchase order's total, less what the
-- vendor has already billed against it (that part is an actual cost by then). Closed and canceled orders commit nothing.
create function public.job_po_committed(p_job uuid default null) returns table (job_id uuid, committed numeric, orders int)
language sql stable security definer set search_path = public as $$
  select o.job_id, sum(greatest(o.total - coalesce((select sum(b.total) from bills b where b.po_id = o.id and b.status <> 'void'), 0), 0)), count(*)::int
  from purchase_orders o
  where o.company_id = my_company() and has_role('owner','pm','accounting') and o.job_id is not null and o.status in ('ordered','partial','received') and (p_job is null or o.job_id = p_job)
  group by o.job_id
$$;
revoke execute on function public.job_po_committed(uuid) from public, anon;
grant execute on function public.job_po_committed(uuid) to authenticated, service_role;
