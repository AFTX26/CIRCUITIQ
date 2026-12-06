-- Email and text delivery. Every in-app notification is also queued for email and/or text according to the person's
-- own settings, and every invitation is emailed. The send-outbox edge function drains the queue once a minute.
-- Email goes through Resend and texts through Twilio; until their keys are set as function secrets, messages are
-- marked "skipped" with the reason, and the app carries on with in-app notifications only.

alter table public.profiles add column notify_email boolean not null default true, add column notify_sms boolean not null default false;
alter table public.platform add column site_url text not null default '', add column functions_url text not null default '';

-- US numbers typed any way become +1XXXXXXXXXX; anything already in +country form is kept; the rest is not textable.
create function public._e164(p text) returns text language sql immutable set search_path = public as $$
  select case when d ~ '^[2-9][0-9]{9}$' then '+1' || d when d ~ '^1[2-9][0-9]{9}$' then '+' || d
    when trim(coalesce(p, '')) like '+%' and length(d) between 8 and 15 then '+' || d end
  from (select regexp_replace(coalesce(p, ''), '[^0-9]', '', 'g') d) x
$$;

create table public.outbox (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies(id) on delete cascade,
  user_id uuid references public.profiles(id) on delete cascade,
  notification_id bigint references public.notifications(id) on delete cascade,
  channel text not null check (channel in ('email','sms')),
  to_addr text not null, subject text not null default '', body text not null default '', link text not null default '',
  status text not null default 'queued' check (status in ('queued','sending','sent','failed','skipped')),
  attempts int not null default 0, error text not null default '',
  next_try_at timestamptz not null default now(), created_at timestamptz not null default now(), sent_at timestamptz
);
create index outbox_due on public.outbox (next_try_at) where status = 'queued';
create index outbox_company on public.outbox (company_id, created_at desc);
create index outbox_user on public.outbox (user_id);
create index outbox_notification on public.outbox (notification_id);
alter table public.outbox enable row level security;
create policy owner_read on public.outbox for select to authenticated using (company_id = (select my_company()) and (select my_role()) = 'owner');
create policy own_read on public.outbox for select to authenticated using (user_id = auth.uid());

create function public._outbox_notification() returns trigger language plpgsql security definer set search_path = public as $$
declare p profiles;
begin
  select * into p from profiles where id = new.user_id;
  if p.notify_email and p.email <> '' then
    insert into outbox (company_id, user_id, notification_id, channel, to_addr, subject, body, link) values (new.company_id, p.id, new.id, 'email', p.email, new.title, new.body, new.link);
  end if;
  if p.notify_sms and _e164(p.phone) is not null then
    insert into outbox (company_id, user_id, notification_id, channel, to_addr, subject, body, link) values (new.company_id, p.id, new.id, 'sms', _e164(p.phone), new.title, new.body, new.link);
  end if;
  return null;
end $$;
create trigger outbox_notification after insert on public.notifications for each row execute function public._outbox_notification();

-- The invitation email: who invited them, to what, and how to get in.
create function public._invite_email(i public.invites) returns void language plpgsql security definer set search_path = public as $$
declare v_co text; v_by text := nullif(my_name(), '');
begin
  select name into v_co from companies where id = i.company_id;
  insert into outbox (company_id, channel, to_addr, subject, body, link)
  values (i.company_id, 'email', i.email, 'You''re invited to ' || v_co || ' on CircuitIQ',
    coalesce(v_by, 'The office') || ' invited you to join ' || v_co || case i.role when 'crew_lead' then ' as a crew lead. Your work orders, schedule and pay are all here.'
      when 'employee' then ' as a field employee. Your schedule, time clock and job information are all here.' else '.' end
    || ' To get in, create your account with this email address (' || i.email || '), then open the confirmation email and sign in.', '/');
end $$;
create function public._outbox_invite() returns trigger language plpgsql security definer set search_path = public as $$
begin
  perform _invite_email(new);
  return null;
end $$;
create trigger outbox_invite after insert on public.invites for each row execute function public._outbox_invite();

create function public.invite_resend(p_id uuid) returns void language plpgsql security definer set search_path = public as $$
declare i invites;
begin
  perform _need('owner','pm','accounting');
  select * into i from invites where id = p_id and company_id = my_company() and accepted_at is null;
  if not found then raise exception 'That invitation is no longer open.'; end if;
  if (select count(*) from outbox where to_addr = i.email and channel = 'email' and subject like 'You''re invited%' and created_at > now() - interval '1 hour') >= 3 then
    raise exception 'That invitation was already emailed three times in the last hour. Try again later.'; end if;
  perform _invite_email(i);
end $$;

-- Each person chooses how they hear about things. Texts need a mobile number.
create function public.profile_notify_set(p_email boolean, p_sms boolean, p_phone text) returns void language plpgsql security definer set search_path = public as $$
begin
  if auth.uid() is null then raise exception 'Sign in first.'; end if;
  if coalesce(p_sms, false) and _e164(p_phone) is null then raise exception 'Enter a mobile number with its area code to get texts.'; end if;
  update profiles set notify_email = coalesce(p_email, true), notify_sms = coalesce(p_sms, false), phone = left(trim(coalesce(p_phone, '')), 40) where id = auth.uid();
end $$;

