-- The communications inbox.
do $$
declare u_o uuid; u_p uuid; u_e uuid; u_b uuid; co uuid; cust uuid; job uuid; ojob uuid; j jsonb; n0 int; r record;
begin
  perform t.as_admin();
  select id into u_o from auth.users where email = 'owner@a.test'; select id into u_p from auth.users where email = 'pm@a.test'; select id into u_e from auth.users where email = 'emp@a.test'; select id into u_b from auth.users where email = 'owner@b.test';
  select company_id into co from profiles where id = u_o;
  begin
    update companies set email = 'office@acme.test', phone = '214-555-0100' where id = co;
    insert into customers (company_id, name, email, phone) values (co, 'Inbox Homes', 'Bo@InboxHomes.test', '(214) 555-0142') returning id into cust;
    insert into jobs (company_id, customer_id, name, address) values (co, cust, 'Lot 5 Inbox', '5 Inbox Way') returning id into job;
    select id into ojob from jobs where company_id = co and customer_id <> cust limit 1;
    select count(*) into n0 from outbox where company_id = co;
    perform t.as_user(u_e); perform t.refused(format($q$select message_add('{"customer_id":"%s","kind":"note","body":"x"}')$q$, cust), 'a field employee can''t write to customers');
    perform t.as_user(u_b); perform t.refused(format($q$select message_add('{"customer_id":"%s","kind":"note","body":"x"}')$q$, cust), 'nor can another company');
    perform t.as_user(u_p);
    perform t.refused(format($q$select message_add('{"customer_id":"%s","kind":"email","body":"Hello"}')$q$, cust), 'an email needs a subject');
    perform t.refused(format($q$select message_add('{"customer_id":"%s","kind":"email","subject":"Hi","body":"Hello","to":"nope"}')$q$, cust), 'and a real address');
    perform t.refused(format($q$select message_add('{"customer_id":"%s","kind":"note","body":"x","job_id":"%s"}')$q$, cust, ojob), 'a message can''t be tied to another customer''s job');
    perform message_add(jsonb_build_object('customer_id', cust, 'kind', 'email', 'subject', 'Rough-in date', 'body', 'We start Monday.', 'job_id', job));
    perform t.as_admin(); insert into sms_consents (company_id, phone, name, source, wording) values (co, '+12145550142', 'Bo Builder', 'web', 'Agreed on the website.'); perform t.as_user(u_p);
    perform message_add(jsonb_build_object('customer_id', cust, 'kind', 'sms', 'body', 'On our way.'));
    perform message_add(jsonb_build_object('customer_id', cust, 'kind', 'call_in', 'body', 'Bo called: wants two more cans in the den.'));
    perform message_add(jsonb_build_object('customer_id', cust, 'kind', 'note', 'body', 'Prefers texts after 3.'));
    perform t.as_admin();
    perform t.ok((select count(*) = n0 + 2 from outbox where company_id = co) and exists (select 1 from outbox where company_id = co and channel = 'email' and to_addr = 'bo@inboxhomes.test' and subject = 'Rough-in date' and body like 'We start Monday.%Acme Electric%' and link = '' and user_id is null)
      and exists (select 1 from outbox where company_id = co and channel = 'sms' and to_addr = '+12145550142' and subject = 'On our way.'), 'an email and a text are queued to the customer''s own address and number; a call and a note send nothing');
    update outbox set next_try_at = now() where company_id = co and to_addr = 'bo@inboxhomes.test';
    select * into r from outbox_claim(50) q where q.to_addr = 'bo@inboxhomes.test';
    perform t.ok(not r.staff and r.reply_to = 'office@acme.test', 'the sender is told a reply goes to the company''s address');
    insert into outbox (company_id, channel, to_addr, subject, body, link) values (co, 'email', 'bo@inboxhomes.test', 'Contract to review and sign', '', '/sign/abc'), (co, 'email', 'someone@else.test', 'Not theirs', '', '/sign/def');
    perform t.as_user(u_p); j := messages_list(cust);
    perform t.ok(jsonb_array_length(j->'thread') = 5 and (select count(*) = 1 from jsonb_array_elements(j->'thread') x where (x->>'auto')::boolean and x->>'subject' = 'Contract to review and sign')
      and j->'thread'->0->>'job' like 'J-%Lot 5 Inbox' and j->'customer'->>'name' = 'Inbox Homes' and jsonb_array_length(j->'customer'->'jobs') = 1, 'the thread shows what was sent, logged and sent automatically to that customer, and nothing sent to anyone else');
    perform t.ok(exists (select 1 from jsonb_array_elements(j->'threads') x where x->>'id' = cust::text and (x->>'n')::int = 4 and x->>'last_body' <> ''), 'the list shows the customer with how much was said');
    perform t.refused('select * from messages', 'messages are read only through the inbox');
    perform t.as_user(u_b); perform t.ok(messages_list(cust)->>'customer' is null and jsonb_array_length(messages_list(cust)->'thread') = 0, 'another company sees none of it');
    raise exception 'undo';
  exception when others then if sqlerrm <> 'undo' then raise; end if; end;
  perform t.as_admin();
end $$;
