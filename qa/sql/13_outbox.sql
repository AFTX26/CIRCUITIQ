-- Email and text delivery: what gets queued for whom, who can see it, and how the sender's claim/retry cycle behaves.
do $$
declare o uuid; l1 uuid; p uuid; m uuid; x uuid; so uuid; co uuid; n int; r record; a uuid; b uuid; c uuid; nid bigint;
begin
  perform t.as_admin();
  select id into o from auth.users where email = 'owner@a.test'; select id into l1 from auth.users where email = 'lead1@crew.test';
  select id into p from auth.users where email = 'pm@a.test'; select id into m from auth.users where email = 'emp@a.test';
  select id into x from auth.users where email = 'owner@b.test'; select id into so from auth.users where email = 'sampleowner@sample.test';
  select company_id into co from profiles where id = o;
  delete from outbox;
  perform t.ok(_e164('(469) 555-0101') = '+14695550101' and _e164('1-469-555-0101') = '+14695550101' and _e164('469.555.0101') = '+14695550101' and _e164('+44 20 7946 0958') = '+442079460958'
    and _e164('555-0101') is null and _e164('') is null and _e164('069 555 0101') is null and _e164(null) is null, 'phone numbers typed any way become +1 numbers; partial ones are not textable');

  -- what a notification queues
  perform _notify(l1, 'New work order: WO-9 Rough-in', 'Respond by Dec 8.', '/crew/work-orders/abc');
  perform t.ok((select count(*) from outbox where user_id = l1) = 1 and (select channel = 'email' and to_addr = 'lead1@crew.test' and subject = 'New work order: WO-9 Rough-in' and link = '/crew/work-orders/abc' and status = 'queued' from outbox where user_id = l1),
    'a notification is queued as an email by default, and not as a text');
  perform t.as_user(l1);
  perform t.refused($q$select profile_notify_set(true, true, '555-0101')$q$, 'texts can''t be turned on without a full mobile number');
  perform profile_notify_set(true, true, '(469) 555-0101');
  perform t.as_admin();
  perform _notify(l1, 'Scheduled: WO-9', 'Start Dec 10.', '/crew');
  perform t.ok((select count(*) from outbox where user_id = l1 and subject = 'Scheduled: WO-9') = 2 and (select to_addr from outbox where user_id = l1 and subject = 'Scheduled: WO-9' and channel = 'sms') = '+14695550101',
    'once a crew lead opts in, each notification goes by email and by text');
  perform t.as_user(l1); perform profile_notify_set(false, false, '(469) 555-0101'); perform t.as_admin();
  perform _notify(l1, 'Quiet', '', '');
  perform t.ok((select count(*) from outbox where subject = 'Quiet') = 0 and (select count(*) from notifications where title = 'Quiet') = 1, 'with both turned off the notification stays in the app only');
  perform t.as_user(l1); perform profile_notify_set(true, true, '(469) 555-0101');

  -- who can see the delivery log
  perform t.ok((select count(*) from outbox where subject not like 'You''re signed up%') = 3 and (select count(*) from outbox where subject like 'You''re signed up%' and channel = 'sms') >= 1, 'a crew lead sees their own messages, the welcome text included');
  perform t.refused($q$select * from outbox_claim(5)$q$, 'a signed-in person can''t claim the queue');
  perform t.refused($q$select outbox_done(gen_random_uuid(), 'sent')$q$, 'a signed-in person can''t mark messages sent');
  perform t.refused($q$update outbox set status = 'sent'$q$, 'a signed-in person can''t edit the queue');
  perform t.refused($q$insert into outbox (company_id, channel, to_addr) select company_id, 'email', 'someone@else.test' from profiles limit 1$q$, 'a signed-in person can''t queue mail to anyone');
  perform t.as_user(m); perform t.ok((select count(*) from outbox) = 0, 'an employee sees nobody else''s messages');
  perform t.as_user(o); perform t.ok((select count(*) from outbox where subject not like 'You''re signed up%') = 3, 'the owner sees the company''s delivery log');
  perform t.as_user(x); perform t.ok((select count(*) from outbox) = 0, 'another company sees none of it');
  perform t.as_anon(); perform t.refused($q$select count(*) from outbox$q$, 'a visitor can''t read the queue');

  -- invitations are emailed
  perform t.as_user(o);
  insert into invites (email, role, full_name) values ('newhire@a.test', 'employee', 'Nina Newhire') returning id into a;
  select * into r from outbox where to_addr = 'newhire@a.test';
  perform t.ok(r.channel = 'email' and r.subject = 'You''re invited to Acme Electric on CircuitIQ' and r.body like 'Olive Owner invited you to join Acme Electric as a field employee.%' and r.body like '%(newhire@a.test)%' and r.user_id is null and r.link = '/',
    'an invitation is emailed to the invited address, saying who invited them and how to get in');
  perform invite_resend(a); perform invite_resend(a);
  perform t.refused(format($q$select invite_resend(%L)$q$, a), 'an invitation can''t be re-sent more than three times an hour');
  perform t.as_user(m); perform t.refused(format($q$select invite_resend(%L)$q$, a), 'an employee can''t re-send invitations');
  perform t.as_user(x); perform t.refused(format($q$select invite_resend(%L)$q$, a), 'another company can''t re-send this company''s invitation');

  -- test messages
  perform t.as_user(p);
  perform outbox_test('email');
  perform t.ok((select to_addr = 'pm@a.test' and subject = 'Test from CircuitIQ' from outbox where user_id = p), 'a test email is queued to the person who asked');
  perform t.refused($q$select outbox_test('sms')$q$, 'a test text needs a mobile number on file');
  perform outbox_test('email'); perform outbox_test('email'); perform outbox_test('email'); perform outbox_test('email');
  perform t.refused($q$select outbox_test('email')$q$, 'no more than five tests an hour');

  -- the sender's cycle (as the server)
  perform t.as_admin();
  update platform set site_url = 'https://app.example.com';
  select count(*) into n from outbox where status = 'queued';
  select count(*) into nid from outbox_claim(2);
  perform t.ok(nid = 2 and (select count(*) from outbox where status = 'sending' and attempts = 1) = 2, 'a run claims the oldest messages and marks them sending');
  select count(*) into nid from outbox_claim(50);
  perform t.ok(nid = n - 2 and (select count(*) from outbox where status = 'queued') = 0 and (select max(attempts) from outbox) = 1, 'a second run gets the rest and never the same message twice');
  update outbox set status = 'queued', attempts = 0, created_at = case when subject = 'New work order: WO-9 Rough-in' then now() - interval '1 hour' else created_at end;   -- one test = one transaction = one timestamp, so make the oldest one older
  select * into r from outbox_claim(1);
  perform t.ok(r.company = 'Acme Electric' and r.site_url = 'https://app.example.com' and r.subject = 'New work order: WO-9 Rough-in' and r.to_addr = 'lead1@crew.test', 'the sender gets the message, the company name and the site address');
  a := r.id;
  perform outbox_done(a, 'sent');
  perform t.ok((select status = 'sent' and sent_at is not null from outbox where id = a) and (select emailed_at is not null and texted_at is null from notifications where title = 'New work order: WO-9 Rough-in'),
    'a sent email is marked sent, on the message and on the notification');
  perform outbox_done(a, 'failed', 'late answer');
  perform t.ok((select status = 'sent' and error = '' from outbox where id = a), 'a message already settled can''t be settled again');
  select id into b from outbox_claim(1);
  perform outbox_done(b, 'retry', 'Resend 503: busy');
  perform t.ok((select status = 'queued' and error = 'Resend 503: busy' and next_try_at between now() + interval '3 minutes' and now() + interval '5 minutes' from outbox where id = b)
    , 'a busy provider puts the message back with a four-minute wait');
  perform t.ok(not exists (select 1 from outbox_claim(50) q where q.id = b), 'and it isn''t picked up again before then');
  update outbox set status = 'sending', attempts = 5 where id = b;
  perform outbox_done(b, 'retry', 'Resend 503: still busy');
  perform t.ok((select status = 'failed' from outbox where id = b), 'after five tries it is given up on');
  select id into c from outbox where status = 'sending' limit 1;
  perform outbox_done(c, 'skipped', 'Email isn''t connected yet.');
  perform t.ok((select status = 'skipped' and error = 'Email isn''t connected yet.' from outbox where id = c), 'with no provider connected the message is skipped and says why');
  update outbox set status = 'sending', next_try_at = now() - interval '11 minutes' where id = c;
  perform t.ok(exists (select 1 from outbox_claim(50) q where q.id = c), 'a message stranded mid-send is picked up again after ten minutes');

  -- sample data and removed people don't leave mail behind
  delete from outbox;
  perform t.as_user(so); perform demo_load(); perform t.as_admin();
  perform t.ok((select count(*) from outbox) = 0, 'loading sample data queues no email');
  perform t.as_user(so); perform demo_clear(); perform t.as_admin();
  raise notice 'ALL CHECKS PASSED';
end $$;
