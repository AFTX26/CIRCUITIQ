-- 0055: a page for the builder. One private link per customer, no login, showing each of their houses: where it
-- stands, when the rough-in and trim-out are on the calendar, city inspections, permits, change orders (with the
-- link to sign any that are waiting) and invoices. Nothing about costs, crews' pay or other customers.

create table public.portal_links (
  token text primary key default encode(gen_random_bytes(24), 'hex'),
  company_id uuid not null references public.companies(id) on delete cascade,
  customer_id uuid not null references public.customers(id) on delete cascade,
  created_name text not null default '', created_at timestamptz not null default now(),
  revoked_at timestamptz, last_viewed_at timestamptz, views int not null default 0,
  sent_to text, last_sent_at timestamptz, send_count int not null default 0
);
create index portal_links_customer on public.portal_links (customer_id);
create index portal_links_company on public.portal_links (company_id);
alter table public.portal_links enable row level security;   -- reached only through the functions below
revoke all on public.portal_links from anon, authenticated;

-- The office: get this customer's link (made on first ask), or turn it off. A new one is made on the next ask.
create function public.portal_link(p_customer uuid) returns jsonb language plpgsql security definer set search_path = public as $$
declare co uuid := my_company(); l portal_links;
begin
  perform _need('owner','pm','accounting');
  if not exists (select 1 from customers where id = p_customer and company_id = co) then raise exception 'That customer wasn''t found.'; end if;
  select * into l from portal_links where customer_id = p_customer and revoked_at is null order by created_at desc limit 1;
  if not found then insert into portal_links (company_id, customer_id, created_name) values (co, p_customer, my_name()) returning * into l; end if;
  return jsonb_build_object('token', l.token, 'created_at', l.created_at, 'last_viewed_at', l.last_viewed_at, 'views', l.views, 'sent_to', l.sent_to, 'last_sent_at', l.last_sent_at);
end $$;
create function public.portal_revoke(p_customer uuid) returns void language plpgsql security definer set search_path = public as $$
begin
  perform _need('owner','pm','accounting');
  update portal_links set revoked_at = now() where customer_id = p_customer and company_id = my_company() and revoked_at is null;
end $$;
create function public.portal_link_send(p_customer uuid, p_email text) returns void language plpgsql security definer set search_path = public as $$
declare co uuid := my_company(); l portal_links; c companies; v_email text := lower(trim(coalesce(p_email, '')));
begin
  perform _need('owner','pm','accounting');
  if v_email !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' then raise exception 'That email address doesn''t look right.'; end if;
  select * into l from portal_links where customer_id = p_customer and company_id = co and revoked_at is null order by created_at desc limit 1 for update;
  if not found then raise exception 'Make the link first.'; end if;
  if l.send_count >= 10 then raise exception 'This link has been sent 10 times. Turn it off and make a new one.'; end if;
  select * into c from companies where id = co;
  insert into outbox (company_id, channel, to_addr, subject, body, link)
  values (co, 'email', v_email, 'Your projects with ' || c.name, c.name || ' set up a page where you can see each of your houses: where it stands, what is on the calendar, inspections, change orders and invoices.'
    || E'\n\nThe link is yours; anyone who has it can see the page, so please don''t forward it.', '/portal/' || l.token);
  update portal_links set sent_to = v_email, last_sent_at = now(), send_count = send_count + 1 where token = l.token;
end $$;

-- The builder's page. Anyone holding the token can read it, so it carries only what that customer may see.
create function public.portal_get(p_token text) returns jsonb language plpgsql security definer set search_path = public as $$
declare l portal_links; c companies;
begin
  select * into l from portal_links where token = p_token;
  if not found or l.revoked_at is not null then return jsonb_build_object('state', 'missing'); end if;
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

revoke execute on function public.portal_link(uuid), public.portal_revoke(uuid), public.portal_link_send(uuid, text) from public, anon;
grant execute on function public.portal_link(uuid), public.portal_revoke(uuid), public.portal_link_send(uuid, text) to authenticated, service_role;
revoke execute on function public.portal_get(text) from public;
grant execute on function public.portal_get(text) to anon, authenticated, service_role;
