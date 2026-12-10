-- Electronic signing: send and remind, consent, and the owner's countersignature on a contract.
do $$
declare u_o uuid; u_p uuid; u_s uuid; u_b uuid; co uuid; cust uuid; job uuid; k uuid; tok text; j jsonb; n int; sig text := 'data:image/png;base64,iVBORw0KGgo=';
begin
  perform t.as_admin();
  select id into u_o from auth.users where email = 'owner@a.test'; select id into u_p from auth.users where email = 'pm@a.test'; select id into u_s from auth.users where email = 'sched@a.test'; select id into u_b from auth.users where email = 'owner@b.test';
  select company_id into co from profiles where id = u_o; select id into cust from customers where company_id = co and name = 'Bluebonnet Homes';
  begin
    perform t.as_user(u_o);
    insert into jobs (name, customer_id, address, city, sqft_living) values ('3 Signing Ct', cust, '3 Signing Ct', 'Celina', 1800) returning id into job;
    insert into contracts (job_id, title, body) values (job, 'Electrical work agreement', 'The contractor will wire the house at 3 Signing Ct for the agreed price.') returning id into k;
    tok := contract_send(k);

    -- sending the link
    perform t.as_user(u_s); perform t.refused(format($q$select sign_link_send(%L, 'bo@builder.test', null)$q$, tok), 'a scheduler can''t send a signing link');
    perform t.as_user(u_b); perform t.refused(format($q$select sign_link_send(%L, 'bo@builder.test', null)$q$, tok), 'another company can''t send it');
    perform t.as_user(u_p);
    perform t.refused(format($q$select sign_link_send(%L, '', '')$q$, tok), 'it needs an email address or a mobile number');
    perform t.refused(format($q$select sign_link_send(%L, 'not-an-email', null)$q$, tok), 'a bad email address is refused');
    perform t.refused(format($q$select sign_link_send(%L, null, '12')$q$, tok), 'and a bad phone number');
    perform t.as_user(u_p); perform t.refused(format($q$select sign_link_send(%L, null, '(214) 555-0142')$q$, tok), 'a text alone to a number that hasn''t agreed to texts is refused');
    perform t.as_admin(); insert into sms_consents (company_id, phone, name, source, wording) values (co, '+12145550142', 'Bo Builder', 'web', 'Agreed on the website.'); select count(*) into n from outbox;
    perform t.as_user(u_p); j := sign_link_send(tok, ' Bo@Builder.test ', '(214) 555-0142', 'Call me with any questions.');
    perform t.ok((j->>'queued')::int = 2 and not (j->>'reminder')::boolean, 'the link is queued as an email and a text');
    perform t.as_admin();
    perform t.ok((select count(*) from outbox) = n + 2 and (select bool_and(link = '/sign/' || tok and company_id = co and user_id is null) from outbox where link = '/sign/' || tok), 'both carry the signing link and belong to no user');
    perform t.ok((select subject = 'Contract to review and sign: Electrical work agreement' and body like 'Acme Electric sent you a contract%' and body like '%Call me with any questions.%' and to_addr = 'bo@builder.test' from outbox where link = '/sign/' || tok and channel = 'email'), 'the email names the company, the document and carries the note');
    perform t.ok((select to_addr = '+12145550142' from outbox where link = '/sign/' || tok and channel = 'sms'), 'the text goes to the number in full form');
    perform t.ok((select sent_to_email = 'bo@builder.test' and send_count = 1 and last_sent_at is not null from sign_links where token = tok), 'who it went to and when is kept on the link');
    perform t.as_user(u_p); j := sign_link_send(tok, 'bo@builder.test', null);
    perform t.as_admin(); perform t.ok((j->>'reminder')::boolean and (select count(*) = 1 from outbox where link = '/sign/' || tok and subject like 'Reminder: Contract to review%'), 'sending again is a reminder');
    update sign_links set send_count = 6 where token = tok; perform t.as_user(u_p);
    perform t.refused(format($q$select sign_link_send(%L, 'bo@builder.test', null)$q$, tok), 'a link can be sent six times at most');

    -- countersigning comes after the customer
    perform t.as_user(u_o); perform t.refused(format($q$select contract_countersign(%L, 'Sam Owner', 'Owner', %L)$q$, k, sig), 'the owner can''t countersign before the customer signs');
    -- consent
    perform t.as_admin(); perform set_config('request.jwt.claims', '', true); perform set_config('role', 'anon', true);
    perform t.refused(format($q$select sign_submit(%L, 'accepted', 'Bo Builder', 'Owner', %L, false)$q$, tok, sig), 'accepting without agreeing to sign electronically is refused');
    perform sign_submit(tok, 'accepted', 'Bo Builder', 'Owner', sig, true);
    j := sign_get(tok); perform t.ok(j->>'state' = 'accepted' and j->>'consent_at' is not null and j->'countersign' = 'null'::jsonb, 'the customer signs, consent is recorded, and no countersignature shows yet');
    perform t.as_admin();
    perform t.ok((select count(*) >= 1 from notifications nt join profiles p on p.id = nt.user_id where p.company_id = co and p.role = 'owner' and nt.title like 'Contract signed:%'), 'every owner is told the customer signed');
    perform t.as_user(u_p); perform t.refused(format($q$select sign_link_send(%L, 'bo@builder.test', null)$q$, tok), 'a signed link can''t be sent again');
    perform t.refused(format($q$select contract_countersign(%L, 'Pat PM', 'PM', %L)$q$, k, sig), 'only an owner countersigns');
    perform t.as_user(u_b); perform t.refused(format($q$select contract_countersign(%L, 'Other Owner', 'Owner', %L)$q$, k, sig), 'not another company''s owner');
    perform t.as_user(u_o);
    perform t.refused(format($q$select contract_countersign(%L, 'Sam Owner', 'Owner', null)$q$, k), 'a countersignature has to be drawn');
    perform contract_countersign(k, ' Sam Owner ', 'Owner', sig);
    perform t.ok((select countersigned_name = 'Sam Owner' and countersigned_by = u_o and countersigned_at is not null and status = 'signed' from contracts where id = k), 'the owner countersigns; the contract stays signed');
    perform t.refused(format($q$select contract_countersign(%L, 'Sam Owner', 'Owner', %L)$q$, k, sig), 'it can''t be countersigned twice');
    perform t.refused(format($q$update contracts set body = 'changed' where id = %L$q$, k), 'and its wording is still frozen');
    perform t.as_admin(); perform set_config('role', 'anon', true);
    j := sign_get(tok); perform t.ok(j->'countersign'->>'name' = 'Sam Owner' and j->'countersign'->>'signature' = sig, 'the customer''s link now shows both signatures');
    perform t.as_admin();
    perform t.ok((select count(*) = 1 from activity where entity_id = job and action = 'contract_countersigned'), 'the countersignature is in the job''s history');
    -- a page loaded before this change sends no consent value and still works
    perform t.as_user(u_o); insert into contracts (job_id, title, body) values (job, 'Second agreement', 'A second agreement for the same house, long enough to send.') returning id into k; tok := contract_send(k);
    perform t.as_admin(); perform set_config('role', 'anon', true); perform sign_submit(tok, 'declined', 'Bo Builder', '', null);
    perform t.as_admin(); perform t.ok((select status = 'declined' from contracts where id = k), 'the five-value call from an older page still works');
    raise exception 'undo';
  exception when others then if sqlerrm <> 'undo' then raise; end if; end;
  perform t.as_admin();
