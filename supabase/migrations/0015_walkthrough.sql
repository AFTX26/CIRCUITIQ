-- The field walkthrough. On a job's plan (or with no plan, as a plain photo log) anyone working the job drops marks:
--   device  a symbol from the item list where a switch, plug or light goes (the electrical walkthrough plan)
--   change  an extra the customer asked for, priced from the company's list, usually with a photo
--   issue   something to correct, with a photo and a note, open until resolved
--   photo   a progress photo (a crew's arrival and end-of-day photos carry their work order)
-- The marked "change" items become a change order with one line per item, photo and location included, and that
-- change order is sent for signature like any other. Customer prices are shown only to roles that see money;
-- crews and field employees pick the item and never see its price. All access goes through the functions here.

create table public.walk_items (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null default public.my_company() references public.companies(id) on delete cascade,
  name text not null check (length(trim(name)) > 0), category text not null default 'Other',
  symbol text not null default 'circle:' check (symbol ~ '^(circle|square|diamond|tri):.{0,3}$'),
  unit text not null default 'ea', price numeric(10,2) not null default 0 check (price >= 0),
  position int not null default 0, active boolean not null default true, created_at timestamptz not null default now()
);
create index walk_items_company on public.walk_items (company_id);
alter table public.walk_items enable row level security;
create policy read on public.walk_items for select to authenticated using (company_id = (select my_company()) and (select my_role()) in ('owner','estimator','pm','accounting'));
create policy ins on public.walk_items for insert to authenticated with check (company_id = (select my_company()) and (select my_role()) in ('owner','estimator','pm'));
create policy upd on public.walk_items for update to authenticated using (company_id = (select my_company()) and (select my_role()) in ('owner','estimator','pm')) with check (company_id = (select my_company()));
create policy del on public.walk_items for delete to authenticated using (company_id = (select my_company()) and (select my_role()) in ('owner','estimator','pm'));

create table public.walk_marks (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies(id) on delete cascade,
  job_id uuid not null references public.jobs(id) on delete cascade,
  file_id uuid references public.job_files(id) on delete set null,     -- the plan it sits on; null = not on a plan
  page int not null default 1 check (page >= 1),
  x numeric(7,5) check (x between 0 and 1), y numeric(7,5) check (y between 0 and 1),
  kind text not null default 'device' check (kind in ('device','change','issue','photo')),
  tag text not null default '' check (tag in ('','arrival','progress')),
  item_id uuid references public.walk_items(id) on delete set null,
  symbol text not null default 'circle:', label text not null default '',
  qty numeric(8,2) not null default 1 check (qty > 0), unit_price numeric(10,2) not null default 0,
  location text not null default '', note text not null default '',
  photo_path text, photo_thumb text check (photo_thumb is null or (photo_thumb like 'data:image/%' and length(photo_thumb) < 200000)),
  status text not null default 'open' check (status in ('open','resolved')),
  work_order_id uuid references public.work_orders(id) on delete set null,
  change_order_id uuid references public.change_orders(id) on delete set null,
  created_by uuid default auth.uid(), created_name text not null default '', created_at timestamptz not null default now()
);
create index walk_marks_job on public.walk_marks (job_id);
create index walk_marks_file on public.walk_marks (file_id);
create index walk_marks_item on public.walk_marks (item_id);
create index walk_marks_wo on public.walk_marks (work_order_id);
create index walk_marks_co on public.walk_marks (change_order_id);
alter table public.walk_marks enable row level security;   -- no policies: read and written only through the functions below

create table public.change_order_lines (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies(id) on delete cascade,
  change_order_id uuid not null references public.change_orders(id) on delete cascade,
  position int not null default 0, description text not null, location text not null default '', note text not null default '',
  qty numeric(8,2) not null default 1, unit_price numeric(10,2) not null default 0, amount numeric(12,2) not null default 0,
  photo_thumb text, mark_id uuid references public.walk_marks(id) on delete set null
);
create index change_order_lines_co on public.change_order_lines (change_order_id);
create index change_order_lines_mark on public.change_order_lines (mark_id);
alter table public.change_order_lines enable row level security;
create policy read on public.change_order_lines for select to authenticated using (company_id = (select my_company()) and (select my_role()) in ('owner','estimator','pm','accounting'));

-- How the caller may use a job's walkthrough: office, field (in-house employee), crew (a crew lead with a live work
-- order on the job), or not at all.
create function public._walk_access(p_job uuid) returns text language sql stable security definer set search_path = public as $$
  select case when my_role() in ('owner','estimator','pm','scheduler','accounting') then 'office' when my_role() = 'employee' then 'field'
    when my_role() = 'crew_lead' and exists (select 1 from work_orders w where w.job_id = j.id and w.crew_id = my_crew() and w.status not in ('draft','void')) then 'crew' end
  from jobs j where j.id = p_job and j.company_id = my_company()
