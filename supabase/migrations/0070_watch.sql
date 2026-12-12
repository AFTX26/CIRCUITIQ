-- 0070: watching the system, so a problem reaches a person instead of waiting to be noticed. Three parts:
--   1. Screen errors. When a screen crashes or throws an error nobody handled, the browser tells the database
--      (client_error). One row per distinct error per release, with a count, and with link keys, sign-in tokens and
--      email addresses scrubbed out before anything is stored.
--   2. A watch (platform_watch) that runs every ten minutes and emails the platform's alert address about new screen
--      errors, messages that could not be sent, scheduled jobs that failed, and a send queue that has stopped.
--      Each thing is reported once, and at most one alert goes out every 30 minutes.
--   3. A health word (platform_health) that anyone can read: whether the send queue and the scheduled jobs are
--      running. It gives no counts or details. An outside check (.github/workflows/uptime.yml) reads it, because the
--      watch can't email anyone when the queue itself is what stopped.
-- Alert mail belongs to no company, so a queued message may now have none.

alter table public.platform add column alert_email text not null default '', add column alerted_at timestamptz;

-- ---------- mail from the platform itself ----------
alter table public.outbox alter column company_id drop not null;

-- As in 0063, except that a row with no company goes out in the platform's name (and with nobody to reply to).
create or replace function public.outbox_claim(p_limit int default 20) returns table (id uuid, channel text, to_addr text, subject text, body text, link text, company text, site_url text, staff boolean, reply_to text)
language plpgsql security definer set search_path = public as $$
begin
  -- a run that died mid-send leaves rows "sending"; give them back after ten minutes
  update outbox o set status = 'queued' where o.status = 'sending' and o.next_try_at < now() - interval '10 minutes';
  return query
  with picked as (
    update outbox o set status = 'sending', attempts = o.attempts + 1, next_try_at = now()
    where o.id in (select x.id from outbox x where x.status = 'queued' and x.next_try_at <= now() order by x.created_at limit least(greatest(coalesce(p_limit, 20), 1), 50) for update skip locked)
    returning o.*)
  select p.id, p.channel, p.to_addr, p.subject, p.body, p.link, coalesce(c.name, 'the system watch'), (select pl.site_url from platform pl), p.user_id is not null,
    case when p.user_id is null and c.email ~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' then c.email end
  from picked p left join companies c on c.id = p.company_id;
end $$;

-- ---------- screen errors ----------
create table public.client_errors (
  id bigint generated always as identity primary key,
  fingerprint text not null, release text not null default '',
  kind text not null check (kind in ('render','error','promise')),
  message text not null, stack text not null default '', path text not null default '', agent text not null default '',
  company_id uuid references public.companies(id) on delete set null,
  user_id uuid references public.profiles(id) on delete set null, role text not null default '',
  count int not null default 1, first_at timestamptz not null default now(), last_at timestamptz not null default now(), alerted_at timestamptz,
  unique (fingerprint, release)
);
create index client_errors_new on public.client_errors (last_at) where alerted_at is null;
create index client_errors_company on public.client_errors (company_id);
create index client_errors_user on public.client_errors (user_id);
alter table public.client_errors enable row level security;   -- no policies: written and read only by the functions below
revoke all on public.client_errors from anon, authenticated;

-- What the watch has already reported (a failed send, a failed job run, a stalled queue), so it says each thing once.
create table public.watch_seen (kind text not null, ref text not null, at timestamptz not null default now(), primary key (kind, ref));
alter table public.watch_seen enable row level security;
revoke all on public.watch_seen from anon, authenticated;

-- Takes out anything that works as a key or names a person: link keys (48 hex characters), sign-in tokens, API keys, email addresses.
create function public._scrub(t text) returns text language sql immutable set search_path = public as $$
  select regexp_replace(regexp_replace(regexp_replace(regexp_replace(coalesce(t, ''),
    'eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+', ':token', 'g'),
    'sb_(secret|publishable)_[A-Za-z0-9_-]+', ':apikey', 'g'),
    '[0-9a-fA-F]{32,}', ':key', 'g'),
    '[^@\s<>()"'']+@[^@\s<>()"'']+\.[A-Za-z]{2,}', ':email', 'g')