-- "Send me a test": queues one message to the signed-in person, so they can see that delivery works.
create function public.outbox_test(p_channel text) returns void language plpgsql security definer set search_path = public as $$
declare p profiles;
begin
  select * into p from profiles where id = auth.uid() and active;
  if not found then raise exception 'Sign in first.'; end if;
  if p_channel not in ('email','sms') then raise exception 'Choose email or text.'; end if;
  if (select count(*) from outbox where user_id = p.id and subject = 'Test from CircuitIQ' and created_at > now() - interval '1 hour') >= 5 then
    raise exception 'That''s five tests in an hour. Try again later.'; end if;
  if p_channel = 'sms' and _e164(p.phone) is null then raise exception 'Add your mobile number first.'; end if;
  insert into outbox (company_id, user_id, channel, to_addr, subject, body, link)
  values (p.company_id, p.id, p_channel, case p_channel when 'email' then p.email else _e164(p.phone) end, 'Test from CircuitIQ',
    'This is a test. If you''re reading it, ' || case p_channel when 'email' then 'email' else 'text' end || ' delivery is working.', '/');
end $$;

-- ---------- for the send-outbox function only (server key) ----------
create function public.outbox_claim(p_limit int default 20) returns table (id uuid, channel text, to_addr text, subject text, body text, link text, company text, site_url text)
language plpgsql security definer set search_path = public as $$
begin
  -- a run that died mid-send leaves rows "sending"; give them back after ten minutes
  update outbox o set status = 'queued' where o.status = 'sending' and o.next_try_at < now() - interval '10 minutes';
  return query
  with picked as (
    update outbox o set status = 'sending', attempts = o.attempts + 1, next_try_at = now()
    where o.id in (select x.id from outbox x where x.status = 'queued' and x.next_try_at <= now() order by x.created_at limit least(greatest(coalesce(p_limit, 20), 1), 50) for update skip locked)
    returning o.*)
  select p.id, p.channel, p.to_addr, p.subject, p.body, p.link, c.name, (select pl.site_url from platform pl) from picked p join companies c on c.id = p.company_id;
end $$;

-- p_result: sent, retry (try again later, up to five tries, waiting 4, 16, 64, 256 minutes), skipped (not set up) or failed.
create function public.outbox_done(p_id uuid, p_result text, p_error text default '') returns void language plpgsql security definer set search_path = public as $$
declare o outbox;
begin
  update outbox set error = left(coalesce(p_error, ''), 300), sent_at = case when p_result = 'sent' then now() end,
    status = case when p_result = 'sent' then 'sent' when p_result = 'skipped' then 'skipped' when p_result = 'retry' and attempts < 5 then 'queued' else 'failed' end,
    next_try_at = now() + make_interval(mins => power(4, attempts)::int)
  where id = p_id and status = 'sending' returning * into o;
  if o.status = 'sent' and o.notification_id is not null then
    update notifications set emailed_at = case when o.channel = 'email' then now() else emailed_at end, texted_at = case when o.channel = 'sms' then now() else texted_at end where id = o.notification_id;
  end if;
end $$;

create function public.outbox_check_token(t text) returns boolean language plpgsql stable security definer set search_path = public as $$
begin
  return coalesce(length(t), 0) >= 32 and exists (select 1 from vault.decrypted_secrets where name = 'outbox_cron_token' and decrypted_secret = t);
end $$;

revoke execute on function public._e164(text), public._outbox_notification(), public._invite_email(public.invites), public._outbox_invite(),
  public.outbox_claim(int), public.outbox_done(uuid, text, text), public.outbox_check_token(text) from public, anon, authenticated;
grant execute on function public.outbox_claim(int), public.outbox_done(uuid, text, text), public.outbox_check_token(text) to service_role;
revoke execute on function public.invite_resend(uuid), public.profile_notify_set(boolean, boolean, text), public.outbox_test(text) from public, anon;
grant execute on function public.invite_resend(uuid), public.profile_notify_set(boolean, boolean, text), public.outbox_test(text) to authenticated, service_role;
revoke all on public.outbox from anon;

-- Once a minute, if anything is waiting, call the function. The token is made inside Vault and only ever leaves the
-- database in that call. (Skipped where the platform has no pg_net or Vault, such as the local test database.)
do $$
begin
  if exists (select 1 from pg_available_extensions where name = 'pg_net') and exists (select 1 from pg_namespace where nspname = 'vault') then
    create extension if not exists pg_net with schema extensions;
    if not exists (select 1 from vault.secrets where name = 'outbox_cron_token') then
      perform vault.create_secret(encode(gen_random_bytes(24), 'hex'), 'outbox_cron_token', 'Token the scheduler sends to the send-outbox function');
    end if;
    perform cron.schedule('ecs-send-outbox', '* * * * *', $cron$
      select net.http_post(url := (select functions_url from public.platform) || '/send-outbox',
        headers := jsonb_build_object('Content-Type', 'application/json', 'x-outbox-token', (select decrypted_secret from vault.decrypted_secrets where name = 'outbox_cron_token')),
        body := '{}'::jsonb, timeout_milliseconds := 25000)
      where (select functions_url from public.platform) <> '' and exists (select 1 from public.outbox where status = 'queued' and next_try_at <= now());
    $cron$);
  end if;
end $$;
