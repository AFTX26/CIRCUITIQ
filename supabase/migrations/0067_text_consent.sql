-- 0067: permission to text, and requests from the company's own website.
-- A text only goes to a number that agreed to get texts from this company. Agreement is recorded two ways: the public
-- sign-up form on the company's website (customers, builders, anyone), and "Text me" under a signed-in person's own
-- Notifications (crews and staff). Each record keeps the words the person agreed to. Replying STOP ends it.
-- The website's "request a bid" form lands here too, as a lead.

alter table public.companies add column text_signup_url text not null default '';

create table public.sms_consents (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies(id) on delete cascade,
  phone text not null check (phone ~ '^\+[1-9][0-9]{7,14}$'),
  name text not null default '', email text not null default '',
  source text not null check (source in ('web','account')),
  user_id uuid references public.profiles(id) on delete set null,
  wording text not null check (length(trim(wording)) > 0), page text not null default '',
  agreed_at timestamptz not null default now(), ended_at timestamptz, ended_how text not null default ''
);
create unique index sms_consents_live on public.sms_consents (company_id, phone) where ended_at is null;
create index sms_consents_recent on public.sms_consents (company_id, agreed_at desc);
create index sms_consents_user on public.sms_consents (user_id);
alter table public.sms_consents enable row level security;   -- written and read only through the functions below
revoke all on public.sms_consents from anon, authenticated;

create function public._sms_ok(p_company uuid, p_phone text) returns boolean language sql stable security definer set search_path = public as $$
  select exists (select 1 from sms_consents where company_id = p_company and phone = _e164(p_phone) and ended_at is null)
$$;

-- The first text after someone agrees: who it is, how often, what it costs, how to stop.
create function public._sms_welcome(p_company uuid, p_phone text, p_user uuid default null) returns void language sql security definer set search_path = public as $$
  insert into outbox (company_id, user_id, channel, to_addr, subject, body, link)
  values (p_company, p_user, 'sms', p_phone, 'You''re signed up for text updates. Message frequency varies. Msg & data rates may apply. Reply HELP for help, STOP to opt out.', '', '');
$$;

-- One agreement from the website. Quietly does nothing when the number already agreed, or was tried twice today.
create function public._sms_consent_web(p_company uuid, p_name text, p_phone text, p_email text, p_wording text, p_page text) returns void language plpgsql security definer set search_path = public as $$
declare v_id uuid;
begin
  if (select count(*) from sms_consents where company_id = p_company and source = 'web' and agreed_at > now() - interval '1 hour') >= 30 then
    raise exception 'Too many sign-ups right now. Please try again in an hour, or call us.'; end if;
  if _sms_ok(p_company, p_phone) or (select count(*) from sms_consents where company_id = p_company and phone = p_phone and agreed_at > now() - interval '1 day') >= 2 then return; end if;
  begin
    insert into sms_consents (company_id, phone, name, email, source, wording, page)
    values (p_company, p_phone, p_name, p_email, 'web', coalesce(nullif(left(trim(coalesce(p_wording, '')), 1500), ''), 'Agreed to text messages on the company''s website.'), left(trim(coalesce(p_page, '')), 300)) returning id into v_id;
  exception when unique_violation then return; end;
  perform _sms_welcome(p_company, p_phone);
  insert into activity (company_id, entity, entity_id, action, detail, actor_name) values (p_company, 'sms_consent', v_id, 'text_signup', jsonb_build_object('phone', p_phone, 'source', 'web'), p_name);
end $$;