$$;

-- Called by the browser, signed in or not. It never raises: a report that can't be stored is dropped.
create function public.client_error(p jsonb) returns void language plpgsql security definer set search_path = public as $$
declare v_kind text := coalesce(p->>'kind', 'error'); v_msg text; v_stack text; v_path text; v_rel text; v_fp text;
begin
  if v_kind not in ('render','error','promise') then v_kind := 'error'; end if;
  v_msg := left(btrim(_scrub(p->>'message')), 500);
  if v_msg = '' then return; end if;
  v_stack := left(_scrub(p->>'stack'), 4000);
  v_path := left(_scrub(split_part(split_part(coalesce(p->>'path', ''), '?', 1), '#', 1)), 200);
  v_rel := left(coalesce(p->>'release', ''), 20);
  v_fp := md5(v_kind || '|' || v_msg || '|' || split_part(v_stack, E'\n', 2));
  update client_errors set count = count + 1, last_at = now() where fingerprint = v_fp and release = v_rel;
  if found then return; end if;
  -- a flood of different errors stops being recorded after 100 new ones in an hour
  if (select count(*) from client_errors where first_at > now() - interval '1 hour') >= 100 then return; end if;
  insert into client_errors (fingerprint, release, kind, message, stack, path, agent, company_id, user_id, role)
  values (v_fp, v_rel, v_kind, v_msg, v_stack, v_path, left(_scrub(p->>'agent'), 300), my_company(), (select pr.id from profiles pr where pr.id = auth.uid()), coalesce(my_role(), ''))
  on conflict (fingerprint, release) do update set count = client_errors.count + 1, last_at = now();
exception when others then
  return;
end $$;

-- ---------- health, in three words ----------
-- queue: stalled when a message has been due for more than 15 minutes (the sender runs every minute).
-- jobs: stopped when no scheduled job has run for 10 minutes, failing when one failed in the last 30; n/a where
-- there is no scheduler (the local test database).
create function public.platform_health() returns jsonb language plpgsql stable security definer set search_path = public as $$
declare v_queue text := 'ok'; v_jobs text := 'n/a'; n int; v_last timestamptz;
begin
  if exists (select 1 from outbox where status = 'queued' and next_try_at < now() - interval '15 minutes') then v_queue := 'stalled'; end if;
  if to_regclass('cron.job_run_details') is not null then
    execute $q$select count(*) filter (where status = 'failed' and start_time > now() - interval '30 minutes'), max(start_time)
               from cron.job_run_details where start_time > now() - interval '1 day'$q$ into n, v_last;
    v_jobs := case when v_last is null or v_last < now() - interval '10 minutes' then 'stopped' when n > 0 then 'failing' else 'ok' end;
  end if;
  return jsonb_build_object('ok', v_queue = 'ok' and v_jobs in ('ok', 'n/a'), 'queue', v_queue, 'jobs', v_jobs, 'at', now());
end $$;

