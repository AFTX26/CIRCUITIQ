-- Files live in one private bucket. The first folder is always the company id; the second says what the file belongs to:
--   <company>/jobs/<job id>/...        plans, photos and documents on a job        office staff and field employees
--   <company>/wo/<work order id>/...   plans shared with a crew, completion photos  office + that work order's crew
--   <company>/crews/<crew id>/...      W-9s, insurance certificates, licenses       office + that crew's lead
insert into storage.buckets (id, name, public) values ('files', 'files', false) on conflict (id) do nothing;

create function public._file_ok(p_name text, p_write boolean) returns boolean language plpgsql stable security definer set search_path = public as $$
declare f text[] := storage.foldername(p_name); v_role text := my_role();
begin
  if v_role is null or array_length(f, 1) < 3 or f[1] <> my_company()::text then return false; end if;
  if f[2] = 'jobs' then
    return v_role in ('owner','estimator','pm','scheduler','accounting','employee')
       and exists (select 1 from jobs where id::text = f[3] and company_id = my_company());
  elsif f[2] = 'wo' then
    return exists (select 1 from work_orders w where w.id::text = f[3] and _can_see_wo(w.id));
  elsif f[2] = 'crews' then
    return (v_role in ('owner','pm','scheduler','accounting') and exists (select 1 from crews where id::text = f[3] and company_id = my_company()))
        or (v_role = 'crew_lead' and f[3] = my_crew()::text);
  end if;
  return false;
end $$;

create policy files_read on storage.objects for select to authenticated using (bucket_id = 'files' and public._file_ok(name, false));
create policy files_insert on storage.objects for insert to authenticated with check (bucket_id = 'files' and public._file_ok(name, true));
create policy files_delete on storage.objects for delete to authenticated
  using (bucket_id = 'files' and public._file_ok(name, true) and (owner = auth.uid() or (select public.my_role()) in ('owner','pm','accounting')));
