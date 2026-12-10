-- A contract with more than one signer.
do $$
declare u_o uuid; u_p uuid; u_s uuid; u_b uuid; co uuid; cust uuid; job uuid; k uuid; t1 text; t2 text; t3 text; j jsonb; sig text := 'data:image/png;base64,iVBORw0KGgo=';
begin
  perform t.as_admin();
  select id into u_o from auth.users where email = 'owner@a.test'; select id into u_p from auth.users where email = 'pm@a.test'; select id into u_s from auth.users where email = 'sched@a.test'; select id into u_b from auth.users where email = 'owner@b.test';
  select company_id into co from profiles where id = u_o; select id into cust from customers where company_id = co and name = 'Bluebonnet Homes';
  begin
    perform t.as_user(u_o);
    insert into jobs (name, customer_id, address, city, sqft_living) values ('7 Cosign Ct', cust, '7 Cosign Ct', 'Celina', 1800) returning id into job;
    insert into contracts (job_id, title, body) values (job, 'Two signer agreement', 'The contractor will wire the house at 7 Cosign Ct for the agreed price.') returning id into k;
    perform t.refused(format('select contract_add_signer(%L, ''Spouse'')', k), 'a second signer can''t be added before the contract is sent');
    t1 := contract_send(k);
    perform t.as_user(u_s); perform t.refused(format('select contract_add_signer(%L, ''Spouse'')', k), 'a scheduler can''t add a signer');
    perform t.as_user(u_b); perform t.refused(format('select contract_add_signer(%L, ''Spouse'')', k), 'nor another company');
    perform t.as_user(u_p); t2 := contract_add_signer(k, ' Spouse '); t3 := contract_add_signer(k, 'Lender');
    perform t.as_admin(); perform t.ok(t2 <> t1 and (select signer_label = 'Spouse' and snapshot = (select snapshot from sign_links where token = t1) from sign_links where token = t2), 'each signer gets their own link to the same frozen document');
    perform t.as_anon(); j := sign_get(t1); perform t.ok((j->>'waiting')::int = 2 and j->'cosigners' = '[]', 'a signer sees that two others still have to sign');
    perform sign_submit(t1, 'accepted', 'Bo Builder', 'President', sig, true);
    perform t.as_admin(); update sign_links set signed_at = signed_at - interval '1 minute' where token = t1;   -- real signers sign at different times; inside one test transaction they would tie
    perform t.ok((select status = 'sent' and signed_at is null from contracts where id = k) and exists (select 1 from activity where entity_id = job and action = 'contract_signed_part'), 'after the first signature the contract still waits');
    perform t.as_user(u_p); perform t.refused(format('select contract_remove_signer(%L)', t1), 'someone who signed can''t be taken off');
    perform t.ok((select count(*) = 3 from jsonb_array_elements(sign_tracking()->'rows') x where x->>'ref_id' = k::text) and (select bool_and(x->>'state' <> 'countersign') from jsonb_array_elements(sign_tracking()->'rows') x where x->>'ref_id' = k::text), 'the tracking page shows a row for each signer, none ready to countersign yet');
    perform contract_remove_signer(t3);
    perform t.as_admin(); perform t.ok((select status = 'sent' from contracts where id = k) and (select revoked_at is not null from sign_links where token = t3), 'a signer who hasn''t signed can be taken off');
    perform t.as_anon(); j := sign_get(t2);
    perform t.ok((j->>'waiting')::int = 0 and j->'cosigners'->0->>'name' = 'Bo Builder' and j->'cosigners'->0->>'signature' is null and j->>'label' = 'Spouse', 'the second signer sees who has signed, without their signature image');
    perform sign_submit(t2, 'accepted', 'Dana Builder', '', sig, true);
    perform t.as_admin(); perform t.ok((select status = 'signed' and signed_by_name = 'Bo Builder, Dana Builder' and signed_at is not null from contracts where id = k), 'the last signature signs the contract, in both names');
    perform t.as_anon(); j := sign_get(t1); perform t.ok(j->'cosigners'->0->>'name' = 'Dana Builder' and j->'cosigners'->0->>'signature' = sig, 'each signed copy carries the other signature');
    perform t.as_user(u_p); perform t.ok((select count(*) = 1 from jsonb_array_elements(sign_tracking()->'rows') x where x->>'ref_id' = k::text and x->>'state' = 'countersign'), 'and it waits once for the owner''s countersignature');
    perform t.refused(format('select contract_add_signer(%L, ''Late'')', k), 'no signers are added to a signed contract');

    -- one declines
    perform t.as_user(u_o); insert into contracts (job_id, title, body) values (job, 'Declined by one', 'The contractor will wire the garage at 7 Cosign Ct for the agreed price.') returning id into k;
    t1 := contract_send(k); t2 := contract_add_signer(k, 'Spouse');
    perform t.as_anon(); perform sign_submit(t1, 'accepted', 'Bo Builder', '', sig, true); perform sign_submit(t2, 'declined', 'Dana Builder', '', null, null);
    perform t.as_admin(); perform t.ok((select status = 'declined' and signed_by_name = 'Dana Builder' from contracts where id = k), 'if any signer declines, the contract is declined');

    -- dropping the last one who hasn't signed finishes it
    perform t.as_user(u_o); insert into contracts (job_id, title, body) values (job, 'Dropped signer', 'The contractor will wire the shop at 7 Cosign Ct for the agreed price.') returning id into k;
    t1 := contract_send(k); perform t.refused(format('select contract_remove_signer(%L)', t1), 'the only signer can''t be taken off'); t2 := contract_add_signer(k, 'Spouse');
    perform t.as_anon(); perform sign_submit(t1, 'accepted', 'Bo Builder', '', sig, true);
    perform t.as_user(u_o); perform contract_remove_signer(t2);
    perform t.as_admin(); perform t.ok((select status = 'signed' and signed_by_name = 'Bo Builder' from contracts where id = k), 'taking off the last unsigned signer signs the contract');
    raise exception 'undo';
  exception when others then if sqlerrm <> 'undo' then raise; end if; end;
  perform t.as_admin();
end $$;
