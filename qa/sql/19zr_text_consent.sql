-- Permission to text, and requests from the website.
do $$
declare u_o uuid; u_p uuid; u_e uuid; u_b uuid; co uuid; cob uuid; cust uuid; j jsonb; n0 int; n1 int; tok text; r record; cid uuid; lead uuid;
begin
  perform t.as_admin();
  select id into u_o from auth.users where email = 'owner@a.test'; select id into u_p from auth.users where email = 'pm@a.test'; select id into u_e from auth.users where email = 'emp@a.test'; select id into u_b from auth.users where email = 'owner@b.test';
  select company_id into co from profiles where id = u_o; select company_id into cob from profiles where id = u_b;
  begin
    insert into customers (company_id, name, email, phone) values (co, 'Consent Homes', 'cy@consent.test', '(214) 555-0177') returning id into cust;
    select count(*) into n0 from outbox where company_id = co;

    -- the public form
    perform t.as_anon();
    perform t.refused($q$select * from sms_consents$q$, 'a visitor can''t read who agreed');
    perform t.refused(format($q$select sms_consent_submit('{"company":"%s","name":"Cy Young","phone":"214-555-0177"}')$q$, co), 'the box has to be ticked');
    perform t.refused(format($q$select sms_consent_submit('{"company":"%s","name":"Cy Young","phone":"555-0177","agree":true}')$q$, co), 'the number needs its area code');
    perform t.refused(format($q$select sms_consent_submit('{"company":"%s","name":"C","phone":"214-555-0177","agree":true}')$q$, co), 'and a name');
    perform t.refused($q$select sms_consent_submit('{"company":"not-a-company","name":"Cy Young","phone":"214-555-0177","agree":true}')$q$, 'a form that points nowhere is refused');
    perform t.ok((sms_consent_submit(jsonb_build_object('company', co, 'name', 'Bot', 'phone', '214-555-0199', 'agree', true, 'website', 'http://spam.test'))->>'ok')::boolean, 'a script that fills the hidden field is told it worked');
    perform t.ok((sms_consent_submit(jsonb_build_object('company', co, 'name', 'Cy Young', 'phone', '(214) 555-0177', 'email', 'Cy@Consent.test', 'agree', true, 'wording', 'I agree to get texts from Acme Electric.', 'page', 'https://acme.test/text-messages/'))->>'ok')::boolean, 'a visitor agrees on the website');
    perform sms_consent_submit(jsonb_build_object('company', co, 'name', 'Cy Young', 'phone', '214.555.0177', 'agree', true));
    perform t.as_admin();
    perform t.ok((select count(*) = 1 from sms_consents where company_id = co and phone = '+12145550177' and source = 'web' and ended_at is null and wording = 'I agree to get texts from Acme Electric.' and email = 'cy@consent.test' and page = 'https://acme.test/text-messages/')
      and not exists (select 1 from sms_consents where phone = '+12145550199'), 'one record with the words they agreed to; agreeing twice changes nothing; the script left none');
    perform t.ok((select count(*) = n0 + 1 from outbox where company_id = co) and exists (select 1 from outbox where company_id = co and channel = 'sms' and to_addr = '+12145550177' and subject like 'You''re signed up%STOP to opt out.' and user_id is null), 'and one welcome text that says how to stop');

    -- texts to customers need it
    perform t.as_user(u_p);
    perform message_add(jsonb_build_object('customer_id', cust, 'kind', 'sms', 'body', 'On our way.'));
    perform t.refused(format($q$select message_add('{"customer_id":"%s","kind":"sms","body":"Hello","to":"214-555-0188"}')$q$, cust), 'a text to a number that hasn''t agreed is refused');
    j := sms_consent_status(array['(214) 555-0177', '214-555-0188']);
    perform t.ok(j->'agreed' = '["(214) 555-0177"]'::jsonb, 'the office can see which numbers agreed');
    perform t.refused($q$select sms_consent_invite('pat@nowhere.test')$q$, 'the sign-up form can''t be emailed before the company has one');
    perform t.as_user(u_o); update companies set text_signup_url = 'https://acme.test/text-messages/' where id = co;
    perform t.as_user(u_p); perform sms_consent_invite('Pat@Nowhere.test', cust);
    perform t.as_admin();
    perform t.ok(exists (select 1 from outbox where company_id = co and channel = 'email' and to_addr = 'pat@nowhere.test' and subject like 'Get text updates from %' and body like '%https://acme.test/text-messages/%STOP%')
      and exists (select 1 from messages where customer_id = cust and channel = 'email' and addr = 'pat@nowhere.test'), 'the sign-up form is emailed and shows in the customer''s thread');
    perform t.as_user(u_b); perform t.ok(sms_consent_status(array['214-555-0177'])->'agreed' = '[]'::jsonb and jsonb_array_length(sms_consents_list()) = 0, 'agreeing to one company is not agreeing to another');
    perform t.as_user(u_e); perform t.refused($q$select sms_consents_list()$q$, 'a field employee can''t see the list');

    -- a person's own switch
    perform t.as_user(u_p); perform profile_notify_set(true, true, '214-555-0123');
    perform t.as_admin();
    perform t.ok((select count(*) = 1 from sms_consents where company_id = co and user_id = u_p and source = 'account' and phone = '+12145550123' and ended_at is null and wording like '%Message and data rates may apply%')
      and exists (select 1 from outbox where user_id = u_p and channel = 'sms' and subject like 'You''re signed up%'), 'turning texts on is recorded as agreement, with a welcome text');
    perform _notify(u_p, 'A thing happened', '', '/jobs');
    perform t.ok(exists (select 1 from outbox where user_id = u_p and channel = 'sms' and subject = 'A thing happened'), 'and their notifications are texted');
    perform t.as_user(u_p); perform outbox_test('sms'); perform profile_notify_set(true, true, '214-555-0124');
    perform t.as_admin();
    perform t.ok((select count(*) = 1 from sms_consents where user_id = u_p and phone = '+12145550123' and ended_at is not null) and (select count(*) = 1 from sms_consents where user_id = u_p and phone = '+12145550124' and ended_at is null), 'a new number ends the old agreement and starts one for the new number');
    perform t.as_user(u_p); perform profile_notify_set(true, false, '214-555-0124');
    perform t.as_admin();
    perform t.ok(not exists (select 1 from sms_consents where user_id = u_p and ended_at is null), 'turning texts off ends it');
    perform t.as_user(u_p); perform t.refused($q$select outbox_test('sms')$q$, 'and a test text is refused until they turn texts back on');

    -- STOP
    perform t.as_admin();
    update outbox set status = 'sending' where company_id = co and channel = 'sms' and to_addr = '+12145550177' and subject = 'On our way.' returning id into cid;
    perform outbox_done(cid, 'failed', 'Twilio 400: {"code": 21610, "message": "Attempt to send to unsubscribed recipient"}');
    perform t.ok(exists (select 1 from sms_consents where company_id = co and phone = '+12145550177' and ended_at is not null and ended_how = 'Replied STOP'), 'a reply of STOP ends the agreement');
    perform t.as_user(u_p); perform t.refused(format($q$select message_add('{"customer_id":"%s","kind":"sms","body":"Still there?"}')$q$, cust), 'and no more texts go to that number');
    perform t.as_anon(); perform sms_consent_submit(jsonb_build_object('company', co, 'name', 'Cy Young', 'phone', '214-555-0177', 'agree', true));
    perform t.as_user(u_o); j := sms_consents_list();
    perform t.ok((select count(*) = 1 from jsonb_array_elements(j) x where x->>'phone' = '+12145550177' and x->>'ended_at' is null), 'they can sign up again later');
    select (x->>'id')::uuid into cid from jsonb_array_elements(j) x where x->>'phone' = '+12145550177' and x->>'ended_at' is null;
    perform sms_consent_end(cid);
    perform t.ok((select count(*) = 0 from jsonb_array_elements(sms_consents_list()) x where x->>'phone' = '+12145550177' and x->>'ended_at' is null), 'the office can stop a number that asked by phone');
    perform t.refused(format($q$select sms_consent_end('%s')$q$, cid), 'but only once');

    -- the website's request form
    select count(*) into n1 from leads where company_id = co;
    perform t.as_anon();
    perform t.refused(format($q$select web_request_submit('{"company":"%s","name":"Rae Builder"}')$q$, co), 'a request needs a way to reach them');
    perform t.ok((web_request_submit(jsonb_build_object('company', co, 'name', 'Rae Builder', 'phone', '972-555-0101', 'email', 'rae@builder.test', 'type', 'Commercial construction', 'details', 'Tenant finish-out, 4,000 sq ft.', 'agree', true, 'wording', 'I agree to texts.'))->>'ok')::boolean, 'a visitor asks for a bid');
    perform web_request_submit(jsonb_build_object('company', co, 'name', 'Cy Young', 'email', 'cy@consent.test', 'type', 'Solar'));
    perform t.as_admin();
    select l.id into lead from leads l join customers c on c.id = l.customer_id where l.company_id = co and l.source = 'Website' and c.name = 'Rae Builder' and c.kind = 'commercial' and l.title = 'Rae Builder: Commercial construction' and l.notes like 'Tenant finish-out%972-555-0101%' and l.stage_id is not null;
    perform t.ok(lead is not null and (select count(*) = n1 + 2 from leads where company_id = co), 'it becomes a lead under a new customer');
    perform t.ok(exists (select 1 from leads where company_id = co and customer_id = cust and title = 'Cy Young: Solar'), 'a request from a known address goes under that customer');
    perform t.ok(exists (select 1 from notifications where company_id = co and user_id = u_o and title = 'New request from the website' and link = '/leads/' || lead), 'the office is told');
    perform t.ok(exists (select 1 from sms_consents where company_id = co and phone = '+19725550101' and source = 'web' and ended_at is null), 'ticking the text box on the request is agreement too');
    perform t.ok(not exists (select 1 from leads where company_id = cob and source = 'Website'), 'none of it lands in another company');
    raise exception 'undo';
  exception when others then if sqlerrm <> 'undo' then raise; end if; end;
  perform t.as_admin();
end $$;