$$;

-- The item list for the palette. The first time an office user opens it, the company gets a standard starter list
-- (edit names and prices under Settings, Lists). Prices come back only for roles that see money.
create function public.walk_items_list() returns jsonb language plpgsql security definer set search_path = public as $$
declare co uuid := my_company(); v_prices boolean := has_role('owner','estimator','pm','accounting');
begin
  if co is null then raise exception 'Not available.' using errcode = '42501'; end if;
  if has_role('owner','estimator','pm') and not exists (select 1 from walk_items where company_id = co) then
    insert into walk_items (company_id, category, name, symbol, price, position)
    select co, x.category, x.name, x.symbol, x.price, row_number() over () from (values
      ('Receptacles', 'Add duplex receptacle', 'circle:R', 95), ('Receptacles', 'Add GFCI receptacle', 'circle:GFI', 135), ('Receptacles', 'Add weatherproof GFCI', 'circle:WP', 165),
      ('Receptacles', 'Add floor receptacle', 'circle:FL', 285), ('Receptacles', 'Add quad receptacle', 'circle:Q', 135), ('Receptacles', 'Add USB receptacle', 'circle:USB', 145),
      ('Receptacles', 'Add 240V circuit and receptacle', 'circle:240', 425),
      ('Switches', 'Add single-pole switch', 'square:S', 95), ('Switches', 'Add 3-way switch', 'square:S3', 165), ('Switches', 'Add 4-way switch', 'square:S4', 145),
      ('Switches', 'Add dimmer', 'square:D', 135), ('Switches', 'Add fan control', 'square:FC', 125),
      ('Lighting', 'Add recessed can', 'diamond:C', 125), ('Lighting', 'Add surface light box', 'diamond:L', 110), ('Lighting', 'Add pendant box', 'diamond:P', 125),
      ('Lighting', 'Add under-cabinet light', 'diamond:UC', 165), ('Lighting', 'Add exterior light box', 'diamond:EX', 135), ('Lighting', 'Add ceiling fan box and brace', 'diamond:F', 165),
      ('Lighting', 'Add bath exhaust fan', 'diamond:EF', 245),
      ('Low voltage', 'Add data drop', 'tri:D', 115), ('Low voltage', 'Add TV drop', 'tri:TV', 115), ('Low voltage', 'Add doorbell', 'tri:DB', 125), ('Low voltage', 'Add speaker prewire', 'tri:SP', 95),
      ('Power and safety', 'Add smoke/CO detector', 'square:SC', 145), ('Power and safety', 'Add dedicated 20A circuit', 'square:20A', 325), ('Power and safety', 'Add EV charger circuit', 'square:EV', 950),
      ('Other', 'Relocate a device', 'circle:RL', 85), ('Other', 'Other (describe it)', 'circle:', 0)) x(category, name, symbol, price);
  end if;
  return (select coalesce(jsonb_agg(jsonb_build_object('id', id, 'name', name, 'category', category, 'symbol', symbol, 'unit', unit, 'price', case when v_prices then price end) order by position, name), '[]')
          from walk_items where company_id = co and active);
end $$;

-- Everything the walkthrough screen needs for one job.
create function public.walk_get(p_job uuid) returns jsonb language plpgsql stable security definer set search_path = public as $$
declare v_access text := _walk_access(p_job); v_prices boolean := has_role('owner','estimator','pm','accounting');
begin
  if v_access is null then raise exception 'Job not found.' using errcode = '42501'; end if;
  return jsonb_build_object('access', v_access, 'prices', v_prices, 'can_write', has_role('owner','estimator','pm','scheduler') , 'me', auth.uid(),
    'job', (select jsonb_build_object('id', j.id, 'number', j.number, 'name', j.name, 'address', j.address, 'city', j.city, 'customer', (select name from customers c where c.id = j.customer_id)) from jobs j where j.id = p_job),
    'plans', (select coalesce(jsonb_agg(jsonb_build_object('id', f.id, 'name', f.name, 'path', f.path) order by f.created_at), '[]') from job_files f where f.job_id = p_job and f.kind = 'plan'),
    'work_orders', (select coalesce(jsonb_agg(jsonb_build_object('id', w.id, 'number', w.number, 'phase', w.phase, 'status', w.status)), '[]') from work_orders w
                    where w.job_id = p_job and w.status not in ('draft','void') and (v_access <> 'crew' or w.crew_id = my_crew()) and v_access <> 'field'),
    'marks', (select coalesce(jsonb_agg(jsonb_build_object('id', m.id, 'file_id', m.file_id, 'page', m.page, 'x', m.x, 'y', m.y, 'kind', m.kind, 'tag', m.tag, 'item_id', m.item_id, 'symbol', m.symbol,
        'label', m.label, 'qty', m.qty, 'unit_price', case when v_prices then m.unit_price end, 'location', m.location, 'note', m.note, 'photo_path', m.photo_path, 'photo_thumb', m.photo_thumb,
        'status', m.status, 'work_order_id', m.work_order_id, 'change_order_id', m.change_order_id,
        'change_order', (select jsonb_build_object('number', c.number, 'status', c.status) from change_orders c where c.id = m.change_order_id),
        'by', m.created_name, 'mine', m.created_by = auth.uid(), 'at', m.created_at) order by m.created_at), '[]')
      from walk_marks m where m.job_id = p_job));
