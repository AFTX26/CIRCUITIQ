-- 0054: safety and quality records. One log for toolbox talks, incidents, near misses, hazards and quality
-- deficiencies: what happened, where, who was there, what was done about it, and whether it is closed.
-- Anyone in the field can report; the office follows each one to a close.

create table public.site_records (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null default public.my_company() references public.companies(id) on delete cascade,
  kind text not null check (kind in ('toolbox_talk','incident','near_miss','hazard','deficiency')),
  job_id uuid references public.jobs(id) on delete set null,
  crew_id uuid references public.crews(id) on delete set null,          -- whose work it was, for a deficiency
  happened_on date not null default current_date,
  title text not null check (length(trim(title)) > 0),
  details text not null default '', people text not null default '',   -- who attended, or who was involved
  severity text not null default '' check (severity in ('','first_aid','medical','lost_time','property')),
  status text not null default 'open' check (status in ('open','closed')),
  action text not null default '',                                      -- what was done about it
  closed_at timestamptz, closed_name text,
  created_by uuid default auth.uid(), created_name text not null default '', created_at timestamptz not null default now()
);
create index site_records_company on public.site_records (company_id, kind, happened_on);
create index site_records_job on public.site_records (job_id);
create index site_records_crew on public.site_records (crew_id);
alter table public.site_records enable row level security;
create policy office_read on public.site_records for select to authenticated using (company_id = (select my_company()) and ((select my_role()) in ('owner','pm','scheduler','accounting') or ((select my_role()) = 'employee' and created_by = auth.uid())));
create policy anyone_report on public.site_records for insert to authenticated with check (company_id = (select my_company()) and created_by = auth.uid() and ((select my_role()) in ('owner','pm','scheduler') or ((select my_role()) = 'employee' and kind <> 'deficiency')));
create policy office_update on public.site_records for update to authenticated using (company_id = (select my_company()) and (select my_role()) in ('owner','pm','scheduler')) with check (company_id = (select my_company()));
create policy owner_delete on public.site_records for delete to authenticated using (company_id = (select my_company()) and (select my_role()) = 'owner');
revoke all on public.site_records from anon;

-- Stamp who wrote it, keep a toolbox talk closed from the start, record who closed the rest, and tell the owner and
-- project managers the moment an incident, near miss or hazard is reported.
create function public._site_record_stamp() returns trigger language plpgsql security definer set search_path = public as $$
begin
  if tg_op = 'INSERT' then
    new.created_name := coalesce(nullif(my_name(), ''), new.created_name);
    if new.job_id is not null and not exists (select 1 from jobs where id = new.job_id and company_id = new.company_id) then raise exception 'That job wasn''t found.'; end if;
    if new.crew_id is not null and not exists (select 1 from crews where id = new.crew_id and company_id = new.company_id) then raise exception 'That crew wasn''t found.'; end if;
    if new.kind = 'toolbox_talk' then new.status := 'closed'; new.closed_at := now(); new.closed_name := new.created_name; new.severity := ''; end if;
    if new.kind <> 'incident' then new.severity := ''; end if;
  elsif new.status is distinct from old.status then
    if new.status = 'closed' then
      if new.kind <> 'toolbox_talk' and length(trim(new.action)) = 0 then raise exception 'Say what was done about it before closing it.'; end if;
      new.closed_at := now(); new.closed_name := my_name();
    else new.closed_at := null; new.closed_name := null; end if;
  end if;
  return new;
end $$;
create trigger site_record_stamp before insert or update on public.site_records for each row execute function public._site_record_stamp();
create function public._site_record_tell() returns trigger language plpgsql security definer set search_path = public as $$
begin
  if new.kind in ('incident','near_miss','hazard') then
    perform _notify_roles(new.company_id, array['owner','pm'], case new.kind when 'incident' then 'Incident reported: ' when 'near_miss' then 'Near miss reported: ' else 'Hazard reported: ' end || left(new.title, 80),
      coalesce(nullif(new.created_name, ''), 'Someone') || coalesce(' at ' || (select 'J-' || j.number || ' ' || j.name from jobs j where j.id = new.job_id), ''), '/safety');
  end if;
  return null;
end $$;
create trigger site_record_tell after insert on public.site_records for each row execute function public._site_record_tell();
revoke execute on function public._site_record_stamp(), public._site_record_tell() from public, anon, authenticated;
