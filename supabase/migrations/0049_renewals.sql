-- 0049: renewals. The company's own licenses, insurance, bonds and registrations get a home, permits get an
-- expiry date, and one list shows everything with a date on it: the company's, each crew's insurance and licenses,
-- and open permits. The daily reminder that already covers crews now covers the company's items and permits too.

create table public.company_renewals (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null default public.my_company() references public.companies(id) on delete cascade,
  kind text not null default 'license' check (kind in ('license','insurance','bond','registration','vehicle','other')),
  name text not null check (length(trim(name)) > 0),          -- "Electrical contractor license", "General liability"
  holder text not null default '',                             -- whose it is: the company, a master electrician, a truck
  number text not null default '', authority text not null default '',
  expires_on date not null,
  notes text not null default '', created_at timestamptz not null default now()
);
create index company_renewals_company on public.company_renewals (company_id, expires_on);
alter table public.company_renewals enable row level security;
create policy office_read on public.company_renewals for select to authenticated using (company_id = (select my_company()) and (select my_role()) in ('owner','pm','scheduler','accounting'));
create policy office_insert on public.company_renewals for insert to authenticated with check (company_id = (select my_company()) and (select my_role()) in ('owner','pm','accounting'));
create policy office_update on public.company_renewals for update to authenticated using (company_id = (select my_company()) and (select my_role()) in ('owner','pm','accounting')) with check (company_id = (select my_company()));
create policy office_delete on public.company_renewals for delete to authenticated using (company_id = (select my_company()) and (select my_role()) in ('owner','pm','accounting'));
revoke all on public.company_renewals from anon;

alter table public.permits add column expires_on date;

-- Everything with an expiry date, for one company.
create function public._renewal_rows(p_co uuid) returns table (source text, id uuid, kind text, what text, who text, detail text, expires_on date, link text)
language sql stable security definer set search_path = public as $$
  select 'company', r.id, r.kind, r.name, nullif(r.holder, ''), nullif(concat_ws(' · ', nullif(r.number, ''), nullif(r.authority, '')), ''), r.expires_on, '/renewals'
  from company_renewals r where r.company_id = p_co
  union all
  select 'crew', c.id, d.kind, case d.kind when 'coi' then 'Insurance certificate' when 'license' then 'License' else 'Document' end, c.name, null, d.expires_on, '/crews/' || c.id
  from crews c join lateral (select x.kind, max(x.expires_on) expires_on from crew_documents x where x.crew_id = c.id and x.status = 'approved' and x.kind in ('coi','license') and x.expires_on is not null group by x.kind) d on true
  where c.company_id = p_co and c.status <> 'inactive'
  union all
  select 'crew_member', c.id, 'license', coalesce(nullif(m.license_type, ''), 'License'), m.name || ' · ' || c.name, nullif(m.license_no, ''), m.license_expires, '/crews/' || c.id
  from crews c join crew_members m on m.crew_id = c.id and m.active and m.license_expires is not null where c.company_id = p_co and c.status <> 'inactive'
  union all
  select 'permit', p.id, 'permit', p.kind || ' permit', 'J-' || j.number || ' ' || j.name, nullif(concat_ws(' · ', nullif(p.number, ''), nullif(p.authority, '')), ''), p.expires_on, '/jobs/' || j.id || '?tab=permits'
  from permits p join jobs j on j.id = p.job_id where p.company_id = p_co and p.expires_on is not null and p.status in ('applied','issued') and j.status not in ('closed','canceled')
$$;

create function public.renewals_list() returns jsonb language plpgsql stable security definer set search_path = public as $$
declare d date := (now() at time zone 'America/Chicago')::date;
begin
  perform _need('owner','pm','scheduler','accounting');
  return (select coalesce(jsonb_agg(jsonb_build_object('source', r.source, 'id', r.id, 'kind', r.kind, 'what', r.what, 'who', r.who, 'detail', r.detail, 'expires_on', r.expires_on, 'days', r.expires_on - d, 'link', r.link)
    order by r.expires_on, r.what), '[]') from _renewal_rows(my_company()) r);
end $$;