end $$;

-- Add a mark (no id) or change one (id). People in the office who run jobs can change any mark; everyone else only
-- their own. A mark that is already on a change order is frozen. The price always comes from the item list unless
-- someone who sees prices sets it.
create function public.walk_save(p_job uuid, p jsonb) returns uuid language plpgsql security definer set search_path = public as $$
declare v_access text := _walk_access(p_job); co uuid := my_company(); v_all boolean := has_role('owner','estimator','pm','scheduler'); v_prices boolean := has_role('owner','estimator','pm','accounting');
  m walk_marks; it walk_items; v_id uuid := nullif(p->>'id', '')::uuid; v_kind text := coalesce(nullif(p->>'kind', ''), 'device');
  v_file uuid := nullif(p->>'file_id', '')::uuid; v_wo uuid := nullif(p->>'work_order_id', '')::uuid; v_path text := nullif(p->>'photo_path', '');
begin
  if v_access is null then raise exception 'Job not found.' using errcode = '42501'; end if;
  if v_kind not in ('device','change','issue','photo') then raise exception 'Unknown kind of mark.'; end if;
  if v_file is not null and not exists (select 1 from job_files f where f.id = v_file and f.job_id = p_job and f.kind = 'plan') then raise exception 'That plan isn''t on this job.'; end if;
  if v_wo is not null and not exists (select 1 from work_orders w where w.id = v_wo and w.job_id = p_job and (v_access <> 'crew' or w.crew_id = my_crew())) then raise exception 'That work order isn''t on this job.'; end if;
  if v_path is not null and v_path not like co::text || '/%' then raise exception 'That photo isn''t in this company''s files.'; end if;
  if nullif(p->>'item_id', '') is not null then
    select * into it from walk_items where id = (p->>'item_id')::uuid and company_id = co;
    if not found then raise exception 'That item isn''t on the list.'; end if;
  end if;
  if v_kind = 'change' and it.id is null and length(trim(coalesce(p->>'label', ''))) = 0 then raise exception 'Choose what the change is.'; end if;
  if v_id is null then
    insert into walk_marks (company_id, job_id, file_id, page, x, y, kind, tag, item_id, symbol, label, qty, unit_price, location, note, photo_path, photo_thumb, work_order_id, created_name)
    values (co, p_job, v_file, coalesce((p->>'page')::int, 1), (p->>'x')::numeric, (p->>'y')::numeric, v_kind, coalesce(p->>'tag', ''), it.id, coalesce(it.symbol, 'circle:'),
      coalesce(nullif(trim(p->>'label'), ''), it.name, ''), coalesce((p->>'qty')::numeric, 1),
      case when v_kind <> 'change' then 0 when v_prices and p ? 'unit_price' and p->>'unit_price' is not null then (p->>'unit_price')::numeric else coalesce(it.price, 0) end,
      left(trim(coalesce(p->>'location', '')), 200), left(trim(coalesce(p->>'note', '')), 1000), v_path, p->>'photo_thumb', v_wo, my_name())
    returning id into v_id;
    return v_id;
  end if;
  select * into m from walk_marks where id = v_id and job_id = p_job;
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

create function public.walk_delete(p_id uuid) returns void language plpgsql security definer set search_path = public as $$
declare m walk_marks;
begin
  select * into m from walk_marks where id = p_id and company_id = my_company();
  if not found or _walk_access(m.job_id) is null then raise exception 'That mark is gone.'; end if;
  if not has_role('owner','estimator','pm','scheduler') and m.created_by is distinct from auth.uid() then raise exception 'Only the office or the person who added this can remove it.'; end if;
  if m.change_order_id is not null then raise exception 'This item is already on a change order.'; end if;
  delete from walk_marks where id = p_id;
end $$;

