-- Crew documents (0069): the scheduler sees which documents are on file but can't open the files; the roles that manage crews, and the crew's own lead, can.
do $$
declare u_o uuid; u_p uuid; u_a uuid; u_s uuid; u_e uuid; u_l1 uuid; u_l2 uuid; u_b uuid; co uuid; crew1 uuid; w9 text;
begin
  perform t.as_admin();
  select id into u_o from auth.users where email = 'owner@a.test'; select id into u_p from auth.users where email = 'pm@a.test'; select id into u_a from auth.users where email = 'acct@a.test';
  select id into u_s from auth.users where email = 'sched@a.test'; select id into u_e from auth.users where email = 'est@a.test'; select id into u_b from auth.users where email = 'owner@b.test';
  select id into u_l1 from auth.users where email = 'lead1@crew.test'; select id into u_l2 from auth.users where email = 'lead2@crew.test';
  select company_id into co from profiles where id = u_o; select crew_id into crew1 from profiles where id = u_l1;
  w9 := co || '/crews/' || crew1 || '/w9.pdf';
  begin
    insert into crew_documents (company_id, crew_id, kind, name, path, status) values (co, crew1, 'w9', 'w9.pdf', w9, 'approved');
    perform t.as_user(u_o); perform t.ok(_file_ok(w9, false) and _file_ok(w9, true), 'the owner can open and add a crew''s documents');
    perform t.as_user(u_p); perform t.ok(_file_ok(w9, false) and _file_ok(w9, true), 'so can the project manager');
    perform t.as_user(u_a); perform t.ok(_file_ok(w9, false) and _file_ok(w9, true), 'and accounting');
    perform t.as_user(u_s); perform t.ok(not _file_ok(w9, false) and not _file_ok(w9, true), 'the scheduler can''t open a crew''s W-9 or other files');
    perform t.ok((select count(*) >= 1 from crew_documents where crew_id = crew1 and kind = 'w9'), 'but still sees that the document is on file');
    perform t.ok(crew_compliance(crew1) is not null, 'and still sees what a crew is missing');
    perform t.as_user(u_e); perform t.ok(not _file_ok(w9, false), 'an estimator can''t open them either');
    perform t.as_user(u_l1); perform t.ok(_file_ok(w9, false) and _file_ok(w9, true), 'the crew''s own lead can');
    perform t.as_user(u_l2); perform t.ok(not _file_ok(w9, false), 'another crew''s lead can''t');
    perform t.as_user(u_b); perform t.ok(not _file_ok(w9, false), 'and neither can another company');
    raise exception 'undo';
  exception when others then if sqlerrm <> 'undo' then raise; end if; end;
  raise notice 'ALL CHECKS PASSED';
end $$;
