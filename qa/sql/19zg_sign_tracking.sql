-- Out for signature: one list of what is waiting, and reminders that send themselves.
do $$
declare u_o uuid; u_p uuid; u_s uuid; u_b uuid; co uuid; cust uuid; job uuid; k uuid; k2 uuid; tok text; tok2 text; j jsonb; r jsonb; n int; n0 int; sig text := 'data:image/png;base64,iVBORw0KGgo=';
begin
  perform t.as_admin();
  select id into u_o from auth.users where email = 'owner@a.test'; select id into u_p from auth.users where email = 'pm@a.test'; select id into u_s from auth.users where email = 'sched@a.test'; select id into u_b from auth.users where email = 'owner@b.test';
  select company_id into co from profiles where id = u_o; select id into cust from customers where company_id = co and name = 'Bluebonnet Homes';
  begin
    perform t.as_user(u_o);
    insert into jobs (name, customer_id, address, city, sqft_living) values ('5 Tracking Ct', cust, '5 Tracking Ct', 'Celina', 1800) returning id into job;
    insert into contracts (job_id, title, body) values (job, 'Tracking agreement', 'The contractor will wire the house at 5 Tracking Ct for the agreed price.') returning id into k; tok := contract_send(k);
    insert into contracts (job_id, title, body) values (job, 'Never sent agreement', 'The contractor will also wire the detached garage for the agreed price.') returning id into k2; tok2 := contract_send(k2);
    perform t.as_user(u_s); perform t.refused('select sign_tracking()', 'a scheduler can''t see what is out for signature');
    perform t.as_user(u_p); perform t.refused('select sign_reminder_set(5)', 'only the owner sets the reminder days');
    j := sign_tracking(); select x into r from jsonb_array_elements(j->'rows') x where x->>'token' = tok;
    perform t.ok((j->>'reminder_days')::int = 3 and r->>'state' = 'not_sent' and r->>'title' = 'Tracking agreement' and r->>'customer' = 'Bluebonnet Homes' and r->>'open' = '/jobs/' || job || '?tab=contracts', 'a new link is listed as not sent, with its customer and where to open it');
    perform t.as_user(u_b); perform t.ok(not exists (select 1 from jsonb_array_elements(sign_tracking()->'rows') x where x->>'token' = tok), 'another company doesn''t see it');

    perform t.as_user(u_p); j := sign_link_send(tok, 'bo@builder.test', '(214) 555-0142');
    perform t.as_admin(); perform t.ok((j->>'text_skipped')::boolean and (j->>'queued')::int = 1 and (select sent_to_phone is null and sent_to_email = 'bo@builder.test' from sign_links where token = tok), 'a number that hasn''t agreed to texts gets the email only, and the sender is told');
    insert into sms_consents (company_id, phone, name, source, wording) values (co, '+12145550142', 'Bo Builder', 'web', 'Agreed on the website.'); update sign_links set sent_to_phone = '+12145550142' where token = tok;
    perform t.as_user(u_p);
    select x into r from jsonb_array_elements(sign_tracking()->'rows') x where x->>'token' = tok; perform t.ok(r->>'state' = 'sent' and (r->>'send_count')::int = 1, 'once sent it reads as sent');
    perform t.as_admin(); select count(*) into n0 from outbox where company_id = co;
    perform t.ok(sign_remind_due() = 0 and (select count(*) = n0 from outbox where company_id = co), 'nothing is reminded before the days are up');
    update sign_links set last_sent_at = now() - interval '4 days' where token in (tok, tok2);
    n := sign_remind_due();
    perform t.ok(n = 1 and (select count(*) = n0 + 2 from outbox where company_id = co) and (select count(*) = 2 from outbox where company_id = co and link = '/sign/' || tok and subject like 'Reminder: Contract to review and sign%')
      and (select send_count = 2 and auto_reminded = 1 from sign_links where token = tok) and (select send_count = 0 from sign_links where token = tok2), 'after the days are up the sent one is reminded by email and text; one never sent is left alone');
    perform t.ok(exists (select 1 from activity where entity = 'sign_link' and entity_id = k and action = 'sign_reminder_sent' and actor_name = 'Automatic reminder'), 'the reminder is in the history');
    perform t.ok(sign_remind_due() = 0, 'it isn''t reminded twice in a row');
    update sign_links set last_sent_at = now() - interval '4 days' where token = tok; perform t.ok(sign_remind_due() = 1, 'a second reminder goes after another wait');
    update sign_links set last_sent_at = now() - interval '4 days' where token = tok; perform t.ok(sign_remind_due() = 0 and (select send_count = 3 from sign_links where token = tok), 'and then no more: two automatic reminders at most');

    update sign_links set auto_reminded = 0 where token = tok;
    perform t.as_user(u_o); perform t.refused('select sign_reminder_set(31)', 'the days have a ceiling'); perform sign_reminder_set(0);
    perform t.as_admin(); perform t.ok(sign_remind_due() = 0, 'with reminders turned off nothing is sent'); 
    perform t.as_user(u_o); perform sign_reminder_set(3);

    perform t.as_anon(); perform sign_get(tok);
    perform t.as_user(u_p); select x into r from jsonb_array_elements(sign_tracking()->'rows') x where x->>'token' = tok; perform t.ok(r->>'state' = 'viewed', 'once the customer opens it, it reads as opened');
    perform t.as_anon(); perform sign_submit(tok, 'accepted', 'Bo Builder', 'President', sig, true);
    perform t.as_admin(); perform t.ok(sign_remind_due() = 0, 'a signed document is never reminded');
    perform t.as_user(u_p); select x into r from jsonb_array_elements(sign_tracking()->'rows') x where x->>'token' = tok;
    perform t.ok(r->>'state' = 'countersign' and r->>'signer_name' = 'Bo Builder', 'a contract the customer signed waits for the owner''s countersignature');
    raise exception 'undo';
  exception when others then if sqlerrm <> 'undo' then raise; end if; end;
  perform t.as_admin();
end $$;
