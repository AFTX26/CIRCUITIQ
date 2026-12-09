-- 0063: one place for what was said to each customer. Emails and texts sent from the app, calls and notes logged by
-- the office, and the automatic messages (signing links, the builder page) that went to that customer's addresses.
-- A customer's reply to an email goes to the company's own email address; replies are logged here by hand.

create table public.messages (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies(id) on delete cascade,
  customer_id uuid not null references public.customers(id) on delete cascade,
  job_id uuid references public.jobs(id) on delete set null,
  direction text not null check (direction in ('out','in','note')),
  channel text not null check (channel in ('email','sms','call','note')),
  addr text not null default '', subject text not null default '', body text not null check (length(trim(body)) > 0),
  outbox_id uuid references public.outbox(id) on delete set null,
  created_by uuid default auth.uid(), created_name text not null default '', created_at timestamptz not null default now()
);
create index messages_customer on public.messages (company_id, customer_id, created_at desc);
alter table public.messages enable row level security;   -- written by the functions below; read through them too
revoke all on public.messages from anon, authenticated;

-- The sender needs to know two more things about each message: whether it goes to someone with a login (so the
-- footer can point at their notification settings), and where a reply should go.
drop function public.outbox_claim(int);
create function public.outbox_claim(p_limit int default 20) returns table (id uuid, channel text, to_addr text, subject text, body text, link text, company text, site_url text, staff boolean, reply_to text)
language plpgsql security definer set search_path = public as $$
begin
  -- a run that died mid-send leaves rows "sending"; give them back after ten minutes
  update outbox o set status = 'queued' where o.status = 'sending' and o.next_try_at < now() - interval '10 minutes';
  return query
  with picked as (
    update outbox o set status = 'sending', attempts = o.attempts + 1, next_try_at = now()
    where o.id in (select x.id from outbox x where x.status = 'queued' and x.next_try_at <= now() order by x.created_at limit least(greatest(coalesce(p_limit, 20), 1), 50) for update skip locked)
    returning o.*)
  select p.id, p.channel, p.to_addr, p.subject, p.body, p.link, c.name, (select pl.site_url from platform pl), p.user_id is not null,
    case when p.user_id is null and c.email ~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' then c.email end
  from picked p join companies c on c.id = p.company_id;
end $$;
revoke execute on function public.outbox_claim(int) from public, anon, authenticated;
grant execute on function public.outbox_claim(int) to service_role;