-- The public sign-up form. p: company, name, phone, email (optional), agree, wording (what the page showed), page.
create function public.sms_consent_submit(p jsonb) returns jsonb language plpgsql security definer set search_path = public as $$
declare v_co uuid; v_phone text := _e164(p->>'phone'); v_name text := left(trim(coalesce(p->>'name', '')), 120); v_email text := lower(left(trim(coalesce(p->>'email', '')), 200));
begin
  if trim(coalesce(p->>'website', '')) <> '' then return jsonb_build_object('ok', true); end if;   -- a field people never see; only a script fills it
  begin v_co := (p->>'company')::uuid; exception when others then v_co := null; end;
  if v_co is null or not exists (select 1 from companies where id = v_co) then raise exception 'This form isn''t connected. Please call us instead.'; end if;
  if length(v_name) < 2 then raise exception 'Enter your name.'; end if;
  if v_phone is null or v_phone not like '+1%' then raise exception 'Enter a US mobile number with its area code.'; end if;
  if v_email <> '' and v_email !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' then raise exception 'That email address doesn''t look right.'; end if;
  if coalesce(p->>'agree', '') <> 'true' then raise exception 'Tick the box to agree to text messages.'; end if;
  perform _sms_consent_web(v_co, v_name, v_phone, v_email, p->>'wording', p->>'page');
  return jsonb_build_object('ok', true);
end $$;

-- The website's "request a bid" form: becomes a lead, under the customer it matches or a new one, and the office is told.
-- p: company, name, phone, email, type, details, agree (optional: also agree to texts), wording, page.
create function public.web_request_submit(p jsonb) returns jsonb language plpgsql security definer set search_path = public as $$
declare v_co uuid; v_phone text := _e164(p->>'phone'); v_name text := left(trim(coalesce(p->>'name', '')), 120); v_email text := lower(left(trim(coalesce(p->>'email', '')), 200));
  v_type text := left(trim(coalesce(p->>'type', '')), 80); v_details text := left(trim(coalesce(p->>'details', '')), 2000); v_cust uuid; v_lead uuid;
begin
  if trim(coalesce(p->>'website', '')) <> '' then return jsonb_build_object('ok', true); end if;
  begin v_co := (p->>'company')::uuid; exception when others then v_co := null; end;
  if v_co is null or not exists (select 1 from companies where id = v_co) then raise exception 'This form isn''t connected. Please call us instead.'; end if;
  if length(v_name) < 2 then raise exception 'Enter your name.'; end if;
  if trim(coalesce(p->>'phone', '')) <> '' and v_phone is null then raise exception 'That phone number doesn''t look right. Include the area code.'; end if;
  if v_email <> '' and v_email !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' then raise exception 'That email address doesn''t look right.'; end if;
  if v_phone is null and v_email = '' then raise exception 'Give a phone number or an email address so we can reach you.'; end if;
  if (select count(*) from leads where company_id = v_co and source = 'Website' and created_at > now() - interval '1 hour') >= 20 then
    raise exception 'Too many requests right now. Please call us instead.'; end if;
  select id into v_cust from customers where company_id = v_co and active and ((v_email <> '' and lower(email) = v_email) or (v_phone is not null and _e164(phone) = v_phone)) order by created_at limit 1;
  if v_cust is null then
    insert into customers (company_id, name, kind, phone, email, notes)
    values (v_co, v_name, case when v_type ~* '(commercial|industrial|data)' then 'commercial' else 'homeowner' end, coalesce(trim(p->>'phone'), ''), v_email, 'Came in through the website.') returning id into v_cust;
  end if;
  insert into leads (company_id, customer_id, stage_id, title, source, notes)
  values (v_co, v_cust, (select id from lead_stages where company_id = v_co and not is_won and not is_lost order by position limit 1),
    left(v_name || case when v_type <> '' then ': ' || v_type else ': website request' end, 200), 'Website',
    concat_ws(E'\n', nullif(v_details, ''), 'From the website. ' || concat_ws(', ', v_name, nullif(trim(coalesce(p->>'phone', '')), ''), nullif(v_email, '')))) returning id into v_lead;
  insert into activity (company_id, entity, entity_id, action, detail, actor_name) values (v_co, 'lead', v_lead, 'web_request', jsonb_build_object('type', v_type), v_name);
  perform _notify_roles(v_co, '{owner,estimator,pm}', 'New request from the website', v_name || case when v_type <> '' then ': ' || v_type else '' end, '/leads/' || v_lead);
  if coalesce(p->>'agree', '') = 'true' and v_phone like '+1%' then perform _sms_consent_web(v_co, v_name, v_phone, v_email, p->>'wording', p->>'page'); end if;
  return jsonb_build_object('ok', true);
end $$;

