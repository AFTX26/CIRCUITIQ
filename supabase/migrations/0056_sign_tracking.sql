-- 0056: everything out for signature on one page, and reminders that send themselves. A proposal, contract or change
-- order that was sent and hasn't been signed is reminded after a set number of days (3 unless the owner changes it,
-- 0 turns it off), at most twice, to the address it was last sent to.

alter table public.companies add column sign_reminder_days int not null default 3 check (sign_reminder_days between 0 and 30);
alter table public.sign_links add column auto_reminded int not null default 0;

create function public.sign_reminder_set(p_days int) returns void language plpgsql security definer set search_path = public as $$
begin
  perform _need('owner');
  if p_days is null or p_days < 0 or p_days > 30 then raise exception 'Choose between 0 (off) and 30 days.'; end if;
  update companies set sign_reminder_days = p_days where id = my_company();
end $$;

-- The newest link for each document: open ones, and those closed in the last 30 days.
create function public.sign_tracking() returns jsonb language plpgsql stable security definer set search_path = public as $$
declare co uuid := my_company();
begin
  perform _need('owner','pm','estimator','accounting');
  return jsonb_build_object('reminder_days', (select sign_reminder_days from companies where id = co),
    'rows', (select coalesce(jsonb_agg(to_jsonb(x) order by x.rank, x.created_at desc), '[]') from (
      select s.token, s.kind, s.ref_id, s.created_at, s.expires_at, s.viewed_at, s.signed_at, s.decision, s.signer_name, s.sent_to_email, s.sent_to_phone, s.last_sent_at, s.send_count, s.auto_reminded,
        coalesce(nullif(s.snapshot->>'title', ''), nullif(s.snapshot->>'name', ''), initcap(replace(s.kind, '_', ' '))) as title,
        coalesce(nullif(s.snapshot->>'customer', ''), cu.name, '') as customer,
        coalesce(nullif(s.snapshot->>'total', ''), nullif(s.snapshot->>'amount', ''))::numeric as amount,
        case s.kind when 'proposal' then '/estimates/' || s.ref_id when 'change_order' then '/change-orders'
          else case when ct.job_id is not null then '/jobs/' || ct.job_id || '?tab=contracts' when ct.lead_id is not null then '/leads/' || ct.lead_id || '?tab=contracts' end end as open,
        st.state, case st.state when 'countersign' then 0 when 'viewed' then 1 when 'sent' then 2 when 'not_sent' then 3 else 4 end as rank
      from (select distinct on (kind, ref_id) * from sign_links where company_id = co and kind in ('proposal','contract','change_order') order by kind, ref_id, created_at desc) s
      left join contracts ct on s.kind = 'contract' and ct.id = s.ref_id
      left join change_orders o on s.kind = 'change_order' and o.id = s.ref_id
      left join jobs j on j.id = coalesce(ct.job_id, o.job_id)
      left join customers cu on cu.id = j.customer_id
      cross join lateral (select case
        when s.signed_at is not null and s.decision = 'declined' then 'declined'
        when s.signed_at is not null and s.kind = 'contract' and ct.countersigned_at is null and ct.status <> 'void' then 'countersign'
        when s.signed_at is not null then 'signed'
        when s.revoked_at is not null then 'off'
        when s.expires_at < now() then 'expired'
        when s.viewed_at is not null then 'viewed'
        when s.send_count > 0 then 'sent' else 'not_sent' end as state) st
      where st.state in ('countersign','viewed','sent','not_sent') or (st.state <> 'off' and coalesce(s.signed_at, s.expires_at) > now() - interval '30 days')) x));
end $$;

-- Run once a day by the scheduler.
create function public.sign_remind_due() returns int language plpgsql security definer set search_path = public as $$
declare s record; n int := 0; v_what text; v_subject text; v_body text;
begin
  for s in select l.*, c.name as company from sign_links l join companies c on c.id = l.company_id
    where l.kind in ('proposal','contract','change_order') and l.signed_at is null and l.revoked_at is null and l.expires_at > now() + interval '1 day'
      and l.send_count between 1 and 5 and l.auto_reminded < 2 and c.sign_reminder_days > 0 and l.last_sent_at < now() - make_interval(days => c.sign_reminder_days)
      and (l.sent_to_email is not null or l.sent_to_phone is not null)
      and not exists (select 1 from sign_links n where n.kind = l.kind and n.ref_id = l.ref_id and n.created_at > l.created_at)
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

revoke execute on function public.sign_reminder_set(int), public.sign_tracking(), public.sign_remind_due() from public, anon;
revoke execute on function public.sign_remind_due() from authenticated;
grant execute on function public.sign_reminder_set(int), public.sign_tracking() to authenticated, service_role;
grant execute on function public.sign_remind_due() to service_role;

do $$
begin
  if exists (select 1 from pg_extension where extname = 'pg_cron') then
    perform cron.schedule('ecs-sign-reminders', '0 15 * * *', 'select public.sign_remind_due()');   -- 9 or 10 in the morning, Central
  end if;
end $$;