end $$;
-- the certificate record: nothing before signing; after, the times, the address and a fingerprint that follows the document
do $$
declare u_o uuid; co uuid; cust uuid; job uuid; k uuid; tok text; j jsonb; f text; sig text := 'data:image/png;base64,iVBORw0KGgo=';
begin
  perform t.as_admin(); select id into u_o from auth.users where email = 'owner@a.test'; select company_id into co from profiles where id = u_o; select id into cust from customers where company_id = co and name = 'Bluebonnet Homes';
  begin
    perform t.as_user(u_o); insert into jobs (name, customer_id, address, city, sqft_living) values ('5 Record Ct', cust, '5 Record Ct', 'Celina', 1800) returning id into job;
    insert into contracts (job_id, title, body) values (job, 'Record agreement', 'The contractor will wire the house at 5 Record Ct for the agreed price.') returning id into k; tok := contract_send(k);
    perform t.as_admin(); perform set_config('role', 'anon', true);
    j := sign_get(tok); perform t.ok(j->'record' = 'null'::jsonb and j->>'state' = 'open', 'an unsigned link gives no certificate record');
    perform set_config('request.headers', '{"x-forwarded-for":"203.0.113.9, 10.0.0.1","user-agent":"TestBrowser/1.0"}', true);
    perform sign_submit(tok, 'accepted', 'Bo Builder', 'Owner', sig, true); j := sign_get(tok); f := j->'record'->>'fingerprint';
    perform t.ok(j->'record'->>'ip' = '203.0.113.9' and j->'record'->>'browser' = 'TestBrowser/1.0' and j->'record'->>'viewed_at' is not null and j->'record'->>'reference' = left(tok, 12), 'a signed link gives the signer''s address, browser, first-opened time and a short reference');
    perform t.as_admin();
    perform t.ok(f ~ '^[0-9a-f]{64}$' and f = (select encode(sha256(convert_to(snapshot::text, 'UTF8')), 'hex') from sign_links where token = tok), 'and a SHA-256 fingerprint of the document as signed');
    perform t.as_admin(); update sign_links set snapshot = snapshot || '{"body":"tampered"}' where token = tok;
    perform t.ok((sign_get(tok)->'record'->>'fingerprint') <> f, 'the fingerprint changes if the stored document is altered');
    raise exception 'undo';
  exception when others then if sqlerrm <> 'undo' then raise; end if; end;
  perform t.as_admin();
end $$;
