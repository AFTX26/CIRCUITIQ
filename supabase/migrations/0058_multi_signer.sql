-- 0058: more than one person signing a contract. Each signer gets their own link to the same frozen document. The
-- contract is signed when the last of them signs, and declined if any one declines.

alter table public.sign_links add column signer_label text not null default '';

-- The last signature is in (or a signer was dropped and the rest have signed): the contract is signed.
create function public._contract_finalize(p_ref uuid, p_decision text, p_name text) returns void language plpgsql security definer set search_path = public as $$
declare k contracts; v_names text;
begin
  select string_agg(signer_name, ', ' order by signed_at, created_at) into v_names from sign_links where kind = 'contract' and ref_id = p_ref and decision = 'accepted' and revoked_at is null;
  perform set_config('app.contract_decide', '1', true);
  update contracts set status = case when p_decision = 'accepted' then 'signed' else 'declined' end,
    signed_at = case when p_decision = 'accepted' then now() end, signed_by_name = case when p_decision = 'accepted' then coalesce(v_names, p_name) else p_name end
  where id = p_ref and status = 'sent' returning * into k;
  perform set_config('app.contract_decide', '', true);
  if k.id is null then raise exception 'This contract can no longer be signed.'; end if;
  insert into activity (company_id, entity, entity_id, action, detail, actor_name)
  values (k.company_id, case when k.job_id is not null then 'job' else 'lead' end, coalesce(k.job_id, k.lead_id), 'contract_' || k.status, jsonb_build_object('number', k.number, 'title', k.title, 'by', k.signed_by_name), p_name);
  perform _notify_roles(k.company_id, '{owner,pm,estimator}', 'Contract ' || k.status || ': ' || k.title, k.signed_by_name || case when k.status = 'signed' then ' signed it.' else ' declined it.' end,
    case when k.job_id is not null then '/jobs/' || k.job_id else '/leads/' || k.lead_id end || '?tab=contracts');
end $$;

create or replace function public._sign_effect(p_kind text, p_ref uuid, p_company uuid, p_decision text, p_name text) returns void language plpgsql security definer set search_path = public as $$
declare e estimates; co change_orders; k contracts; v_job uuid; v_left int;
begin
  if p_kind = 'proposal' then
    update estimates set status = p_decision, accepted_at = case when p_decision = 'accepted' then now() end where id = p_ref returning * into e;
    if p_decision = 'accepted' and e.lead_id is not null then
      update leads set stage_id = coalesce((select id from lead_stages where company_id = p_company and is_won order by position limit 1), stage_id), closed_at = now() where id = e.lead_id;
    end if;
    insert into activity (company_id, entity, entity_id, action, detail, actor_name) values (p_company, 'estimate', p_ref, 'proposal_' || p_decision, jsonb_build_object('signer', p_name), p_name);
    perform _notify_roles(p_company, '{owner,estimator}', 'Proposal ' || p_decision || ': ' || e.name, p_name || ' ' || p_decision || ' the proposal.', '/estimates/' || p_ref);
    if p_decision = 'accepted' then
      v_job := e.job_id;
      if v_job is null and e.lead_id is not null then
        select id into v_job from jobs where lead_id = e.lead_id and company_id = p_company and estimate_id is null order by created_at limit 1;
        if v_job is not null then update estimates set job_id = v_job where id = e.id; end if;
      end if;
      if v_job is not null then perform _job_take_estimate(e.id); end if;
    end if;
  elsif p_kind = 'change_order' then
    perform _co_decide(p_ref, p_decision, p_name);
    select * into co from change_orders where id = p_ref;
    perform _notify_roles(p_company, '{owner,pm}', 'Change order ' || co.number || ' ' || co.status, p_name || ' responded to "' || co.title || '".', '/jobs/' || co.job_id);
  elsif p_kind = 'contract' then
    select * into k from contracts where id = p_ref for update;
    if k.id is null or k.status <> 'sent' then raise exception 'This contract can no longer be signed.'; end if;
    select count(*) into v_left from sign_links where kind = 'contract' and ref_id = p_ref and signed_at is null and revoked_at is null and expires_at > now();
    if p_decision = 'accepted' and v_left > 0 then   -- others still have to sign
      insert into activity (company_id, entity, entity_id, action, detail, actor_name)
      values (p_company, case when k.job_id is not null then 'job' else 'lead' end, coalesce(k.job_id, k.lead_id), 'contract_signed_part', jsonb_build_object('number', k.number, 'title', k.title, 'by', p_name, 'waiting', v_left), p_name);
      perform _notify_roles(p_company, '{owner,pm,estimator}', p_name || ' signed: ' || k.title, 'Waiting on ' || v_left || ' more signer' || case when v_left = 1 then '' else 's' end || '.',
        case when k.job_id is not null then '/jobs/' || k.job_id else '/leads/' || k.lead_id end || '?tab=contracts');
      return;
    end if;
    if p_decision = 'declined' then update sign_links set revoked_at = now() where kind = 'contract' and ref_id = p_ref and signed_at is null and revoked_at is null; end if;
    perform _contract_finalize(p_ref, p_decision, p_name);
  end if;
