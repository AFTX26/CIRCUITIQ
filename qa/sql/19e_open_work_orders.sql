-- Open work orders: offered to several, each accepts or declines, the admin awards one; flat-amount and rate-table work.
do $$
declare u_o uuid; u_p uuid; u_l uuid; u_l2 uuid; u_e uuid; u_b uuid; co uuid; c1 uuid; c2 uuid; job uuid; f uuid; r uuid; w uuid; j jsonb; n int;
begin
  perform t.as_admin();
  select id into u_o from auth.users where email = 'owner@a.test'; select id into u_p from auth.users where email = 'pm@a.test'; select id into u_l from auth.users where email = 'lead1@crew.test';
  select id into u_l2 from auth.users where email = 'lead2@crew.test'; select id into u_e from auth.users where email = 'est@a.test'; select id into u_b from auth.users where email = 'owner@b.test';
  select company_id into co from profiles where id = u_o; select crew_id into c1 from profiles where id = u_l; select crew_id into c2 from profiles where id = u_l2;
  begin
    perform t.as_user(u_o);
    insert into jobs (name, address, sqft_living) values ('Offer house', '5 Dove St', 3000) returning id into job;
    perform t.as_user(u_e); perform t.refused(format($q$select wo_offer_create(%L, '{"phase":"other","title":"x","amount":100}')$q$, job), 'an estimator can''t offer work');
    perform t.as_user(u_p);
    perform t.refused(format($q$select wo_offer_create(%L, '{"phase":"other","title":"Hang fans"}')$q$, job), 'other work needs a flat amount');
    f := wo_offer_create(job, jsonb_build_object('phase', 'other', 'title', 'Hang 6 ceiling fans', 'scope', 'Fans are on site.', 'amount', 450, 'deadline', now() - interval '1 hour'));
    r := wo_offer_create(job, jsonb_build_object('phase', 'rough', 'crews', jsonb_build_array(c1, c2)));
    perform t.as_admin();
    perform t.ok((select count(*) >= 2 from wo_offer_crews where offer_id = f) and (select count(*) = 2 from wo_offer_crews where offer_id = r)
      and (select count(*) >= 2 from notifications where title = 'Work offered: Hang 6 ceiling fans'), 'an offer goes to everyone who does that work, or to the ones chosen, and each is told');
    delete from crew_rates where crew_id = c2 and phase = 'rough';
    perform t.as_user(u_l);
    j := wo_offer_list();
    perform t.ok(jsonb_array_length(j) = 2 and (select (x->>'pay')::numeric = 450 and x->>'address' = '5 Dove St' and x->>'response' is null from jsonb_array_elements(j) x where x->>'id' = f::text)
      and (select (x->>'pay')::numeric > 0 and (x->>'sqft')::numeric = 3000 from jsonb_array_elements(j) x where x->>'id' = r::text), 'a crew sees the work offered to it, where it is and what it pays');
    perform t.refused(format($q$select wo_offer_respond(%L, true)$q$, f), 'accepting takes a start date and time');
    perform wo_offer_respond(f, true, now() + interval '3 days', 'Can do Thursday.'); perform wo_offer_respond(r, false);
    perform t.refused(format($q$select wo_offer_award(%L, %L)$q$, f, c1), 'a crew can''t award itself the work');
    perform t.as_user(u_l2);
    perform t.ok((select (x->>'pay')::numeric = 2850 from jsonb_array_elements(wo_offer_list()) x where x->>'id' = r::text), 'a crew with no rate of its own sees the bracket pay: 3,000 sq ft at 0.95');
    perform wo_offer_respond(f, true, now() + interval '2 days'); perform wo_offer_respond(r, true, now() + interval '5 days');
    perform t.as_user(u_p);
    j := wo_offer_list(job);
    perform t.ok(jsonb_array_length(j) = 2 and (select x->>'status' = 'open' and (select count(*) = 2 from jsonb_array_elements(x->'crews') k where k->>'response' = 'accepted') from jsonb_array_elements(j) x where x->>'id' = f::text)
      and (select count(*) = 1 from notifications where user_id = u_p and title like 'No one awarded yet: Hang 6%')
      and (select count(*) = 2 from notifications where user_id = u_p and title like '% accepted: Hang 6 ceiling fans'), 'two accepted and it is still open; past the deadline the admin who made it is alerted once, and told of each answer');
    perform wo_offer_list(job);
    perform t.ok((select count(*) = 1 from notifications where user_id = u_p and title like 'No one awarded yet: Hang 6%'), 'the deadline alert is sent once');
    perform t.refused(format($q$select wo_offer_award(%L, %L)$q$, r, c1), 'it can''t be awarded to someone who declined');
    w := wo_offer_award(f, c2);
    perform t.refused(format($q$select wo_offer_award(%L, %L)$q$, f, c1), 'an offer is awarded once');
    perform t.as_admin();
    perform t.ok((select phase = 'other' and status = 'scheduled' and crew_id = c2 and total_amount = 450 and scheduled_start is not null and accepted_name = 'Lee Lead' and scope like 'Hang 6 ceiling fans%' and address = '5 Dove St' from work_orders where id = w)
      and (select status = 'awarded' and work_order_id = w from wo_offers where id = f)
      and exists (select 1 from notifications where user_id = u_l2 and title = 'You got it: Hang 6 ceiling fans') and exists (select 1 from notifications where user_id = u_l and title = 'Went to someone else: Hang 6 ceiling fans'),
      'awarding creates the work order, scheduled with the winner at the flat amount with the job''s address; the winner and the others are told');
    perform t.as_user(u_l); perform t.ok(jsonb_array_length(wo_offer_list()) = 1, 'an awarded offer leaves the other crew''s list');
    perform t.refused(format($q$select wo_offer_respond(%L, true, now())$q$, f), 'and can no longer be answered');
    perform t.as_user(u_p);
    w := wo_offer_award(r, c2);
    perform t.as_admin();
    perform t.ok((select phase = 'rough' and status = 'scheduled' and rate = 0.95 and total_amount = 2850 and sqft = 3000 from work_orders where id = w), 'a rough-in awarded from an offer is priced from the rate table');
    perform t.as_user(u_p);
    f := wo_offer_create(job, jsonb_build_object('phase', 'other', 'title', 'Second', 'amount', 100)); perform wo_offer_withdraw(f);
    perform t.refused(format($q$select wo_offer_withdraw(%L)$q$, f), 'an offer is withdrawn once');
    perform t.as_user(u_b); perform t.ok(jsonb_array_length(wo_offer_list(job)) = 0, 'another company sees none of it');
    perform t.as_admin();
    raise exception 'undo';
  exception when others then if sqlerrm <> 'undo' then raise; end if; end;
  raise notice 'ALL CHECKS PASSED';
end $$;