-- Turn the walkthrough's change items into a change order: one line per item with its photo, location and price.
create function public.change_order_from_walk(p_job uuid, p_title text, p_ids uuid[]) returns uuid language plpgsql security definer set search_path = public as $$
declare co uuid := my_company(); v uuid; n int;
begin
  perform _need('owner','pm','estimator');
  if not exists (select 1 from jobs where id = p_job and company_id = co) then raise exception 'Job not found.'; end if;
  select count(*) into n from walk_marks where id = any(p_ids) and job_id = p_job and kind = 'change' and change_order_id is null;
  if n = 0 or n <> coalesce(array_length(p_ids, 1), 0) then raise exception 'Choose change items from this job that aren''t on a change order yet.'; end if;
  insert into change_orders (job_id, title, description, amount)
  values (p_job, coalesce(nullif(trim(p_title), ''), 'Walkthrough changes'), n || ' item' || case when n = 1 then '' else 's' end || ' from the site walkthrough on ' || to_char(now() at time zone 'America/Chicago', 'FMMonth FMDD, YYYY') || '.',
    (select sum(round(qty * unit_price, 2)) from walk_marks where id = any(p_ids)))
  returning id into v;
  insert into change_order_lines (company_id, change_order_id, position, description, location, note, qty, unit_price, amount, photo_thumb, mark_id)
  select co, v, row_number() over (order by m.created_at), m.label, m.location, m.note, m.qty, m.unit_price, round(m.qty * m.unit_price, 2), m.photo_thumb, m.id from walk_marks m where m.id = any(p_ids);
  update walk_marks set change_order_id = v where id = any(p_ids);
  return v;
end $$;

-- The signing page shows the lines (with photos) when the change order has them.
create or replace function public.change_order_send(p_id uuid) returns text language plpgsql security definer set search_path = public as $$
declare co change_orders; j jobs; c companies; v_token text;
begin
  perform _need('owner','pm','estimator');
  select * into co from change_orders where id = p_id and company_id = my_company();
  if not found then raise exception 'Change order not found.'; end if;
  if co.status not in ('draft','sent') then raise exception 'This change order is %.', co.status; end if;
  select * into j from jobs where id = co.job_id; select * into c from companies where id = co.company_id;
  update sign_links set revoked_at = now() where kind = 'change_order' and ref_id = co.id and signed_at is null and revoked_at is null;
  insert into sign_links (company_id, kind, ref_id, snapshot) values (co.company_id, 'change_order', co.id, jsonb_build_object(
    'title', 'Change order ' || co.number || ': ' || co.title, 'description', co.description, 'amount', co.amount,
    'job', j.name, 'address', j.address, 'contract_amount', j.contract_amount,
    'lines', (select coalesce(jsonb_agg(jsonb_build_object('description', l.description, 'location', l.location, 'note', l.note, 'qty', l.qty, 'unit_price', l.unit_price, 'amount', l.amount, 'photo', l.photo_thumb) order by l.position), '[]')
              from change_order_lines l where l.change_order_id = co.id),
    'company', jsonb_build_object('name', c.name, 'phone', c.phone, 'email', c.email, 'address', c.address, 'license_no', c.license_no)))
  returning token into v_token;
  perform set_config('app.co_decide', '1', true);
  update change_orders set status = 'sent' where id = co.id;
  perform set_config('app.co_decide', '', true);
  return v_token;
end $$;

-- A crew lead may open (not change) the plans and photos of a job they have a work order on.
create or replace function public._file_ok(p_name text, p_write boolean) returns boolean language plpgsql stable security definer set search_path = public as $$
declare f text[] := storage.foldername(p_name); v_role text := my_role();
begin
  if v_role is null or array_length(f, 1) < 3 or f[1] <> my_company()::text then return false; end if;
  if f[2] = 'jobs' then
    return (v_role in ('owner','estimator','pm','scheduler','accounting','employee') and exists (select 1 from jobs where id::text = f[3] and company_id = my_company()))
        or (v_role = 'crew_lead' and not p_write and exists (select 1 from work_orders w where w.job_id::text = f[3] and w.crew_id = my_crew() and w.status not in ('draft','void')));
  elsif f[2] = 'wo' then
    return exists (select 1 from work_orders w where w.id::text = f[3] and _can_see_wo(w.id));
  elsif f[2] = 'crews' then
    return (v_role in ('owner','pm','scheduler','accounting') and exists (select 1 from crews where id::text = f[3] and company_id = my_company()))
        or (v_role = 'crew_lead' and f[3] = my_crew()::text);
  end if;
  return false;
end $$;

revoke execute on function public._walk_access(uuid) from public, anon, authenticated;
revoke execute on function public.walk_items_list(), public.walk_get(uuid), public.walk_save(uuid, jsonb), public.walk_delete(uuid), public.change_order_from_walk(uuid, text, uuid[]) from public, anon;
grant execute on function public.walk_items_list(), public.walk_get(uuid), public.walk_save(uuid, jsonb), public.walk_delete(uuid), public.change_order_from_walk(uuid, text, uuid[]) to authenticated, service_role;
revoke all on public.walk_items, public.walk_marks, public.change_order_lines from anon;
