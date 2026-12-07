-- The plan walkthrough works on a lead as well as on a job: the same symbols, change items, issues and photos, on
-- the lead's plans. The walkthrough functions take the lead's id where they take a job's. When the lead becomes a
-- job, its marks move to the job and sit on the job's copy of the same plan.
alter table public.walk_marks alter column job_id drop not null;
alter table public.walk_marks add column lead_id uuid references public.leads(id) on delete cascade,
  add column lead_file_id uuid references public.lead_files(id) on delete set null,
  add constraint walk_marks_owner check (job_id is not null or lead_id is not null);
create index walk_marks_lead on public.walk_marks (lead_id);
create index walk_marks_lead_file on public.walk_marks (lead_file_id);

-- On a lead: the sales roles (owner, estimator, PM).
create or replace function public._walk_access(p_job uuid) returns text language sql stable security definer set search_path = public as $$
  select coalesce((select case when my_role() in ('owner','estimator','pm','scheduler','accounting') then 'office' when my_role() = 'employee' then 'field'
      when my_role() = 'crew_lead' and exists (select 1 from work_orders w where w.job_id = j.id and w.crew_id = my_crew() and w.status not in ('draft','void')) then 'crew' end
    from jobs j where j.id = p_job and j.company_id = my_company()),
    (select 'office' from leads l where l.id = p_job and l.company_id = my_company() and my_role() in ('owner','estimator','pm')))
$$;

create or replace function public.walk_get(p_job uuid) returns jsonb language plpgsql stable security definer set search_path = public as $$
declare v_access text := _walk_access(p_job); v_prices boolean := has_role('owner','estimator','pm','accounting'); v_lead boolean := not exists (select 1 from jobs where id = p_job);
begin
  if v_access is null then raise exception 'Job not found.' using errcode = '42501'; end if;
  return jsonb_build_object('access', v_access, 'prices', v_prices, 'can_write', has_role('owner','estimator','pm','scheduler') , 'me', auth.uid(), 'lead', v_lead,
    'job', coalesce((select jsonb_build_object('id', j.id, 'number', j.number, 'name', j.name, 'address', j.address, 'city', j.city, 'customer', (select name from customers c where c.id = j.customer_id)) from jobs j where j.id = p_job),
      (select jsonb_build_object('id', l.id, 'number', null, 'name', l.title, 'address', l.address, 'city', l.city, 'customer', (select name from customers c where c.id = l.customer_id)) from leads l where l.id = p_job)),
    'plans', case when v_lead then (select coalesce(jsonb_agg(jsonb_build_object('id', f.id, 'name', f.name, 'path', f.path) order by f.created_at), '[]') from lead_files f where f.lead_id = p_job and f.kind = 'plan')
      else (select coalesce(jsonb_agg(jsonb_build_object('id', f.id, 'name', f.name, 'path', f.path) order by f.created_at), '[]') from job_files f where f.job_id = p_job and f.kind = 'plan') end,
    'work_orders', (select coalesce(jsonb_agg(jsonb_build_object('id', w.id, 'number', w.number, 'phase', w.phase, 'status', w.status)), '[]') from work_orders w
                    where w.job_id = p_job and w.status not in ('draft','void') and (v_access <> 'crew' or w.crew_id = my_crew()) and v_access <> 'field'),
    'marks', (select coalesce(jsonb_agg(jsonb_build_object('id', m.id, 'file_id', coalesce(m.file_id, m.lead_file_id), 'page', m.page, 'x', m.x, 'y', m.y, 'kind', m.kind, 'tag', m.tag, 'item_id', m.item_id, 'symbol', m.symbol,
        'label', m.label, 'qty', m.qty, 'unit_price', case when v_prices then m.unit_price end, 'location', m.location, 'note', m.note, 'photo_path', m.photo_path, 'photo_thumb', m.photo_thumb,
        'status', m.status, 'work_order_id', m.work_order_id, 'change_order_id', m.change_order_id,
        'change_order', (select jsonb_build_object('number', c.number, 'status', c.status) from change_orders c where c.id = m.change_order_id),
        'by', m.created_name, 'mine', m.created_by = auth.uid(), 'at', m.created_at) order by m.created_at), '[]')
      from walk_marks m where m.job_id = p_job or (v_lead and m.lead_id = p_job)),
    'closeout', (select coalesce(jsonb_agg(jsonb_build_object('id', c.id, 'number', c.number, 'title', c.title, 'completed_at', c.completed_at, 'completed_by', c.completed_by_name,
        'lines', (select coalesce(jsonb_agg(jsonb_build_object('id', l.id, 'position', l.position, 'description', l.description, 'location', l.location, 'note', l.note, 'qty', l.qty,
            'amount', case when v_prices then l.amount end, 'mark_id', l.mark_id, 'before', l.photo_thumb, 'after', l.done_thumb, 'after_path', l.done_path, 'done_note', l.done_note,
            'done_at', l.done_at, 'done_by', l.done_name, 'mine', l.done_by = auth.uid()) order by l.position), '[]')
          from change_order_lines l where l.change_order_id = c.id)) order by c.number), '[]')
      from change_orders c where c.job_id = p_job and c.status = 'approved'));
