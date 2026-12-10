-- 0068: security hardening from the production readiness review (December 10, 2026). Four things:
--   1. Every function of ours in public has a pinned search path. Seven immutable helpers written after 0011 lacked one.
--   2. job_directory no longer runs with its creator's rights. The view now runs as the person asking and reads from a
--      function that does the same company and role check, the way every other read in the system works.
--   3. A builder page link stops working 180 days after it was made or last emailed, as well as when it is turned off.
--   4. The files bucket enforces the size and type limits the upload screen already applies (25 MB; PDFs and photos).
-- Nothing a person could see or do before changes, except that an old builder link now runs out.

-- 1. Pinned search path on every function of ours (functions an extension owns are left alone).
do $$
declare f record;
begin
  for f in
    select p.oid::regprocedure as sig from pg_proc p
    where p.pronamespace = 'public'::regnamespace and p.prokind = 'f'
      and not exists (select 1 from unnest(coalesce(p.proconfig, '{}')) c where c like 'search_path=%')
      and not exists (select 1 from pg_depend d where d.classid = 'pg_proc'::regclass and d.objid = p.oid and d.deptype = 'e')
  loop
    execute format('alter function %s set search_path = public', f.sig);
  end loop;
end $$;

-- 2. Names and addresses only, for the roles that need to pick a job: the scheduler and field employees can't read
--    the jobs table itself, because it carries contract amounts.
create function public.job_directory_rows() returns table (
  id uuid, company_id uuid, number int, name text, address text, city text, subdivision text, lot text, plan_name text,
  sqft_under_roof numeric, status text, pm_id uuid, customer_id uuid, customer_name text, is_service boolean
) language sql stable security definer set search_path = public as $$
  select j.id, j.company_id, j.number, j.name, j.address, j.city, j.subdivision, j.lot, j.plan_name, j.sqft_under_roof, j.status, j.pm_id, j.customer_id,
         c.name, j.is_service
  from jobs j left join customers c on c.id = j.customer_id
  where j.company_id = (select my_company()) and (select my_role()) in ('owner','estimator','pm','scheduler','accounting','employee')
$$;
revoke execute on function public.job_directory_rows() from public, anon;
grant execute on function public.job_directory_rows() to authenticated, service_role;

create or replace view public.job_directory with (security_invoker = true) as
  select d.id, d.company_id, d.number, d.name, d.address, d.city, d.subdivision, d.lot, d.plan_name, d.sqft_under_roof::numeric(10,2) as sqft_under_roof,
         d.status, d.pm_id, d.customer_id, d.customer_name, d.is_service
  from public.job_directory_rows() d;
grant select on public.job_directory to authenticated;
revoke all on public.job_directory from anon;

-- 3. Builder page links run out. Emailing the link starts a fresh 180 days; an expired link is replaced on the next ask.
alter table public.portal_links add column expires_at timestamptz not null default now() + interval '180 days';

create or replace function public.portal_link(p_customer uuid) returns jsonb language plpgsql security definer set search_path = public as $$
declare co uuid := my_company(); l portal_links;
begin
  perform _need('owner','pm','accounting');
  if not exists (select 1 from customers where id = p_customer and company_id = co) then raise exception 'That customer wasn''t found.'; end if;
  select * into l from portal_links where customer_id = p_customer and revoked_at is null and expires_at > now() order by created_at desc limit 1;
  if not found then insert into portal_links (company_id, customer_id, created_name) values (co, p_customer, my_name()) returning * into l; end if;
  return jsonb_build_object('token', l.token, 'created_at', l.created_at, 'last_viewed_at', l.last_viewed_at, 'views', l.views, 'sent_to', l.sent_to, 'last_sent_at', l.last_sent_at, 'expires_at', l.expires_at);
end $$;

create or replace function public.portal_link_send(p_customer uuid, p_email text) returns void language plpgsql security definer set search_path = public as $$
declare co uuid := my_company(); l portal_links; c companies; v_email text := lower(trim(coalesce(p_email, '')));
begin
  perform _need('owner','pm','accounting');
  if v_email !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' then raise exception 'That email address doesn''t look right.'; end if;
  select * into l from portal_links where customer_id = p_customer and company_id = co and revoked_at is null and expires_at > now() order by created_at desc limit 1 for update;
  if not found then raise exception 'Make the link first.'; end if;
  if l.send_count >= 10 then raise exception 'This link has been sent 10 times. Turn it off and make a new one.'; end if;
  select * into c from companies where id = co;
  insert into outbox (company_id, channel, to_addr, subject, body, link)
  values (co, 'email', v_email, 'Your projects with ' || c.name, c.name || ' set up a page where you can see each of your houses: where it stands, what is on the calendar, inspections, change orders and invoices.'
    || E'\n\nThe link is yours; anyone who has it can see the page, so please don''t forward it.', '/portal/' || l.token);
  update portal_links set sent_to = v_email, last_sent_at = now(), send_count = send_count + 1, expires_at = now() + interval '180 days' where token = l.token;
