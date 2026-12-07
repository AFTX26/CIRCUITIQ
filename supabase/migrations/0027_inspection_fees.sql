-- Inspection fees in one place for the people who pay them: every pre-work and post-work inspection that carries a
-- fee, who walked it, whether it is signed off and whether the fee has been paid.
create function public.work_inspection_fees() returns jsonb language plpgsql stable security definer set search_path = public as $$
begin
  perform _need('owner','pm','accounting');
  return (select coalesce(jsonb_agg(jsonb_build_object('id', i.id, 'kind', i.kind, 'status', i.status, 'fee', i.fee, 'fee_paid_at', i.fee_paid_at, 'scheduled_for', i.scheduled_for, 'signed_at', i.signed_at,
      'who', coalesce(nullif(p.full_name, ''), p.email), 'crew', c.name, 'crew_id', c.id, 'job_id', i.job_id, 'job', j.name, 'work_order_id', i.work_order_id,
      'work_order', (select 'WO-' || w.number from work_orders w where w.id = i.work_order_id)) order by (i.fee_paid_at is not null), i.signed_at desc nulls first, i.scheduled_for desc), '[]')
    from work_inspections i join jobs j on j.id = i.job_id left join profiles p on p.id = i.assigned_to left join crews c on c.id = p.crew_id
    where i.company_id = my_company() and i.fee > 0);
end $$;
revoke execute on function public.work_inspection_fees() from public, anon;
grant execute on function public.work_inspection_fees() to authenticated, service_role;