end $$;

create or replace function public.walk_save(p_job uuid, p jsonb) returns uuid language plpgsql security definer set search_path = public as $$
declare v_access text := _walk_access(p_job); co uuid := my_company(); v_all boolean := has_role('owner','estimator','pm','scheduler'); v_prices boolean := has_role('owner','estimator','pm','accounting');
  m walk_marks; it walk_items; v_id uuid := nullif(p->>'id', '')::uuid; v_kind text := coalesce(nullif(p->>'kind', ''), 'device'); v_lead boolean := not exists (select 1 from jobs where id = p_job);
  v_file uuid := nullif(p->>'file_id', '')::uuid; v_wo uuid := nullif(p->>'work_order_id', '')::uuid; v_path text := nullif(p->>'photo_path', '');
begin
  if v_access is null then raise exception 'Job not found.' using errcode = '42501'; end if;
  if v_kind not in ('device','change','issue','photo') then raise exception 'Unknown kind of mark.'; end if;
  if v_file is not null and not exists (select 1 from job_files f where f.id = v_file and f.job_id = p_job and f.kind = 'plan')
     and not (v_lead and exists (select 1 from lead_files f where f.id = v_file and f.lead_id = p_job and f.kind = 'plan')) then raise exception 'That plan isn''t on this job.'; end if;
  if v_wo is not null and not exists (select 1 from work_orders w where w.id = v_wo and w.job_id = p_job and (v_access <> 'crew' or w.crew_id = my_crew())) then raise exception 'That work order isn''t on this job.'; end if;
  if v_path is not null and v_path not like co::text || '/%' then raise exception 'That photo isn''t in this company''s files.'; end if;
  if nullif(p->>'item_id', '') is not null then
    select * into it from walk_items where id = (p->>'item_id')::uuid and company_id = co;
    if not found then raise exception 'That item isn''t on the list.'; end if;
  end if;
  if v_kind = 'change' and it.id is null and length(trim(coalesce(p->>'label', ''))) = 0 then raise exception 'Choose what the change is.'; end if;
  if v_id is null then
    insert into walk_marks (company_id, job_id, lead_id, file_id, lead_file_id, page, x, y, kind, tag, item_id, symbol, label, qty, unit_price, location, note, photo_path, photo_thumb, work_order_id, created_name)
    values (co, case when v_lead then null else p_job end, case when v_lead then p_job end, case when v_lead then null else v_file end, case when v_lead then v_file end,
      coalesce((p->>'page')::int, 1), (p->>'x')::numeric, (p->>'y')::numeric, v_kind, coalesce(p->>'tag', ''), it.id, coalesce(it.symbol, 'circle:'),
      coalesce(nullif(trim(p->>'label'), ''), it.name, ''), coalesce((p->>'qty')::numeric, 1),
      case when v_kind <> 'change' then 0 when v_prices and p ? 'unit_price' and p->>'unit_price' is not null then (p->>'unit_price')::numeric else coalesce(it.price, 0) end,
      left(trim(coalesce(p->>'location', '')), 200), left(trim(coalesce(p->>'note', '')), 1000), v_path, p->>'photo_thumb', v_wo, my_name())
    returning id into v_id;
    return v_id;
  end if;
  select * into m from walk_marks where id = v_id and (job_id = p_job or (v_lead and lead_id = p_job));
  if not found then raise exception 'That mark is gone.'; end if;
  if not v_all and m.created_by is distinct from auth.uid() then raise exception 'Only the office or the person who added this can change it.'; end if;
  if m.change_order_id is not null then raise exception 'This item is already on a change order.'; end if;
  update walk_marks set
    x = case when p ? 'x' then (p->>'x')::numeric else x end, y = case when p ? 'y' then (p->>'y')::numeric else y end,
    kind = case when p ? 'kind' then v_kind else kind end,
    item_id = case when p ? 'item_id' then it.id else item_id end, symbol = case when p ? 'item_id' then coalesce(it.symbol, 'circle:') else symbol end,
    label = case when p ? 'label' or p ? 'item_id' then coalesce(nullif(trim(p->>'label'), ''), it.name, label) else label end,
    qty = case when p ? 'qty' then (p->>'qty')::numeric else qty end,
    unit_price = case when coalesce(case when p ? 'kind' then v_kind end, kind) <> 'change' then 0
      when v_prices and p ? 'unit_price' and p->>'unit_price' is not null then (p->>'unit_price')::numeric
      when p ? 'item_id' or (p ? 'kind' and kind <> 'change') then coalesce(it.price, (select price from walk_items i where i.id = walk_marks.item_id), 0) else unit_price end,
    location = case when p ? 'location' then left(trim(coalesce(p->>'location', '')), 200) else location end, note = case when p ? 'note' then left(trim(coalesce(p->>'note', '')), 1000) else note end,
    photo_path = case when p ? 'photo_path' then v_path else photo_path end, photo_thumb = case when p ? 'photo_thumb' then p->>'photo_thumb' else photo_thumb end,
    status = case when p ? 'status' and p->>'status' in ('open','resolved') then p->>'status' else status end
  where id = v_id;
  return v_id;
