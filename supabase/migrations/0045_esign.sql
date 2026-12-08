-- 0045: electronic signing, the rest of it. (1) The signing link can be emailed or texted to the customer from the
-- app, and sent again as a reminder. (2) The signer agrees to sign electronically, and that consent, the time and the
-- browser are kept with the signature. (3) After the customer signs a contract, an owner countersigns it; the
-- customer's link then shows both signatures. Owners were already told of every signing and still are.

alter table public.sign_links add column consent_at timestamptz, add column user_agent text,
  add column sent_to_email text, add column sent_to_phone text, add column last_sent_at timestamptz, add column send_count int not null default 0;
alter table public.contracts add column countersigned_at timestamptz, add column countersigned_by uuid, add column countersigned_name text, add column countersigned_title text, add column countersignature text;

-- p_consent: true when the signer ticked "I agree to sign electronically". A page loaded before this change sends
-- nothing (null) and is still accepted; a page that sends false is refused.
drop function public.sign_submit(text, text, text, text, text);
create function public.sign_submit(p_token text, p_decision text, p_name text, p_title text, p_signature text, p_consent boolean default null) returns jsonb
language plpgsql security definer set search_path = public as $$
declare s sign_links; v_ip text; v_agent text;
begin
  select * into s from sign_links where token = p_token for update;
  if not found then raise exception 'This link isn''t valid.'; end if;
  if s.kind = 'co_report' then raise exception 'This link is for viewing only.'; end if;
  if s.signed_at is not null then raise exception 'This was already %.', s.decision; end if;
  if s.revoked_at is not null or s.expires_at < now() then raise exception 'This link is no longer open. Ask for a new one.'; end if;
  if p_decision not in ('accepted','declined') then raise exception 'Choose accept or decline.'; end if;
  if length(trim(coalesce(p_name, ''))) < 2 then raise exception 'Type your full name.'; end if;
  if p_decision = 'accepted' and (p_signature is null or p_signature not like 'data:image/png;base64,%' or length(p_signature) > 400000) then
    raise exception 'Draw your signature to accept.';
  end if;
  if p_decision = 'accepted' and p_consent is false then raise exception 'Tick the box to agree to sign electronically.'; end if;
  begin v_ip := split_part(current_setting('request.headers', true)::json->>'x-forwarded-for', ',', 1); exception when others then v_ip := null; end;
  begin v_agent := left(current_setting('request.headers', true)::json->>'user-agent', 300); exception when others then v_agent := null; end;
  update sign_links set signed_at = now(), decision = p_decision, signer_name = left(trim(p_name), 120), signer_title = left(trim(coalesce(p_title, '')), 120),
    signature = case when p_decision = 'accepted' then p_signature end, signer_ip = v_ip, user_agent = v_agent,
    consent_at = case when p_decision = 'accepted' and p_consent then now() end where token = p_token;
  perform _sign_effect(s.kind, s.ref_id, s.company_id, p_decision, left(trim(p_name), 120));
  return jsonb_build_object('state', p_decision);
end $$;
revoke execute on function public.sign_submit(text, text, text, text, text, boolean) from public;
grant execute on function public.sign_submit(text, text, text, text, text, boolean) to anon, authenticated, service_role;

create or replace function public.sign_get(p_token text) returns jsonb language plpgsql security definer set search_path = public as $$
declare s sign_links; k contracts;
begin
  select * into s from sign_links where token = p_token;
  if not found then return jsonb_build_object('state', 'missing'); end if;
  if s.viewed_at is null then update sign_links set viewed_at = now() where token = p_token; end if;
  if s.kind = 'contract' then select * into k from contracts where id = s.ref_id; end if;
  return jsonb_build_object('kind', s.kind, 'snapshot', s.snapshot,
    'state', case when s.signed_at is not null then s.decision when s.revoked_at is not null then 'revoked' when s.expires_at < now() then 'expired' else 'open' end,
    'signer_name', s.signer_name, 'signer_title', s.signer_title, 'signed_at', s.signed_at, 'signature', s.signature, 'consent_at', s.consent_at,
    'countersign', case when k.countersigned_at is not null and s.decision = 'accepted' then jsonb_build_object('name', k.countersigned_name, 'title', k.countersigned_title, 'at', k.countersigned_at, 'signature', k.countersignature) end);
end $$;

-- An owner signs for the company after the customer has signed. Once both have signed the contract is fully executed.
create function public.contract_countersign(p_id uuid, p_name text, p_title text, p_signature text) returns void language plpgsql security definer set search_path = public as $$
declare k contracts;
begin
  perform _need('owner');
  select * into k from contracts where id = p_id and company_id = my_company() for update;
  if not found then raise exception 'Contract not found.'; end if;
  if k.status <> 'signed' then raise exception 'The customer signs first. This contract is %.', k.status; end if;
  if k.countersigned_at is not null then raise exception 'This contract is already countersigned.'; end if;
  if length(trim(coalesce(p_name, ''))) < 2 then raise exception 'Type your full name.'; end if;
  if p_signature is null or p_signature not like 'data:image/png;base64,%' or length(p_signature) > 400000 then raise exception 'Draw your signature.'; end if;
  perform set_config('app.contract_decide', '1', true);
  update contracts set countersigned_at = now(), countersigned_by = auth.uid(), countersigned_name = left(trim(p_name), 120), countersigned_title = left(trim(coalesce(p_title, '')), 120), countersignature = p_signature where id = p_id;
  perform set_config('app.contract_decide', '', true);
  insert into activity (company_id, entity, entity_id, action, detail, actor_name)
  values (k.company_id, case when k.job_id is not null then 'job' else 'lead' end, coalesce(k.job_id, k.lead_id), 'contract_countersigned', jsonb_build_object('number', k.number, 'title', k.title, 'by', left(trim(p_name), 120)), my_name());
  perform _notify_roles(k.company_id, '{owner,pm,estimator}', 'Contract fully signed: ' || k.title, left(trim(p_name), 120) || ' countersigned it. Both signatures are on the contract.',
    case when k.job_id is not null then '/jobs/' || k.job_id else '/leads/' || k.lead_id end || '?tab=contracts');
end $$;

-- Email or text the signing link to the customer. Sending again is the reminder. At most 6 sends per link.
create function public.sign_link_send(p_token text, p_email text, p_phone text, p_note text default '') returns jsonb language plpgsql security definer set search_path = public as $$
declare s sign_links; c companies; v_email text := lower(trim(coalesce(p_email, ''))); v_phone text := _e164(p_phone); v_what text; v_subject text; v_body text; n int := 0;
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
  return jsonb_build_object('queued', n, 'reminder', s.send_count > 0);
end $$;

revoke execute on function public.contract_countersign(uuid, text, text, text), public.sign_link_send(text, text, text, text) from public, anon;
grant execute on function public.contract_countersign(uuid, text, text, text), public.sign_link_send(text, text, text, text) to authenticated, service_role;