end $$;

create function public.contract_add_signer(p_id uuid, p_label text default '') returns text language plpgsql security definer set search_path = public as $$
declare k contracts; s sign_links; v_token text;
begin
  perform _need('owner','pm','estimator');
  select * into k from contracts where id = p_id and company_id = my_company() for update;
  if not found then raise exception 'Contract not found.'; end if;
  if k.status <> 'sent' then raise exception 'Send the contract for signature first.'; end if;
  select * into s from sign_links where kind = 'contract' and ref_id = p_id and revoked_at is null order by created_at desc limit 1;
  if not found then raise exception 'Send the contract for signature first.'; end if;
  if (select count(*) from sign_links where kind = 'contract' and ref_id = p_id and revoked_at is null) >= 6 then raise exception 'A contract can have six signers at most.'; end if;
  insert into sign_links (company_id, kind, ref_id, snapshot, signer_label) values (k.company_id, 'contract', p_id, s.snapshot, left(trim(coalesce(p_label, '')), 80)) returning token into v_token;
  return v_token;
end $$;

-- Take a signer who hasn't signed off the contract. If everyone left has signed, the contract is signed.
create function public.contract_remove_signer(p_token text) returns void language plpgsql security definer set search_path = public as $$
declare s sign_links; k contracts; v_open int; v_done int;
begin
  perform _need('owner','pm','estimator');
  select * into s from sign_links where token = p_token and company_id = my_company() and kind = 'contract' for update;
  if not found then raise exception 'That link isn''t one of yours.'; end if;
  if s.signed_at is not null then raise exception 'They already signed.'; end if;
  if s.revoked_at is not null then return; end if;
  select * into k from contracts where id = s.ref_id for update;
  select count(*) filter (where signed_at is null), count(*) filter (where decision = 'accepted') into v_open, v_done from sign_links where kind = 'contract' and ref_id = s.ref_id and revoked_at is null and token <> p_token;
  if v_open = 0 and v_done = 0 then raise exception 'This is the only signer. Void the contract instead.'; end if;
  update sign_links set revoked_at = now() where token = p_token;
  if v_open = 0 and k.status = 'sent' then perform _contract_finalize(s.ref_id, 'accepted', my_name()); end if;
end $$;

create or replace function public.sign_get(p_token text) returns jsonb language plpgsql security definer set search_path = public as $$
declare s sign_links; k contracts;
begin
  select * into s from sign_links where token = p_token;
  if not found then return jsonb_build_object('state', 'missing'); end if;
  if s.viewed_at is null then update sign_links set viewed_at = now() where token = p_token returning * into s; end if;
  if s.kind = 'contract' then select * into k from contracts where id = s.ref_id; end if;
  return jsonb_build_object('kind', s.kind, 'snapshot', s.snapshot,
    'state', case when s.signed_at is not null then s.decision when s.revoked_at is not null then 'revoked' when s.expires_at < now() then 'expired' else 'open' end,
    'signer_name', s.signer_name, 'signer_title', s.signer_title, 'signed_at', s.signed_at, 'signature', s.signature, 'consent_at', s.consent_at, 'label', s.signer_label,
    'countersign', case when k.countersigned_at is not null and s.decision = 'accepted' then jsonb_build_object('name', k.countersigned_name, 'title', k.countersigned_title, 'at', k.countersigned_at, 'signature', k.countersignature) end,
    'cosigners', case when s.kind = 'contract' then (select coalesce(jsonb_agg(jsonb_build_object('name', o.signer_name, 'title', o.signer_title, 'at', o.signed_at, 'label', o.signer_label,
        'signature', case when s.decision = 'accepted' then o.signature end) order by o.signed_at, o.created_at), '[]')
      from sign_links o where o.kind = 'contract' and o.ref_id = s.ref_id and o.token <> s.token and o.decision = 'accepted' and o.revoked_at is null) else '[]'::jsonb end,
    'waiting', case when s.kind = 'contract' then (select count(*) from sign_links o where o.kind = 'contract' and o.ref_id = s.ref_id and o.token <> s.token and o.signed_at is null and o.revoked_at is null and o.expires_at > now()) else 0 end,
    'record', case when s.signed_at is not null then jsonb_build_object('reference', left(s.token, 12), 'created_at', s.created_at, 'viewed_at', s.viewed_at, 'sent_to', coalesce(s.sent_to_email, s.sent_to_phone),
      'ip', s.signer_ip, 'browser', s.user_agent, 'fingerprint', encode(sha256(convert_to(s.snapshot::text, 'UTF8')), 'hex')) end);