-- "Text me" under a person's own Notifications is their agreement; turning it off, or changing the number, ends it.
create or replace function public.profile_notify_set(p_email boolean, p_sms boolean, p_phone text) returns void language plpgsql security definer set search_path = public as $$
declare p profiles; v_phone text := _e164(p_phone); v_on boolean := coalesce(p_sms, false);
begin
  if auth.uid() is null then raise exception 'Sign in first.'; end if;
  if v_on and v_phone is null then raise exception 'Enter a mobile number with its area code to get texts.'; end if;
  update profiles set notify_email = coalesce(p_email, true), notify_sms = v_on, phone = left(trim(coalesce(p_phone, '')), 40) where id = auth.uid() returning * into p;
  if p.id is null then return; end if;
  update sms_consents set ended_at = now(), ended_how = 'Turned off under Notifications' where company_id = p.company_id and user_id = p.id and source = 'account' and ended_at is null and (not v_on or phone <> v_phone);
  if v_on and not _sms_ok(p.company_id, v_phone) then
    insert into sms_consents (company_id, phone, name, email, source, user_id, wording)
    values (p.company_id, v_phone, p.full_name, p.email, 'account', p.id, 'Ticked "Text me" under Notifications: I agree to get text messages from ' || (select name from companies where id = p.company_id)
      || ' about work orders, schedules, approvals and payments. Message frequency varies. Message and data rates may apply. Reply STOP to opt out, HELP for help.');
    perform _sms_welcome(p.company_id, v_phone, p.id);
  end if;
end $$;

-- People who already had texts on keep them: their own switch was the agreement.
insert into public.sms_consents (company_id, phone, name, email, source, user_id, wording)
select distinct on (p.company_id, public._e164(p.phone)) p.company_id, public._e164(p.phone), p.full_name, p.email, 'account', p.id, 'Turned on "Text me" under Notifications before the consent record was added.'
from public.profiles p where p.notify_sms and public._e164(p.phone) is not null order by p.company_id, public._e164(p.phone), p.id;

create or replace function public._outbox_notification() returns trigger language plpgsql security definer set search_path = public as $$
declare p profiles;
begin
  select * into p from profiles where id = new.user_id;
  if p.notify_email and p.email <> '' then
    insert into outbox (company_id, user_id, notification_id, channel, to_addr, subject, body, link) values (new.company_id, p.id, new.id, 'email', p.email, new.title, new.body, new.link);
  end if;
  if p.notify_sms and _e164(p.phone) is not null and _sms_ok(new.company_id, p.phone) then
    insert into outbox (company_id, user_id, notification_id, channel, to_addr, subject, body, link) values (new.company_id, p.id, new.id, 'sms', _e164(p.phone), new.title, new.body, new.link);
  end if;
  return null;
end $$;

