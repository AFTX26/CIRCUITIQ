-- 0053: a materials price list, assemblies built from it, and the price book tied to assemblies. Change what a box
-- or a roll of wire costs once and every assembly that uses it re-costs itself. An estimate can list the materials
-- it takes, ready to turn into a purchase order.

create table public.materials (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null default public.my_company() references public.companies(id) on delete cascade,
  name text not null check (length(trim(name)) > 0), sku text not null default '', unit text not null default 'ea',
  cost numeric(12,4) not null default 0 check (cost >= 0),
  vendor_id uuid references public.vendors(id) on delete set null,
  active boolean not null default true, cost_updated_at timestamptz not null default now(), created_at timestamptz not null default now()
);
create index materials_company on public.materials (company_id, name);
create index materials_vendor on public.materials (vendor_id);
create table public.assembly_parts (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null default public.my_company() references public.companies(id) on delete cascade,
  assembly_id uuid not null references public.assemblies(id) on delete cascade,
  material_id uuid not null references public.materials(id) on delete cascade,
  qty numeric(10,3) not null check (qty > 0),
  unique (assembly_id, material_id)
);
create index assembly_parts_material on public.assembly_parts (material_id);
create index assembly_parts_company on public.assembly_parts (company_id);
alter table public.materials enable row level security;
alter table public.assembly_parts enable row level security;
create policy read on public.materials for select to authenticated using (company_id = (select my_company()) and (select my_role()) in ('owner','estimator','pm','scheduler','accounting'));
create policy ins on public.materials for insert to authenticated with check (company_id = (select my_company()) and (select my_role()) in ('owner','estimator','pm'));
create policy upd on public.materials for update to authenticated using (company_id = (select my_company()) and (select my_role()) in ('owner','estimator','pm')) with check (company_id = (select my_company()));
create policy del on public.materials for delete to authenticated using (company_id = (select my_company()) and (select my_role()) in ('owner','estimator','pm'));
create policy read on public.assembly_parts for select to authenticated using (company_id = (select my_company()) and (select my_role()) in ('owner','estimator','pm','scheduler','accounting'));
create policy ins on public.assembly_parts for insert to authenticated with check (company_id = (select my_company()) and (select my_role()) in ('owner','estimator','pm'));
create policy upd on public.assembly_parts for update to authenticated using (company_id = (select my_company()) and (select my_role()) in ('owner','estimator','pm')) with check (company_id = (select my_company()));
create policy del on public.assembly_parts for delete to authenticated using (company_id = (select my_company()) and (select my_role()) in ('owner','estimator','pm'));
revoke all on public.materials, public.assembly_parts from anon;

alter table public.price_items add column assembly_id uuid references public.assemblies(id) on delete set null;
create index price_items_assembly on public.price_items (assembly_id);

-- An assembly with parts costs what its parts cost. One with no parts keeps the figure typed on it.
create function public._assembly_recost(p_assembly uuid) returns void language sql security definer set search_path = public as $$
  update assemblies a set material_cost = round(x.c, 2)
  from (select sum(p.qty * m.cost) c from assembly_parts p join materials m on m.id = p.material_id where p.assembly_id = p_assembly) x
  where a.id = p_assembly and x.c is not null and a.material_cost is distinct from round(x.c, 2)
$$;
create function public._assembly_parts_changed() returns trigger language plpgsql security definer set search_path = public as $$
declare a assemblies; m materials;
begin
  if tg_op <> 'DELETE' then
    select * into a from assemblies where id = new.assembly_id; select * into m from materials where id = new.material_id;
    if a.company_id is distinct from new.company_id or m.company_id is distinct from new.company_id then raise exception 'That assembly or material wasn''t found.'; end if;
    perform _assembly_recost(new.assembly_id);
  end if;
  if tg_op <> 'INSERT' then perform _assembly_recost(old.assembly_id); end if;
  return null;
end $$;
create trigger assembly_parts_changed after insert or update or delete on public.assembly_parts for each row execute function public._assembly_parts_changed();
create function public._material_cost_changed() returns trigger language plpgsql security definer set search_path = public as $$
begin
  if new.cost is distinct from old.cost then
    update materials set cost_updated_at = now() where id = new.id;
    perform _assembly_recost(p.assembly_id) from assembly_parts p where p.material_id = new.id;
  end if;
  return null;
end $$;
create trigger material_cost_changed after update of cost on public.materials for each row execute function public._material_cost_changed();

-- Set each price-book item's cost from the assembly it is tied to: the assembly's material plus its hours at the labor cost given.
create function public.price_book_recost(p_labor_cost numeric) returns int language plpgsql security definer set search_path = public as $$
declare n int;
begin
  perform _need('owner','estimator','pm');
  if p_labor_cost is null or p_labor_cost < 0 or p_labor_cost > 1000 then raise exception 'Enter what an hour of labor costs you.'; end if;
  update price_items i set cost = round(a.material_cost + a.labor_hours * p_labor_cost, 2) from assemblies a where a.id = i.assembly_id and i.company_id = my_company() and a.company_id = i.company_id
    and i.cost is distinct from round(a.material_cost + a.labor_hours * p_labor_cost, 2);
  get diagnostics n = row_count;
  return n;
end $$;

-- The materials an estimate takes: each included line's assembly parts, times the line's quantity, added up by phase.
create function public.estimate_materials(p_estimate uuid) returns jsonb language plpgsql stable security definer set search_path = public as $$
declare co uuid := my_company();
begin
  perform _need('owner','estimator','pm','scheduler','accounting');
  if not exists (select 1 from estimates where id = p_estimate and company_id = co) then raise exception 'That estimate wasn''t found.'; end if;
  return jsonb_build_object(
    'lines', (select coalesce(jsonb_agg(jsonb_build_object('phase', x.phase, 'material_id', x.id, 'name', x.name, 'sku', x.sku, 'unit', x.unit, 'qty', x.qty, 'cost', x.cost, 'vendor_id', x.vendor_id, 'vendor', x.vendor) order by x.phase, x.name), '[]')
      from (select l.phase, m.id, m.name, m.sku, m.unit, m.cost, m.vendor_id, (select v.name from vendors v where v.id = m.vendor_id) vendor, sum(l.qty * p.qty) qty
        from estimate_lines l join assembly_parts p on p.assembly_id = l.assembly_id join materials m on m.id = p.material_id
        where l.estimate_id = p_estimate and l.included and l.qty > 0 group by l.phase, m.id) x),
    'without_parts', (select count(*) from estimate_lines l where l.estimate_id = p_estimate and l.included and l.qty > 0 and l.material_cost > 0
      and not exists (select 1 from assembly_parts p where p.assembly_id = l.assembly_id)));
end $$;

revoke execute on function public._assembly_recost(uuid), public._assembly_parts_changed(), public._material_cost_changed() from public, anon, authenticated;
revoke execute on function public.price_book_recost(numeric), public.estimate_materials(uuid) from public, anon;
grant execute on function public.price_book_recost(numeric), public.estimate_materials(uuid) to authenticated, service_role;