-- Send an email or a text to a customer, or log a call, a reply or a note. p: customer_id, kind
-- ('email','sms','call_out','call_in','reply_email','reply_sms','note'), to (email or phone; defaults to the customer's), subject, body, job_id.
create function public.message_add(p jsonb) returns uuid language plpgsql security definer set search_path = public as $$
declare co uuid := my_company(); c customers; k text := p->>'kind'; v_body text := left(trim(coalesce(p->>'body', '')), 4000); v_subject text := left(trim(coalesce(p->>'subject', '')), 200);
  v_to text := trim(coalesce(p->>'to', '')); v_job uuid := nullif(p->>'job_id', '')::uuid; v_out uuid; v_id uuid; v_co companies;
begin
  perform _need('owner','pm','estimator','scheduler','accounting');
  select * into c from customers where id = nullif(p->>'customer_id', '')::uuid and company_id = co;
  if not found then raise exception 'Choose a customer.'; end if;
  if k is null or k not in ('email','sms','call_out','call_in','reply_email','reply_sms','note') then raise exception 'Choose what kind of message this is.'; end if;
  if length(v_body) = 0 then raise exception 'Write the message.'; end if;
  if v_job is not null and not exists (select 1 from jobs where id = v_job and company_id = co and customer_id = c.id) then raise exception 'That job isn''t this customer''s.'; end if;
  if k = 'email' then
    v_to := lower(coalesce(nullif(v_to, ''), c.email));
    if v_to !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' then raise exception 'Enter the email address to send it to.'; end if;
    if length(v_subject) = 0 then raise exception 'Give the email a subject.'; end if;
  elsif k = 'sms' then
    v_to := _e164(coalesce(nullif(v_to, ''), c.phone));
    if v_to is null then raise exception 'Enter the mobile number to text.'; end if;
    if length(v_body) > 600 then raise exception 'Keep a text under 600 characters.'; end if;
  end if;
  if k in ('email','sms') then
    if (select count(*) from messages where company_id = co and direction = 'out' and channel in ('email','sms') and created_at > now() - interval '1 day') >= 200 then raise exception 'That is the most messages that can be sent in one day.'; end if;
    select * into v_co from companies where id = co;
    insert into outbox (company_id, channel, to_addr, subject, body, link)
    values (co, k, v_to, case when k = 'email' then v_subject else left(v_body, 300) end, case when k = 'email' then v_body || E'\n\n' || my_name() || E'\n' || v_co.name || coalesce(E'\n' || nullif(v_co.phone, ''), '') else '' end, '') returning id into v_out;
  end if;
  insert into messages (company_id, customer_id, job_id, direction, channel, addr, subject, body, outbox_id, created_name)
  values (co, c.id, v_job, case when k in ('email','sms','call_out') then 'out' when k = 'note' then 'note' else 'in' end,
    case when k in ('email','reply_email') then 'email' when k in ('sms','reply_sms') then 'sms' when k = 'note' then 'note' else 'call' end,
    case when k in ('email','sms') then v_to else left(v_to, 160) end, case when k in ('email','reply_email') then v_subject else '' end, v_body, v_out, my_name()) returning id into v_id;
  return v_id;
end $$;

-- The list: every customer with something said, newest first, plus the thread for one customer.
create function public.messages_list(p_customer uuid default null) returns jsonb language plpgsql stable security definer set search_path = public as $$
declare co uuid := my_company();
begin
  perform _need('owner','pm','estimator','scheduler','accounting');
  return jsonb_build_object(
    'threads', (select coalesce(jsonb_agg(to_jsonb(x) order by x.last_at desc), '[]') from (
      select c.id, c.name, c.email, c.phone, t.n, t.last_at, t.last_body, t.last_channel, t.last_direction
      from customers c join lateral (select count(*) as n, max(m.created_at) as last_at, (array_agg(left(m.body, 140) order by m.created_at desc))[1] as last_body,
          (array_agg(m.channel order by m.created_at desc))[1] as last_channel, (array_agg(m.direction order by m.created_at desc))[1] as last_direction from messages m where m.customer_id = c.id) t on t.n > 0
      where c.company_id = co) x),
    'thread', case when p_customer is null then null else (select coalesce(jsonb_agg(to_jsonb(y) order by y.created_at), '[]') from (
      select m.id::text, m.direction, m.channel, m.addr, m.subject, m.body, m.created_name, m.created_at, o.status, o.error, 'J-' || j.number || ' ' || j.name as job, false as auto
      from messages m left join outbox o on o.id = m.outbox_id left join jobs j on j.id = m.job_id where m.company_id = co and m.customer_id = p_customer
      union all
      select o.id::text, 'out', o.channel, o.to_addr, o.subject, o.body, 'Automatic', o.created_at, o.status, o.error, null, true
      from outbox o where o.company_id = co and o.user_id is null and (o.link like '/sign/%' or o.link like '/portal/%')
        and (o.to_addr in (select lower(email) from customers where id = p_customer and email <> '' union select lower(email) from contacts where customer_id = p_customer and email <> '')
          or o.to_addr in (select _e164(phone) from customers where id = p_customer union select _e164(phone) from contacts where customer_id = p_customer))) y) end,
    'customer', (select jsonb_build_object('id', c.id, 'name', c.name, 'email', c.email, 'phone', c.phone,
        'contacts', (select coalesce(jsonb_agg(jsonb_build_object('name', k.name, 'email', k.email, 'phone', k.phone) order by k.name), '[]') from contacts k where k.customer_id = c.id),
        'jobs', (select coalesce(jsonb_agg(jsonb_build_object('id', j.id, 'label', 'J-' || j.number || ' ' || j.name) order by j.number desc), '[]') from jobs j where j.customer_id = c.id and j.status <> 'canceled'))
      from customers c where c.id = p_customer and c.company_id = co));
end $$;

revoke execute on function public.message_add(jsonb), public.messages_list(uuid) from public, anon;
grant execute on function public.message_add(jsonb), public.messages_list(uuid) to authenticated, service_role;
