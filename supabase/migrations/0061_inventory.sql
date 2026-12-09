-- 0061: inventory. What is on the shelf and on each truck, by material. Stock comes in (received), goes out to a job
-- (which costs the job at the material's cost), comes back, moves between places, and is corrected by a count.
-- A material with a reorder point shows on the reorder list when it runs low.

alter table public.materials add column reorder_point numeric(12,2) not null default 0 check (reorder_point >= 0),
  add column reorder_qty numeric(12,2) not null default 0 check (reorder_qty >= 0);

create table public.stock_locations (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null default my_company() references public.companies(id) on delete cascade,
  name text not null check (length(trim(name)) > 0), kind text not null default 'shop' check (kind in ('shop','truck','other')),
  active boolean not null default true, created_at timestamptz not null default now(),
  unique (company_id, name)
);
create table public.stock_moves (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies(id) on delete cascade,
  material_id uuid not null references public.materials(id) on delete restrict,
  location_id uuid not null references public.stock_locations(id) on delete restrict,
  kind text not null check (kind in ('receive','issue','return','adjust','transfer')),
  qty numeric(12,2) not null check (qty <> 0),   -- plus is into the location, minus is out of it
  unit_cost numeric(12,4) not null default 0,
  job_id uuid references public.jobs(id) on delete set null, job_cost_id uuid references public.job_costs(id) on delete set null,
  pair_id uuid, note text not null default '', moved_name text not null default '', created_by uuid default auth.uid(), created_at timestamptz not null default now()
);
create index stock_moves_material on public.stock_moves (company_id, material_id, location_id);
create index stock_moves_recent on public.stock_moves (company_id, created_at desc);
create index stock_moves_job on public.stock_moves (job_id);
alter table public.stock_locations enable row level security; alter table public.stock_moves enable row level security;
revoke all on public.stock_locations, public.stock_moves from anon;
revoke insert, update, delete on public.stock_moves from authenticated;   -- moves are made by stock_move() only, and never edited
create policy read on public.stock_locations for select to authenticated using (company_id = (select my_company()) and (select my_role()) in ('owner','pm','scheduler','accounting'));
create policy ins on public.stock_locations for insert to authenticated with check (company_id = (select my_company()) and (select my_role()) in ('owner','pm','scheduler'));
create policy upd on public.stock_locations for update to authenticated using (company_id = (select my_company()) and (select my_role()) in ('owner','pm','scheduler')) with check (company_id = (select my_company()));
create policy read on public.stock_moves for select to authenticated using (company_id = (select my_company()) and (select my_role()) in ('owner','pm','scheduler','accounting'));

-- Every material that is stocked, has a reorder point, or is active: on hand in all and by place, its value, and whether it is low.
create function public.inventory_list() returns jsonb language plpgsql security definer set search_path = public as $$
declare co uuid := my_company();
begin
  perform _need('owner','pm','scheduler','accounting');
  if not exists (select 1 from stock_locations where company_id = co) then insert into stock_locations (company_id, name, kind) values (co, 'Shop', 'shop'); end if;
  return jsonb_build_object(
    'locations', (select coalesce(jsonb_agg(jsonb_build_object('id', l.id, 'name', l.name, 'kind', l.kind, 'active', l.active) order by (l.kind <> 'shop'), l.name), '[]') from stock_locations l where l.company_id = co),
    'items', (select coalesce(jsonb_agg(jsonb_build_object('id', m.id, 'name', m.name, 'sku', m.sku, 'unit', m.unit, 'cost', m.cost, 'vendor_id', m.vendor_id, 'vendor', v.name, 'active', m.active,
        'reorder_point', m.reorder_point, 'reorder_qty', m.reorder_qty, 'on_hand', coalesce(s.total, 0), 'value', round(coalesce(s.total, 0) * m.cost, 2),
        'low', m.active and m.reorder_point > 0 and coalesce(s.total, 0) <= m.reorder_point, 'by', coalesce(s.by, '{}'::jsonb)) order by m.name), '[]')
      from materials m left join vendors v on v.id = m.vendor_id
      left join lateral (select sum(q) as total, jsonb_object_agg(location_id, q) filter (where q <> 0) as by from (select location_id, sum(qty) as q from stock_moves where material_id = m.id group by location_id) z) s on true
      where m.company_id = co and (m.active or coalesce(s.total, 0) <> 0)));
end $$;

-- One movement of stock. p: kind, material_id, location_id, qty (always positive, except a count: the counted amount),
-- job_id (issue, return), to_location_id (transfer), unit_cost (receive; also updates the material's cost), note.
create function public.stock_move(p jsonb) returns uuid language plpgsql security definer set search_path = public as $$
declare co uuid := my_company(); v_kind text := p->>'kind'; m materials; l stock_locations; l2 stock_locations; j jobs; v_qty numeric := round((p->>'qty')::numeric, 2); v_have numeric; v_id uuid; v_pair uuid; v_cost uuid;
  v_note text := left(trim(coalesce(p->>'note', '')), 300); v_unit numeric; v_amt numeric;
begin
  perform _need('owner','pm','scheduler');
  if v_kind is null or v_kind not in ('receive','issue','return','adjust','transfer') then raise exception 'Choose what happened to the stock.'; end if;
  select * into m from materials where id = nullif(p->>'material_id', '')::uuid and company_id = co;
  if not found then raise exception 'Choose a material.'; end if;
  select * into l from stock_locations where id = nullif(p->>'location_id', '')::uuid and company_id = co;
  if not found then raise exception 'Choose where the stock is.'; end if;
  if v_qty is null or (v_kind <> 'adjust' and v_qty <= 0) or (v_kind = 'adjust' and v_qty < 0) then raise exception 'Enter a quantity.'; end if;
  perform 1 from materials where id = m.id for update;
  select coalesce(sum(qty), 0) into v_have from stock_moves where material_id = m.id and location_id = l.id;
  if v_kind = 'receive' then
    v_unit := coalesce(nullif(p->>'unit_cost', '')::numeric, m.cost);
    if v_unit < 0 then raise exception 'The cost can''t be negative.'; end if;
    insert into stock_moves (company_id, material_id, location_id, kind, qty, unit_cost, note, moved_name) values (co, m.id, l.id, 'receive', v_qty, v_unit, v_note, my_name()) returning id into v_id;
    if v_unit > 0 and v_unit <> m.cost then update materials set cost = v_unit, cost_updated_at = now() where id = m.id; end if;
  elsif v_kind = 'adjust' then   -- a count: qty is what is really there
    if v_qty = v_have then raise exception 'That is what the system already shows.'; end if;
    insert into stock_moves (company_id, material_id, location_id, kind, qty, unit_cost, note, moved_name) values (co, m.id, l.id, 'adjust', v_qty - v_have, m.cost, coalesce(nullif(v_note, ''), 'Count'), my_name()) returning id into v_id;
  elsif v_kind = 'transfer' then
    select * into l2 from stock_locations where id = nullif(p->>'to_location_id', '')::uuid and company_id = co;
    if not found or l2.id = l.id then raise exception 'Choose where it is going.'; end if;
    if v_qty > v_have then raise exception 'Only % % of % at %.', trim(to_char(v_have, 'FM999999990.##')), m.unit, m.name, l.name; end if;
    v_pair := gen_random_uuid();
    insert into stock_moves (company_id, material_id, location_id, kind, qty, unit_cost, pair_id, note, moved_name) values (co, m.id, l.id, 'transfer', -v_qty, m.cost, v_pair, v_note, my_name()) returning id into v_id;
    insert into stock_moves (company_id, material_id, location_id, kind, qty, unit_cost, pair_id, note, moved_name) values (co, m.id, l2.id, 'transfer', v_qty, m.cost, v_pair, v_note, my_name());
  else   -- issue to a job, or a return from one
    select * into j from jobs where id = nullif(p->>'job_id', '')::uuid and company_id = co;
    if not found then raise exception 'Choose the job.'; end if;
    if v_kind = 'issue' and v_qty > v_have then raise exception 'Only % % of % at %.', trim(to_char(v_have, 'FM999999990.##')), m.unit, m.name, l.name; end if;
    v_amt := round(v_qty * m.cost, 2) * case when v_kind = 'issue' then 1 else -1 end;
    if v_amt <> 0 then
      insert into job_costs (company_id, job_id, phase, kind, vendor, description, amount)
      values (co, j.id, case when j.is_service then 'service' else coalesce(nullif(p->>'phase', ''), 'rough') end, 'material', 'From stock',
        left(case when v_kind = 'issue' then '' else 'Returned: ' end || trim(to_char(v_qty, 'FM999999990.##')) || ' ' || m.unit || ' ' || m.name, 200), v_amt) returning id into v_cost;
    end if;
    insert into stock_moves (company_id, material_id, location_id, kind, qty, unit_cost, job_id, job_cost_id, note, moved_name)
    values (co, m.id, l.id, v_kind, case when v_kind = 'issue' then -v_qty else v_qty end, m.cost, j.id, v_cost, v_note, my_name()) returning id into v_id;
  end if;
  return v_id;
end $$;

revoke execute on function public.inventory_list(), public.stock_move(jsonb) from public, anon;
grant execute on function public.inventory_list(), public.stock_move(jsonb) to authenticated, service_role;
