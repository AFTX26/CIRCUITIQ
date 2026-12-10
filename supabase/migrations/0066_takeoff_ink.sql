-- 0066: markup on the plans. Freehand pen and highlighter strokes and short text notes drawn on a sheet with an
-- Apple Pencil, a finger or a mouse. They sit on the sheet beside the measurements and don't change any quantity.

create table public.takeoff_ink (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies(id) on delete cascade,
  sheet_id uuid not null references public.takeoff_sheets(id) on delete cascade,
  kind text not null check (kind in ('pen','highlight','note')),
  color text not null default '#D92D20' check (color ~ '^#[0-9A-Fa-f]{6}$'),
  points jsonb not null check (jsonb_typeof(points) = 'array' and jsonb_array_length(points) between 1 and 3000),
  body text not null default '', created_name text not null default '', created_at timestamptz not null default now()
);
create index takeoff_ink_sheet on public.takeoff_ink (sheet_id, created_at);
alter table public.takeoff_ink enable row level security;   -- reached only through the functions below
revoke all on public.takeoff_ink from anon, authenticated;

create function public.takeoff_ink_list(p_job uuid) returns jsonb language plpgsql stable security definer set search_path = public as $$
declare co uuid := my_company();
begin
  if _takeoff_access(p_job) is null then raise exception 'Job not found.' using errcode = '42501'; end if;
  return (select coalesce(jsonb_agg(jsonb_build_object('id', k.id, 'sheet_id', k.sheet_id, 'kind', k.kind, 'color', k.color, 'points', k.points, 'body', k.body, 'by', k.created_name) order by k.created_at, k.id), '[]')
    from takeoff_ink k join takeoff_sheets s on s.id = k.sheet_id where s.company_id = co and (s.job_id = p_job or s.lead_id = p_job));
end $$;
-- p: sheet_id, kind, color, points [[x, y], …] in the sheet's own units, body (a note's text).
create function public.takeoff_ink_save(p jsonb) returns uuid language plpgsql security definer set search_path = public as $$
declare s takeoff_sheets; k text := p->>'kind'; n int; v_body text := left(trim(coalesce(p->>'body', '')), 300); v_id uuid;
begin
  s := _takeoff_sheet((p->>'sheet_id')::uuid);
  if k is null or k not in ('pen','highlight','note') then raise exception 'Pick the pen, the highlighter or a note.'; end if;
  n := case when jsonb_typeof(p->'points') = 'array' then jsonb_array_length(p->'points') else 0 end;
  if n < (case when k = 'note' then 1 else 2 end) or n > 3000 or (k = 'note' and n <> 1) or length((p->'points')::text) > 120000
     or exists (select 1 from jsonb_array_elements(p->'points') x where jsonb_typeof(x) <> 'array' or jsonb_array_length(x) <> 2 or jsonb_typeof(x->0) <> 'number' or jsonb_typeof(x->1) <> 'number')
    then raise exception 'Draw it on the sheet first.'; end if;
  if k = 'note' and length(v_body) = 0 then raise exception 'Type the note.'; end if;
  if (select count(*) from takeoff_ink where sheet_id = s.id) >= 2000 then raise exception 'This sheet has all the markup it can hold. Erase some first.'; end if;
  insert into takeoff_ink (company_id, sheet_id, kind, color, points, body, created_name)
  values (s.company_id, s.id, k, case when coalesce(p->>'color', '') ~ '^#[0-9A-Fa-f]{6}$' then p->>'color' else '#D92D20' end, p->'points', case when k = 'note' then v_body else '' end, my_name()) returning id into v_id;
  return v_id;
end $$;
create function public.takeoff_ink_delete(p_ids uuid[]) returns int language plpgsql security definer set search_path = public as $$
declare k takeoff_ink; n int := 0;
begin
  for k in select * from takeoff_ink where id = any(p_ids) and company_id = my_company() loop
    perform _takeoff_sheet(k.sheet_id); delete from takeoff_ink where id = k.id; n := n + 1;
  end loop;
  return n;
end $$;

revoke execute on function public.takeoff_ink_list(uuid), public.takeoff_ink_save(jsonb), public.takeoff_ink_delete(uuid[]) from public, anon;
grant execute on function public.takeoff_ink_list(uuid), public.takeoff_ink_save(jsonb), public.takeoff_ink_delete(uuid[]) to authenticated, service_role;