-- A signing link is texted only to a number that agreed. With an email address too, the email still goes and the
-- answer says the text was left out; with only a number that hasn't agreed, nothing is sent.
create or replace function public.sign_link_send(p_token text, p_email text, p_phone text, p_note text default '') returns jsonb language plpgsql security definer set search_path = public as $$
declare s sign_links; c companies; v_email text := lower(trim(coalesce(p_email, ''))); v_phone text := _e164(p_phone); v_what text; v_subject text; v_body text; n int := 0; v_skipped boolean := false;
begin
  perform _need('owner','pm','estimator');
  select * into s from sign_links where token = p_token and company_id = my_company() for update;
  if not found then raise exception 'That link isn''t one of yours.'; end if;
  if s.kind = 'co_report' then raise exception 'A report link has nothing to sign.'; end if;
  if s.signed_at is not null then raise exception 'This was already %.', s.decision; end if;
  if s.revoked_at is not null or s.expires_at < now() then raise exception 'This link is no longer open. Make a new one first.'; end if;
  if s.send_count >= 6 then raise exception 'This link has been sent 6 times. Call the customer, or make a new link.'; end if;
  if v_email <> '' and v_email !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' then raise exception 'That email address doesn''t look right.'; end if;
  if trim(coalesce(p_phone, '')) <> '' and v_phone is null then raise exception 'That phone number doesn''t look right.'; end if;
  if v_email = '' and v_phone is null then raise exception 'Give an email address or a mobile number to send it to.'; end if;
  if v_phone is not null and not _sms_ok(s.company_id, v_phone) then
    if v_email = '' then raise exception 'That number hasn''t agreed to texts yet. Email the link, or send them your text sign-up form first.'; end if;
    v_phone := null; v_skipped := true;
  end if;
  select * into c from companies where id = s.company_id;
  v_what := case s.kind when 'proposal' then 'proposal' when 'contract' then 'contract' else 'change order' end;
  v_subject := case when s.send_count > 0 then 'Reminder: ' else '' end || initcap(v_what) || ' to review and sign' || coalesce(': ' || nullif(s.snapshot->>'title', ''), coalesce(': ' || nullif(s.snapshot->>'name', ''), ''));
  v_body := c.name || ' sent you a ' || v_what || ' to review and sign online. It takes a couple of minutes on a phone or a computer.'
    || case when trim(coalesce(p_note, '')) <> '' then E'\n\n' || left(trim(p_note), 600) else '' end
    || E'\n\nThis link is yours; please don''t forward it. It stays open until ' || to_char(s.expires_at at time zone 'America/Chicago', 'FMMonth FMDD, YYYY') || '.';
  if v_email <> '' then insert into outbox (company_id, channel, to_addr, subject, body, link) values (s.company_id, 'email', v_email, v_subject, v_body, '/sign/' || s.token); n := n + 1; end if;
  if v_phone is not null then insert into outbox (company_id, channel, to_addr, subject, body, link) values (s.company_id, 'sms', v_phone, v_subject, '', '/sign/' || s.token); n := n + 1; end if;
  update sign_links set sent_to_email = nullif(v_email, ''), sent_to_phone = v_phone, last_sent_at = now(), send_count = send_count + 1 where token = p_token;
  insert into activity (company_id, entity, entity_id, action, detail, actor_name) values (s.company_id, 'sign_link', s.ref_id, case when s.send_count > 0 then 'sign_reminder_sent' else 'sign_link_sent' end, jsonb_build_object('kind', s.kind, 'email', nullif(v_email, ''), 'phone', v_phone), my_name());
  return jsonb_build_object('queued', n, 'reminder', s.send_count > 0, 'text_skipped', v_skipped);
end $$;

-- The daily reminder texts only numbers that still agree.
create or replace function public.sign_remind_due() returns int language plpgsql security definer set search_path = public as $$
declare s record; n int := 0; v_what text; v_subject text; v_body text;
begin
  for s in select l.*, c.name as company from sign_links l join companies c on c.id = l.company_id
    where l.kind in ('proposal','contract','change_order') and l.signed_at is null and l.revoked_at is null and l.expires_at > now() + interval '1 day'
      and l.send_count between 1 and 5 and l.auto_reminded < 2 and c.sign_reminder_days > 0 and l.last_sent_at < now() - make_interval(days => c.sign_reminder_days)
      and (l.sent_to_email is not null or l.sent_to_phone is not null)
      and (l.kind = 'contract' or not exists (select 1 from sign_links n where n.kind = l.kind and n.ref_id = l.ref_id and n.created_at > l.created_at))
    for update of l loop
    v_what := case s.kind when 'proposal' then 'proposal' when 'contract' then 'contract' else 'change order' end;
    v_subject := 'Reminder: ' || initcap(v_what) || ' to review and sign' || coalesce(': ' || nullif(s.snapshot->>'title', ''), coalesce(': ' || nullif(s.snapshot->>'name', ''), ''));
    v_body := s.company || ' sent you a ' || v_what || ' to review and sign online, and it is still waiting. It takes a couple of minutes on a phone or a computer.'
      || E'\n\nThis link is yours; please don''t forward it. It stays open until ' || to_char(s.expires_at at time zone 'America/Chicago', 'FMMonth FMDD, YYYY') || '.';
    if s.sent_to_email is not null then insert into outbox (company_id, channel, to_addr, subject, body, link) values (s.company_id, 'email', s.sent_to_email, v_subject, v_body, '/sign/' || s.token); end if;
    if s.sent_to_phone is not null and _sms_ok(s.company_id, s.sent_to_phone) then insert into outbox (company_id, channel, to_addr, subject, body, link) values (s.company_id, 'sms', s.sent_to_phone, v_subject, '', '/sign/' || s.token); end if;
    update sign_links set last_sent_at = now(), send_count = send_count + 1, auto_reminded = auto_reminded + 1 where token = s.token;
    insert into activity (company_id, entity, entity_id, action, detail, actor_name) values (s.company_id, 'sign_link', s.ref_id, 'sign_reminder_sent', jsonb_build_object('kind', s.kind, 'email', s.sent_to_email, 'phone', s.sent_to_phone, 'automatic', true), 'Automatic reminder');
    n := n + 1;
  end loop;
  return n;
