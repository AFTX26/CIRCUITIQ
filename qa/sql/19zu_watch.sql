-- Watching the system (0070): screen errors recorded with keys and addresses scrubbed, the watch's alert email, and the health word.
do $$
declare u_o uuid; u_s uuid; co uuid; j jsonb; n int; r record; oid uuid; tok text := repeat('ab12', 12); rep jsonb;
begin
  perform t.as_admin();
  select id into u_o from auth.users where email = 'owner@a.test'; select id into u_s from auth.users where email = 'sched@a.test';
  select company_id into co from profiles where id = u_o;
  begin
    update outbox set status = 'skipped' where status = 'queued';   -- start from a quiet queue
    delete from client_errors; delete from watch_seen; update platform set alert_email = '', alerted_at = null;

    -- screen errors
    rep := jsonb_build_object('kind', 'render', 'message', 'Cannot read properties of undefined (reading ''name'')', 'stack', E'TypeError: Cannot read properties\n    at Portal (portal.js:10:5)',
      'path', '/portal/' || tok || '?from=email', 'release', 'abc1234', 'agent', 'Test browser');
    perform t.as_anon(); perform client_error(rep); perform client_error(rep);
    perform t.refused('select count(*) from client_errors', 'a visitor can report an error but can''t read the log');
    perform t.as_admin();
    perform t.ok((select count(*) = 1 and max(count) = 2 from client_errors), 'the same error twice is one row, counted twice');
    perform t.ok((select path = '/portal/:key' and company_id is null and user_id is null from client_errors), 'the link key is scrubbed from the path and the query string dropped');
    perform t.as_user(u_s);
    perform client_error(jsonb_build_object('kind', 'promise', 'message', 'Save failed for bo@builder.test with key ' || tok, 'path', '/schedule', 'release', 'abc1234'));
    perform t.refused('select count(*) from client_errors', 'a signed-in person can''t read the log either');
    perform t.as_admin();
    perform t.ok((select message = 'Save failed for :email with key :key' and company_id = co and user_id = u_s and role = 'scheduler' from client_errors where kind = 'promise'),
      'a signed-in report carries who and which company, with addresses and keys scrubbed');
    perform t.as_anon(); perform client_error('{"kind":"nonsense","message":"   "}'::jsonb); perform client_error(null);
    perform t.as_admin(); perform t.ok((select count(*) = 2 from client_errors), 'an empty report is dropped without an error');
    perform t.as_anon(); for n in 1..120 loop perform client_error(jsonb_build_object('message', 'flood ' || n, 'release', 'abc1234')); end loop;
    perform t.as_admin(); perform t.ok((select count(*) = 100 from client_errors), 'a flood of different errors stops being recorded at 100 in an hour');
    delete from client_errors where message like 'flood %';

    -- the health word
    perform t.as_anon(); j := platform_health();
    perform t.ok((j->>'ok')::boolean and j->>'queue' = 'ok' and j->>'jobs' = 'n/a' and (select count(*) = 4 from jsonb_object_keys(j)), 'a visitor reads the health word, and it holds four short answers and nothing else');
    perform t.as_admin();
    insert into outbox (company_id, channel, to_addr, subject, next_try_at) values (co, 'email', 'x@y.test', 'Stuck', now() - interval '20 minutes') returning id into oid;
    perform t.ok(platform_health()->>'queue' = 'stalled' and not (platform_health()->>'ok')::boolean, 'a message due for 20 minutes makes the queue read stalled');

    -- the watch
    update outbox set status = 'failed', error = 'Mailbox does not exist' where id = oid;
    perform t.ok(not (platform_watch()->>'sent')::boolean and (select count(*) = 2 from client_errors where alerted_at is null) and not exists (select 1 from watch_seen),
      'with no alert address the watch sends nothing and keeps everything for later');
    update platform set alert_email = 'ops@example.test';
    j := platform_watch();
    perform t.ok((j->>'sent')::boolean and (j->>'problems')::int = 3, 'with an address it reports two screen errors and one failed send');
    select * into r from outbox where company_id is null and to_addr = 'ops@example.test';
    perform t.ok(r.subject = 'CircuitIQ needs attention: 2 screen errors, 1 failed send' and r.body like '%/portal/:key%' and r.body like '%Mailbox does not exist%' and r.body not like '%' || tok || '%' and r.body not like '%x@y.test%',
      'the alert names each problem and carries no link key and no recipient address');
    perform t.ok((select count(*) = 0 from client_errors where alerted_at is null) and exists (select 1 from watch_seen where kind = 'send' and ref = oid::text), 'what was reported is marked');
    perform client_error(jsonb_build_object('message', 'A new one', 'release', 'abc1234'));
    perform t.ok(not (platform_watch()->>'sent')::boolean, 'a second alert waits 30 minutes');
    update platform set alerted_at = now() - interval '31 minutes';
    j := platform_watch(); perform t.ok((j->>'sent')::boolean and (j->>'problems')::int = 1, 'then only what is new is reported');
    update platform set alerted_at = now() - interval '31 minutes';
    perform t.ok((platform_watch()->>'problems')::int = 0, 'and nothing is reported twice');

    insert into outbox (company_id, channel, to_addr, subject, next_try_at) values (co, 'email', 'x@y.test', 'Stuck again', now() - interval '20 minutes');
    update platform set alerted_at = null; perform platform_watch();
    perform t.ok(exists (select 1 from outbox where company_id is null and subject = 'CircuitIQ needs attention: send queue stuck'), 'a stuck queue is reported');
    update platform set alerted_at = null; perform t.ok((platform_watch()->>'problems')::int = 0, 'once, not every ten minutes');
    update outbox set status = 'skipped' where subject = 'Stuck again';

    -- scheduled jobs (a stand-in for the scheduler's own log, which the test database doesn't have)
    create schema cron; create table cron.job (jobid bigint, jobname text); create table cron.job_run_details (jobid bigint, runid bigint, status text, return_message text, start_time timestamptz);
    insert into cron.job values (7, 'ecs-send-outbox');
    insert into cron.job_run_details values (7, 1, 'succeeded', '', now() - interval '1 minute'), (7, 2, 'failed', 'ERROR: boom', now() - interval '5 minutes');
    perform t.ok(platform_health()->>'jobs' = 'failing', 'a job that failed in the last half hour reads failing');
    update platform set alerted_at = null; perform platform_watch();
    perform t.ok(exists (select 1 from outbox where company_id is null and subject = 'CircuitIQ needs attention: 1 failed job' and body like '%ecs-send-outbox%boom%'), 'and the watch reports the failed run');
    update cron.job_run_details set start_time = now() - interval '2 hours';
    perform t.ok(platform_health()->>'jobs' = 'stopped', 'no run for ten minutes reads stopped');
    delete from cron.job_run_details where status = 'failed'; update cron.job_run_details set start_time = now();
    perform t.ok((platform_health()->>'ok')::boolean and platform_health()->>'jobs' = 'ok', 'and a recent clean run reads ok');

    -- how alert mail goes out, and who can run the watch
    perform t.ok((select count(*) >= 1 and bool_and(c.company = 'the system watch' and not c.staff and c.reply_to is null) from outbox_claim(50) c where c.to_addr = 'ops@example.test'),
      'alert mail goes out in the platform''s name, with nobody to reply to');
    perform t.as_user(u_o); perform t.refused('select platform_watch()', 'not even an owner can run the watch');
    perform t.as_anon(); perform t.refused('select platform_watch()', 'nor a visitor');
    raise exception 'undo';
  exception when others then if sqlerrm <> 'undo' then raise; end if; end;
  raise notice 'ALL CHECKS PASSED';
end $$;