end $$;

-- Out for signature: a contract with several signers shows a row for each.
create or replace function public.sign_tracking() returns jsonb language plpgsql stable security definer set search_path = public as $$
declare co uuid := my_company();
begin
  perform _need('owner','pm','estimator','accounting');
  return jsonb_build_object('reminder_days', (select sign_reminder_days from companies where id = co),
    'rows', (select coalesce(jsonb_agg(to_jsonb(x) order by x.rank, x.created_at desc), '[]') from (
      select s.token, s.kind, s.ref_id, s.created_at, s.expires_at, s.viewed_at, s.signed_at, s.decision, s.signer_name, s.signer_label, s.sent_to_email, s.sent_to_phone, s.last_sent_at, s.send_count, s.auto_reminded,
        coalesce(nullif(s.snapshot->>'title', ''), nullif(s.snapshot->>'name', ''), initcap(replace(s.kind, '_', ' '))) as title,
        coalesce(nullif(s.snapshot->>'customer', ''), cu.name, '') as customer,
        coalesce(nullif(s.snapshot->>'total', ''), nullif(s.snapshot->>'amount', ''))::numeric as amount,
        case s.kind when 'proposal' then '/estimates/' || s.ref_id when 'change_order' then '/change-orders'
          else case when ct.job_id is not null then '/jobs/' || ct.job_id || '?tab=contracts' when ct.lead_id is not null then '/leads/' || ct.lead_id || '?tab=contracts' end end as open,
        st.state, case st.state when 'countersign' then 0 when 'viewed' then 1 when 'sent' then 2 when 'not_sent' then 3 else 4 end as rank
      from (select l.*, row_number() over (partition by l.kind, l.ref_id order by l.created_at desc) as newest,
          row_number() over (partition by l.kind, l.ref_id order by (l.revoked_at is null) desc, l.signed_at desc nulls last, l.created_at desc) as last_signed
        from sign_links l where l.company_id = co and l.kind in ('proposal','contract','change_order')) s
      left join contracts ct on s.kind = 'contract' and ct.id = s.ref_id
      left join change_orders o on s.kind = 'change_order' and o.id = s.ref_id
      left join jobs j on j.id = coalesce(ct.job_id, o.job_id)
      left join customers cu on cu.id = j.customer_id
      cross join lateral (select case
        when s.signed_at is not null and s.decision = 'declined' then 'declined'
        when s.signed_at is not null and s.kind = 'contract' and ct.status = 'signed' and ct.countersigned_at is null and s.last_signed = 1 then 'countersign'
        when s.signed_at is not null then 'signed'
        when s.revoked_at is not null then 'off'
        when s.expires_at < now() then 'expired'
        when s.viewed_at is not null then 'viewed'
        when s.send_count > 0 then 'sent' else 'not_sent' end as state) st
      where (s.newest = 1 or (s.kind = 'contract' and s.revoked_at is null))
        and (st.state in ('countersign','viewed','sent','not_sent') or (st.state <> 'off' and coalesce(s.signed_at, s.expires_at) > now() - interval '30 days'))) x));
end $$;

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
    if s.sent_to_phone is not null then insert into outbox (company_id, channel, to_addr, subject, body, link) values (s.company_id, 'sms', s.sent_to_phone, v_subject, '', '/sign/' || s.token); end if;
    update sign_links set last_sent_at = now(), send_count = send_count + 1, auto_reminded = auto_reminded + 1 where token = s.token;
    insert into activity (company_id, entity, entity_id, action, detail, actor_name) values (s.company_id, 'sign_link', s.ref_id, 'sign_reminder_sent', jsonb_build_object('kind', s.kind, 'email', s.sent_to_email, 'phone', s.sent_to_phone, 'automatic', true), 'Automatic reminder');
    n := n + 1;
  end loop;
  return n;
end $$;

revoke execute on function public._contract_finalize(uuid, text, text), public.contract_add_signer(uuid, text), public.contract_remove_signer(text) from public, anon, authenticated;
grant execute on function public.contract_add_signer(uuid, text), public.contract_remove_signer(text) to authenticated, service_role;