end $$;

-- A text to a customer from Messages needs their agreement too.
create or replace function public.message_add(p jsonb) returns uuid language plpgsql security definer set search_path = public as $$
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
    if not _sms_ok(co, v_to) then raise exception 'That number hasn''t agreed to texts yet. Email them your text sign-up form first.'; end if;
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

-- When the carrier says a number replied STOP (Twilio's error 21610), the agreement ends and that person's texts go off.
create or replace function public.outbox_done(p_id uuid, p_result text, p_error text default '') returns void language plpgsql security definer set search_path = public as $$
declare o outbox;
begin
  update outbox set error = left(coalesce(p_error, ''), 300), sent_at = case when p_result = 'sent' then now() end,
    status = case when p_result = 'sent' then 'sent' when p_result = 'skipped' then 'skipped' when p_result = 'retry' and attempts < 5 then 'queued' else 'failed' end,
    next_try_at = now() + make_interval(mins => power(4, attempts)::int)
  where id = p_id and status = 'sending' returning * into o;
  if o.status = 'sent' and o.notification_id is not null then
    update notifications set emailed_at = case when o.channel = 'email' then now() else emailed_at end, texted_at = case when o.channel = 'sms' then now() else texted_at end where id = o.notification_id;
  end if;
  if o.channel = 'sms' and o.status = 'failed' and p_error like '%21610%' then
    update sms_consents set ended_at = now(), ended_how = 'Replied STOP' where company_id = o.company_id and phone = o.to_addr and ended_at is null;
    update profiles set notify_sms = false where company_id = o.company_id and notify_sms and _e164(phone) = o.to_addr;
    update memberships set notify_sms = false where company_id = o.company_id and notify_sms and _e164(phone) = o.to_addr;
  end if;
end $$;

-- A test text goes only to someone who has texts turned on.
create or replace function public.outbox_test(p_channel text) returns void language plpgsql security definer set search_path = public as $$
declare p profiles;
begin
  select * into p from profiles where id = auth.uid() and active;
  if not found then raise exception 'Sign in first.'; end if;
  if p_channel not in ('email','sms') then raise exception 'Choose email or text.'; end if;
  if (select count(*) from outbox where user_id = p.id and subject = 'Test from CircuitIQ' and created_at > now() - interval '1 hour') >= 5 then
    raise exception 'That''s five tests in an hour. Try again later.'; end if;
  if p_channel = 'sms' and _e164(p.phone) is null then raise exception 'Add your mobile number first.'; end if;
  if p_channel = 'sms' and not (p.notify_sms and _sms_ok(p.company_id, p.phone)) then raise exception 'Turn on "Text me" under your own Notifications first.'; end if;
  insert into outbox (company_id, user_id, channel, to_addr, subject, body, link)
  values (p.company_id, p.id, p_channel, case p_channel when 'email' then p.email else _e164(p.phone) end, 'Test from CircuitIQ',
    'This is a test. If you''re reading it, ' || case p_channel when 'email' then 'email' else 'text' end || ' delivery is working.', '/');
end $$;

-- For the office: which of these numbers have agreed, and where the sign-up form is.
create function public.sms_consent_status(p_phones text[]) returns jsonb language plpgsql stable security definer set search_path = public as $$
declare co uuid := my_company();
begin
  perform _need('owner','pm','estimator','scheduler','accounting');
  return jsonb_build_object('signup_url', (select text_signup_url from companies where id = co),
    'agreed', (select coalesce(jsonb_agg(x), '[]') from unnest(coalesce(p_phones, '{}')) x where _sms_ok(co, x)));
end $$;

-- Email someone the sign-up form. With a customer, it shows in their Messages thread.
create function public.sms_consent_invite(p_email text, p_customer uuid default null) returns void language plpgsql security definer set search_path = public as $$
declare co companies; v_email text := lower(trim(coalesce(p_email, ''))); v_subject text; v_body text; v_out uuid;
begin
  perform _need('owner','pm','estimator','scheduler','accounting');
  select * into co from companies where id = my_company();
  if co.text_signup_url !~ '^https://[^\s]+$' then raise exception 'Add the address of your text sign-up page under Settings, Company first.'; end if;
  if v_email !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' then raise exception 'Enter the email address to send the form to.'; end if;
  if p_customer is not null and not exists (select 1 from customers where id = p_customer and company_id = co.id) then raise exception 'Choose a customer.'; end if;
  v_subject := 'Get text updates from ' || co.name;
  if (select count(*) from outbox where company_id = co.id and channel = 'email' and to_addr = v_email and subject = v_subject and created_at > now() - interval '1 day') >= 2 then
    raise exception 'That form was already emailed to them twice today.'; end if;
  v_body := co.name || ' can text you links to review and sign, appointment reminders and updates about your project. To agree, fill in the short form on our website:'
    || E'\n\n' || co.text_signup_url || E'\n\nMessage frequency varies. Message and data rates may apply. You can stop at any time by replying STOP. Agreeing is optional.';
  insert into outbox (company_id, channel, to_addr, subject, body, link) values (co.id, 'email', v_email, v_subject, v_body, '') returning id into v_out;
  if p_customer is not null then
    insert into messages (company_id, customer_id, direction, channel, addr, subject, body, outbox_id, created_name) values (co.id, p_customer, 'out', 'email', v_email, v_subject, v_body, v_out, my_name());
  end if;
end $$;

-- Who has agreed, newest first, for Settings.
create function public.sms_consents_list() returns jsonb language plpgsql stable security definer set search_path = public as $$
begin
  perform _need('owner','pm','accounting');
  return (select coalesce(jsonb_agg(to_jsonb(x) order by x.agreed_at desc), '[]') from (
    select id, phone, name, source, agreed_at, ended_at, ended_how from sms_consents where company_id = my_company() order by agreed_at desc limit 200) x);
end $$;

-- Someone asked the office to stop the texts (by phone, by email, in person).
create function public.sms_consent_end(p_id uuid) returns void language plpgsql security definer set search_path = public as $$
declare r sms_consents;
begin
  perform _need('owner','pm','accounting');
  update sms_consents set ended_at = now(), ended_how = 'Stopped by ' || coalesce(nullif(my_name(), ''), 'the office') where id = p_id and company_id = my_company() and ended_at is null returning * into r;
  if r.id is null then raise exception 'That number isn''t getting texts.'; end if;
  update profiles set notify_sms = false where company_id = r.company_id and notify_sms and _e164(phone) = r.phone;
  update memberships set notify_sms = false where company_id = r.company_id and notify_sms and _e164(phone) = r.phone;
end $$;

revoke execute on function public._sms_ok(uuid, text), public._sms_welcome(uuid, text, uuid), public._sms_consent_web(uuid, text, text, text, text, text) from public, anon, authenticated;
revoke execute on function public.sms_consent_status(text[]), public.sms_consent_invite(text, uuid), public.sms_consents_list(), public.sms_consent_end(uuid) from public, anon;
grant execute on function public.sms_consent_status(text[]), public.sms_consent_invite(text, uuid), public.sms_consents_list(), public.sms_consent_end(uuid) to authenticated, service_role;
revoke execute on function public.sms_consent_submit(jsonb), public.web_request_submit(jsonb) from public;
grant execute on function public.sms_consent_submit(jsonb), public.web_request_submit(jsonb) to anon, authenticated, service_role;