-- Daily: crews as before; the company's own items go to the owner and accounting, permits to the owner, project managers and the scheduler.
create or replace function public.compliance_remind() returns int language plpgsql security definer set search_path = public as $$
declare r record; n int := 0; u uuid; d date := (now() at time zone 'America/Chicago')::date;
begin
  for r in
    select c.company_id, c.id crew_id, c.name crew_name, 'Insurance certificate' what, d.expires_on, (d.expires_on - current_date) days, co.reminder_days
    from crews c join companies co on co.id = c.company_id
    join lateral (select max(expires_on) expires_on from crew_documents where crew_id = c.id and kind = 'coi' and status = 'approved') d on d.expires_on is not null
    where c.status <> 'inactive' and co.require_coi
    union all
    select c.company_id, c.id, c.name, m.name || '''s license', m.license_expires, (m.license_expires - current_date), co.reminder_days
    from crews c join companies co on co.id = c.company_id join crew_members m on m.crew_id = c.id and m.active and m.license_expires is not null
    where c.status <> 'inactive' and co.require_licenses
  loop
    if r.days in (r.reminder_days, 14, 7, 1, 0) or (r.days < 0 and r.days % 7 = 0) then
      for u in select * from _wo_lead(r.crew_id) loop
        perform _notify(u, case when r.days < 0 then r.what || ' expired' else r.what || ' expires ' || to_char(r.expires_on, 'Mon FMDD') end,
          case when r.days < 0 then 'New work orders and payments are on hold until it''s renewed.' else 'Upload the renewal before then to keep work orders and payments moving.' end, '/crew/compliance');
      end loop;
      insert into notifications (company_id, user_id, title, body, link)
      select r.company_id, p.id, r.crew_name || ': ' || lower(r.what) || case when r.days < 0 then ' expired' else ' expires ' || to_char(r.expires_on, 'Mon FMDD') end, '', '/crews/' || r.crew_id
      from profiles p where p.company_id = r.company_id and p.active and p.role in ('owner','accounting');
      n := n + 1;
    end if;
  end loop;
  for r in
    select co.id company_id, x.source, x.what, x.who, x.expires_on, (x.expires_on - d) days, co.reminder_days, x.link
    from companies co cross join lateral _renewal_rows(co.id) x where x.source in ('company','permit')
  loop
    if r.days in (r.reminder_days, 14, 7, 1, 0) or (r.days < 0 and r.days % 7 = 0) then
      perform _notify_roles(r.company_id, case r.source when 'permit' then array['owner','pm','scheduler'] else array['owner','accounting'] end,
        r.what || case when r.days < 0 then ' expired ' else ' expires ' end || to_char(r.expires_on, 'Mon FMDD'), coalesce(r.who, ''), r.link);
      n := n + 1;
    end if;
  end loop;
  return n;
end $$;

-- Sample data: the sample company's own license and insurance, one of them coming due.
create function public._demo_renewals(p_co uuid) returns void language plpgsql security definer set search_path = public as $$
declare v uuid; x record;
begin
  if exists (select 1 from demo_rows where company_id = p_co and tbl = 'company_renewals') then return; end if;
  for x in select * from (values ('license', 'Electrical contractor license', 'Sample Electric, LLC', 'TECL 00000', 'Texas TDLR', 210), ('license', 'Master electrician license', 'Sam Owner', 'ME 00000', 'Texas TDLR', 24),
      ('insurance', 'General liability', 'Sample Electric, LLC', '', 'Sample Mutual', 75), ('insurance', 'Workers'' compensation', 'Sample Electric, LLC', '', 'Sample Mutual', 75), ('vehicle', 'Registration, service van', 'Van 2', '', 'Collin County', -6))
      t(kind, name, holder, number, authority, days) loop
    insert into company_renewals (company_id, kind, name, holder, number, authority, expires_on) values (p_co, x.kind, x.name, x.holder, x.number, x.authority, current_date + x.days) returning id into v;
    insert into demo_rows (company_id, tbl, id) values (p_co, 'company_renewals', v) on conflict do nothing;
  end loop;
end $$;

create or replace function public.demo_load() returns jsonb language plpgsql security definer set search_path = public as $$
begin
  perform _demo_load_base();
  perform _demo_extras();
  perform _demo_billing(my_company());
  perform _demo_renewals(my_company());
  delete from notifications where company_id = my_company() and created_at = now();
  return demo_status();
end $$;

create or replace function public.demo_clear() returns jsonb language plpgsql security definer set search_path = public as $$
declare co uuid := my_company();
begin
  perform _need('owner');
  delete from company_renewals where company_id = co and id in (select id from demo_rows where company_id = co and tbl = 'company_renewals');
  delete from bank_txns where company_id = co and id in (select id from demo_rows where company_id = co and tbl = 'bank_txns');
  update fin_accounts a set opening_balance = 0, opening_date = null where a.company_id = co and a.id in (select id from demo_rows where company_id = co and tbl = 'fin_opening')
    and not exists (select 1 from bank_txns t where t.account_id = a.id) and not exists (select 1 from bank_recons r where r.account_id = a.id);
  delete from bills where company_id = co and id in (select id from demo_rows where company_id = co and tbl = 'bills') and not exists (select 1 from bank_txns t where t.match_kind = 'bill' and t.match_id = bills.id);
  delete from vendors v where v.company_id = co and v.id in (select id from demo_rows where company_id = co and tbl = 'vendors') and not exists (select 1 from bills b where b.vendor_id = v.id);
  return _demo_clear_base();
end $$;

select public._demo_renewals(c.company_id) from (select distinct company_id from public.demo_rows where tbl = 'jobs') c;

revoke execute on function public._renewal_rows(uuid), public._demo_renewals(uuid) from public, anon, authenticated;
revoke execute on function public.renewals_list() from public, anon;
grant execute on function public.renewals_list() to authenticated, service_role;
