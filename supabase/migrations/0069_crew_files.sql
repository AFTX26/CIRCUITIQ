-- 0069: crew documents are opened only by the roles that manage them. A crew's folder holds its W-9, which carries a
-- tax ID number, along with its agreement and insurance certificate. The owner, project manager and accounting can open
-- those files, and so can the crew's own lead. The scheduler still sees which documents are on file, their status and
-- when they expire, which is what scheduling needs, but can no longer open the files themselves.
-- As in 0029, with the scheduler taken out of the crews folder.
create or replace function public._file_ok(p_name text, p_write boolean) returns boolean language plpgsql stable security definer set search_path = public as $$
declare f text[] := storage.foldername(p_name); v_role text := my_role();
begin
  if v_role is null or array_length(f, 1) < 3 or f[1] <> my_company()::text then return false; end if;
  if f[2] = 'jobs' then
    return (v_role in ('owner','estimator','pm','scheduler','accounting','employee') and exists (select 1 from jobs where id::text = f[3] and company_id = my_company()))
        or (v_role = 'crew_lead' and not p_write and exists (select 1 from work_orders w where w.job_id::text = f[3] and w.crew_id = my_crew() and w.status not in ('draft','void')));
  elsif f[2] = 'leads' then
    return (v_role in ('owner','estimator','pm') or (not p_write and v_role in ('scheduler','accounting'))) and exists (select 1 from leads where id::text = f[3] and company_id = my_company())
        or (not p_write and v_role in ('employee','crew_lead') and exists (select 1 from jobs j where j.lead_id::text = f[3] and j.company_id = my_company()
              and (v_role = 'employee' or exists (select 1 from work_orders w where w.job_id = j.id and w.crew_id = my_crew() and w.status not in ('draft','void')))));
  elsif f[2] = 'wo' then
    return exists (select 1 from work_orders w where w.id::text = f[3] and _can_see_wo(w.id));
  elsif f[2] = 'bills' then
    return v_role in ('owner','accounting') or (not p_write and v_role = 'pm');
  elsif f[2] = 'crews' then
    return (v_role in ('owner','pm','accounting') and exists (select 1 from crews where id::text = f[3] and company_id = my_company()))
        or (v_role = 'crew_lead' and f[3] = my_crew()::text);
  end if;
  return false;
end $$;