end $$;

create or replace function public.walk_delete(p_id uuid) returns void language plpgsql security definer set search_path = public as $$
declare m walk_marks;
begin
  select * into m from walk_marks where id = p_id and company_id = my_company();
  if not found or _walk_access(coalesce(m.job_id, m.lead_id)) is null then raise exception 'That mark is gone.'; end if;
  if not has_role('owner','estimator','pm','scheduler') and m.created_by is distinct from auth.uid() then raise exception 'Only the office or the person who added this can remove it.'; end if;
  if m.change_order_id is not null then raise exception 'This item is already on a change order.'; end if;
  delete from walk_marks where id = p_id;
end $$;

-- A job made from a lead starts with the lead's plans and files, and with its walkthrough.
create or replace function public._job_from_lead() returns trigger language plpgsql security definer set search_path = public as $$
begin
  if new.lead_id is not null then
    insert into job_files (company_id, job_id, kind, name, path, size, uploaded_by)
    select f.company_id, new.id, f.kind, f.name, f.path, f.size, f.uploaded_by from lead_files f where f.lead_id = new.lead_id and f.company_id = new.company_id;
    update walk_marks m set job_id = new.id, file_id = (select jf.id from job_files jf join lead_files lf on lf.path = jf.path where lf.id = m.lead_file_id and jf.job_id = new.id limit 1)
    where m.lead_id = new.lead_id and m.job_id is null and m.company_id = new.company_id;
  end if;
  return null;
end $$;