end $$;

-- The builder's page. As in 0055, with one more reason to show nothing: the link has run out.
create or replace function public.portal_get(p_token text) returns jsonb language plpgsql security definer set search_path = public as $$
declare l portal_links; c companies;
begin
  select * into l from portal_links where token = p_token;
  if not found or l.revoked_at is not null or l.expires_at <= now() then return jsonb_build_object('state', 'missing'); end if;
  update portal_links set last_viewed_at = now(), views = views + 1 where token = p_token;
  select * into c from companies where id = l.company_id;
  return jsonb_build_object('state', 'open', 'company', jsonb_build_object('name', c.name, 'phone', c.phone, 'email', c.email),
    'customer', (select cu.name from customers cu where cu.id = l.customer_id),
    'jobs', (select coalesce(jsonb_agg(jsonb_build_object('number', j.number, 'name', j.name, 'address', j.address, 'city', j.city, 'subdivision', j.subdivision, 'lot', j.lot, 'status', j.status, 'contract', j.contract_amount,
        'work', (select coalesce(jsonb_agg(jsonb_build_object('phase', w.phase, 'start', w.scheduled_start, 'end', w.scheduled_end, 'state', case when w.status in ('complete','invoiced','paid') then 'done' when w.status = 'in_progress' then 'under way' when w.scheduled_start is not null then 'scheduled' else 'not scheduled' end,
            'done_on', (w.completed_at at time zone 'America/Chicago')::date) order by w.scheduled_start nulls last, w.number), '[]')
          from work_orders w where w.job_id = j.id and w.phase in ('rough','trim') and w.status not in ('void','declined','expired','draft')),
        'inspections', (select coalesce(jsonb_agg(jsonb_build_object('kind', i.kind, 'scheduled_for', i.scheduled_for, 'result', i.result, 'result_on', i.result_on) order by coalesce(i.result_on, i.scheduled_for) nulls last), '[]') from inspections i where i.job_id = j.id),
        'permits', (select coalesce(jsonb_agg(jsonb_build_object('kind', p.kind, 'number', p.number, 'authority', p.authority, 'status', p.status, 'issued_on', p.issued_on) order by p.issued_on nulls last, p.kind), '[]') from permits p where p.job_id = j.id),
        'change_orders', (select coalesce(jsonb_agg(jsonb_build_object('number', o.number, 'title', o.title, 'amount', o.amount, 'status', o.status, 'approved_at', o.approved_at,
            'sign', (select s.token from sign_links s where s.kind = 'change_order' and s.ref_id = o.id and s.signed_at is null and s.revoked_at is null and s.expires_at > now() order by s.created_at desc limit 1)) order by o.number), '[]')
          from change_orders o where o.job_id = j.id and o.status in ('sent','approved','declined')),
        'invoices', (select coalesce(jsonb_agg(jsonb_build_object('number', v.number, 'title', v.title, 'total', v.total, 'status', v.status, 'issue_date', v.issue_date, 'due_date', v.due_date, 'paid_on', v.paid_on) order by v.number), '[]')
          from invoices v where v.job_id = j.id and v.status in ('sent','paid'))) order by (j.status = 'closed'), j.number desc), '[]')
      from jobs j where j.customer_id = l.customer_id and j.company_id = l.company_id and j.status <> 'canceled'));
end $$;

-- 4. The bucket refuses what the upload screen refuses, so the limit holds for anyone who goes around the screen.
--    (Skipped where storage has no such settings, such as the local test database.)
do $$
begin
  if exists (select 1 from information_schema.columns where table_schema = 'storage' and table_name = 'buckets' and column_name = 'allowed_mime_types') then
    execute $q$update storage.buckets set file_size_limit = 26214400,
      allowed_mime_types = array['application/pdf','image/jpeg','image/png','image/webp','image/heic','image/heif'] where id = 'files'$q$;
  end if;
end $$;