-- ---------- the watch ----------
create function public.platform_watch() returns jsonb language plpgsql security definer set search_path = public as $$
declare pl platform; lines text[] := '{}'; parts text[] := '{}'; ids bigint[] := '{}'; r record; n_err int := 0; n_send int := 0; n_job int := 0; v_stalled boolean := false;
begin
  select * into pl from platform;
  delete from watch_seen where at < now() - interval '60 days';
  delete from client_errors where last_at < now() - interval '90 days';
  -- nobody to tell, or an alert went out in the last 30 minutes: leave everything unreported for a later run
  if pl.alert_email = '' or pl.alerted_at > now() - interval '30 minutes' then return jsonb_build_object('sent', false); end if;

  for r in select * from client_errors where alerted_at is null order by last_at desc limit 10 loop
    n_err := n_err + 1; ids := ids || r.id;
    lines := lines || format('Screen error on %s (%s, release %s): %s', coalesce(nullif(r.path, ''), 'an unknown screen'),
      case when r.count = 1 then 'once' else r.count || ' times' end, coalesce(nullif(r.release, ''), 'unknown'), left(r.message, 200));
  end loop;

  for r in select o.id, o.channel, o.subject, o.error, c.name from outbox o left join companies c on c.id = o.company_id
           where o.status = 'failed' and o.created_at > now() - interval '7 days'
             and not exists (select 1 from watch_seen s where s.kind = 'send' and s.ref = o.id::text)
           order by o.created_at desc limit 10 loop
    n_send := n_send + 1;
    lines := lines || format('%s could not be sent (%s, "%s"): %s', case r.channel when 'sms' then 'A text' else 'An email' end, coalesce(r.name, 'the system watch'), left(r.subject, 80), coalesce(nullif(r.error, ''), 'no reason given'));
    insert into watch_seen (kind, ref) values ('send', r.id::text) on conflict do nothing;
  end loop;

  if to_regclass('cron.job_run_details') is not null then
    for r in execute $q$select d.runid::text as ref, coalesce(j.jobname, 'job ' || d.jobid) as job, left(coalesce(d.return_message, ''), 200) as msg, d.start_time
                        from cron.job_run_details d left join cron.job j on j.jobid = d.jobid
                        where d.status = 'failed' and d.start_time > now() - interval '1 day'
                          and not exists (select 1 from public.watch_seen s where s.kind = 'job' and s.ref = d.runid::text)
                        order by d.start_time desc limit 10$q$ loop
      n_job := n_job + 1;
      lines := lines || format('Scheduled job %s failed on %s: %s', r.job, to_char(r.start_time at time zone 'America/Chicago', 'Mon FMDD at FMHH12:MI AM'), coalesce(nullif(r.msg, ''), 'no message'));
      insert into watch_seen (kind, ref) values ('job', r.ref) on conflict do nothing;
    end loop;
  end if;

  if platform_health()->>'queue' = 'stalled' and not exists (select 1 from watch_seen where kind = 'stalled' and at > now() - interval '6 hours') then
    v_stalled := true;
    lines := lines || 'Emails and texts are waiting and not going out: the send queue has been stuck for more than 15 minutes.'::text;
    insert into watch_seen (kind, ref) values ('stalled', to_char(now(), 'YYYYMMDDHH24MISS'));
  end if;

  if array_length(lines, 1) is null then return jsonb_build_object('sent', false, 'problems', 0); end if;
  if n_err > 0 then parts := parts || (n_err || ' screen error' || case when n_err = 1 then '' else 's' end); end if;
  if n_send > 0 then parts := parts || (n_send || ' failed send' || case when n_send = 1 then '' else 's' end); end if;
  if n_job > 0 then parts := parts || (n_job || ' failed job' || case when n_job = 1 then '' else 's' end); end if;
  if v_stalled then parts := parts || 'send queue stuck'::text; end if;
  insert into outbox (company_id, channel, to_addr, subject, body, link)
  values (null, 'email', pl.alert_email, 'CircuitIQ needs attention: ' || array_to_string(parts, ', '), array_to_string(lines, E'\n\n'), '');
  update client_errors set alerted_at = now() where id = any (ids);
  update platform set alerted_at = now();
  return jsonb_build_object('sent', true, 'problems', array_length(lines, 1));
end $$;

revoke execute on function public._scrub(text), public.platform_watch() from public, anon, authenticated;
grant execute on function public.platform_watch() to service_role;
revoke execute on function public.client_error(jsonb), public.platform_health() from public;
grant execute on function public.client_error(jsonb), public.platform_health() to anon, authenticated, service_role;

-- Every ten minutes. (Skipped where there is no scheduler, such as the local test database.)
do $$
begin
  if exists (select 1 from pg_extension where extname = 'pg_cron') then
    perform cron.schedule('ecs-watch', '*/10 * * * *', 'select public.platform_watch()');
  end if;
end $$;
