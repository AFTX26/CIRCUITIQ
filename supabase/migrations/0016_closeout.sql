-- Closing out a change order. Once the customer has approved it, whoever does the work takes a photo of each item
-- finished. With every item photographed the change order is marked complete, and a completion report shows each
-- item before and after. The report opens from a link, like a proposal, but there is nothing to sign on it.
-- An approved change order always has at least one item: one typed in the office gets a single item for the whole.

alter table public.change_order_lines
  add column done_path text,
  add column done_thumb text check (done_thumb is null or (done_thumb like 'data:image/%' and length(done_thumb) < 200000)),
  add column done_note text not null default '',
  add column done_at timestamptz, add column done_by uuid, add column done_name text;
alter table public.change_orders add column completed_at timestamptz, add column completed_by_name text;
alter table public.sign_links drop constraint sign_links_kind_check;
alter table public.sign_links add constraint sign_links_kind_check check (kind in ('proposal','change_order','co_report'));

insert into public.change_order_lines (company_id, change_order_id, position, description, note, qty, unit_price, amount)
select c.company_id, c.id, 1, c.title, c.description, 1, c.amount, c.amount from public.change_orders c
where c.status = 'approved' and not exists (select 1 from public.change_order_lines l where l.change_order_id = c.id);

-- Completion is set only by the functions below, never by editing the row.
create or replace function public._co_guard() returns trigger language plpgsql security definer set search_path = public as $$
begin
  if tg_op = 'INSERT' then
    new.number := coalesce((select max(number) from change_orders where job_id = new.job_id), 0) + 1;
    new.status := 'draft'; new.approved_at := null; new.approved_by_name := null; new.completed_at := null; new.completed_by_name := null;
    return new;
  end if;
  if coalesce(current_setting('app.co_decide', true), '') = '1' then return new; end if;
  if tg_op = 'UPDATE' and (new.completed_at is distinct from old.completed_at or new.completed_by_name is distinct from old.completed_by_name) then
    raise exception 'Use Mark complete to close out a change order.';
  end if;
  if old.status in ('approved','declined') and tg_op = 'UPDATE' and (new.status <> 'void' or new.amount <> old.amount) then
    raise exception 'This change order was %; it can only be voided.', old.status;
  end if;
  if tg_op = 'UPDATE' and new.status in ('approved','declined','sent') and new.status <> old.status then
    raise exception 'Use Send for signature or Approve to move a change order forward.';
  end if;
  if tg_op = 'DELETE' and old.status <> 'draft' then raise exception 'Only a draft change order can be deleted.'; end if;
  -- Voiding an approved change order takes its amount back out of the contract.
  if tg_op = 'UPDATE' and old.status = 'approved' and new.status = 'void' then
    update jobs set contract_amount = contract_amount - old.amount where id = old.job_id;
  end if;
  return coalesce(new, old);
end $$;

create or replace function public._co_decide(p_id uuid, p_decision text, p_name text) returns void language plpgsql security definer set search_path = public as $$
declare co change_orders;
begin
  perform set_config('app.co_decide', '1', true);
  update change_orders set status = case when p_decision = 'accepted' then 'approved' else 'declined' end,
    approved_at = case when p_decision = 'accepted' then now() end, approved_by_name = p_name
  where id = p_id and status in ('draft','sent') returning * into co;
  perform set_config('app.co_decide', '', true);
  if co.id is null then raise exception 'This change order can no longer be decided.'; end if;
  if p_decision = 'accepted' then
    update jobs set contract_amount = contract_amount + co.amount where id = co.job_id;
    insert into change_order_lines (company_id, change_order_id, position, description, note, qty, unit_price, amount)
    select co.company_id, co.id, 1, co.title, co.description, 1, co.amount, co.amount where not exists (select 1 from change_order_lines l where l.change_order_id = co.id);
  end if;
  insert into activity (company_id, entity, entity_id, action, detail, actor_id, actor_name)
  values (co.company_id, 'job', co.job_id, 'change_order_' || co.status, jsonb_build_object('number', co.number, 'amount', co.amount, 'by', p_name), auth.uid(), p_name);
end $$;

-- Save (or, with clear, take back) the finished photo of one item. Anyone working the job can do it: the office, an
-- employee in the field, or a crew lead with a work order there. Someone else's photo can be replaced only by the office.
create function public.co_line_done(p_line uuid, p jsonb) returns void language plpgsql security definer set search_path = public as $$
declare l change_order_lines; c change_orders; v_path text := nullif(p->>'photo_path', ''); v_thumb text := nullif(p->>'photo_thumb', '');
begin
  select * into l from change_order_lines where id = p_line and company_id = my_company();
  if found then select * into c from change_orders where id = l.change_order_id; end if;
  if c.id is null or _walk_access(c.job_id) is null then raise exception 'That change order item isn''t on a job you can open.' using errcode = '42501'; end if;
  if c.status <> 'approved' then raise exception 'This change order is %; only an approved one is closed out.', c.status; end if;
  if c.completed_at is not null then raise exception 'This change order is already closed out. The office can reopen it.'; end if;
  if l.done_at is not null and l.done_by is distinct from auth.uid() and not has_role('owner','estimator','pm','scheduler') then
    raise exception 'Only the office or the person who took this photo can replace it.';
  end if;
  if coalesce((p->>'clear')::boolean, false) then
    update change_order_lines set done_path = null, done_thumb = null, done_note = '', done_at = null, done_by = null, done_name = null where id = l.id;
    return;
  end if;
  if v_thumb is null or v_thumb not like 'data:image/%' then raise exception 'Take the photo of the finished work first.'; end if;
  if length(v_thumb) >= 200000 then raise exception 'That photo is too large to save.'; end if;
  if v_path is not null and v_path not like l.company_id::text || '/%' then raise exception 'That photo isn''t in this company''s files.'; end if;
  update change_order_lines set done_path = v_path, done_thumb = v_thumb, done_note = left(trim(coalesce(p->>'note', '')), 1000),
    done_at = now(), done_by = auth.uid(), done_name = my_name() where id = l.id;
end $$;

-- Mark the change order complete once every item has its finished photo. The office hears about it.
create function public.change_order_complete(p_id uuid) returns void language plpgsql security definer set search_path = public as $$
declare c change_orders; n int;
begin
  select * into c from change_orders where id = p_id and company_id = my_company();
  if not found or _walk_access(c.job_id) is null then raise exception 'Change order not found.' using errcode = '42501'; end if;
  if c.status <> 'approved' then raise exception 'This change order is %; only an approved one is closed out.', c.status; end if;
  if c.completed_at is not null then raise exception 'This change order is already closed out.'; end if;
  if not exists (select 1 from change_order_lines where change_order_id = c.id) then raise exception 'This change order has no items to close out.'; end if;
  select count(*) into n from change_order_lines where change_order_id = c.id and done_at is null;
  if n > 0 then raise exception 'Every item needs its finished photo first (% to go).', n; end if;
  perform set_config('app.co_decide', '1', true);
  update change_orders set completed_at = now(), completed_by_name = my_name() where id = c.id;
  perform set_config('app.co_decide', '', true);
  perform _log(c.company_id, 'job', c.job_id, 'change_order_completed', jsonb_build_object('number', c.number, 'title', c.title));
  perform _notify_roles(c.company_id, '{owner,pm}', 'Change order ' || c.number || ' complete', my_name() || ' closed out "' || c.title || '" with a finished photo of every item.', '/jobs/' || c.job_id || '?tab=changes');
end $$;

create function public.change_order_reopen(p_id uuid) returns void language plpgsql security definer set search_path = public as $$
declare c change_orders;
begin
  perform _need('owner','pm');
  select * into c from change_orders where id = p_id and company_id = my_company();
  if not found then raise exception 'Change order not found.'; end if;
  if c.completed_at is null then raise exception 'This change order isn''t closed out.'; end if;
  perform set_config('app.co_decide', '1', true);
  update change_orders set completed_at = null, completed_by_name = null where id = c.id;
  perform set_config('app.co_decide', '', true);
  update sign_links set revoked_at = now() where kind = 'co_report' and ref_id = c.id and revoked_at is null;
  perform _log(c.company_id, 'job', c.job_id, 'change_order_reopened', jsonb_build_object('number', c.number, 'title', c.title));
end $$;

-- A link to the completion report: every item with its before and after photo, as it stood when the link was made.
create function public.change_order_report(p_id uuid) returns text language plpgsql security definer set search_path = public as $$
declare c change_orders; j jobs; co companies; v_token text;
begin
  perform _need('owner','pm','estimator','accounting');
  select * into c from change_orders where id = p_id and company_id = my_company();
  if not found then raise exception 'Change order not found.'; end if;
  if c.completed_at is null then raise exception 'Close out the change order first.'; end if;
  select * into j from jobs where id = c.job_id; select * into co from companies where id = c.company_id;
  update sign_links set revoked_at = now() where kind = 'co_report' and ref_id = c.id and revoked_at is null;
  insert into sign_links (company_id, kind, ref_id, expires_at, snapshot) values (c.company_id, 'co_report', c.id, now() + interval '1 year', jsonb_build_object(
    'title', 'Change order ' || c.number || ': ' || c.title, 'description', c.description, 'amount', c.amount, 'job', j.name, 'address', j.address,
    'approved_at', c.approved_at, 'approved_by', c.approved_by_name, 'completed_at', c.completed_at, 'completed_by', c.completed_by_name,
    'lines', (select coalesce(jsonb_agg(jsonb_build_object('description', l.description, 'location', l.location, 'note', l.note, 'qty', l.qty, 'amount', l.amount,
                'before', l.photo_thumb, 'after', l.done_thumb, 'done_at', l.done_at, 'done_by', l.done_name, 'done_note', l.done_note) order by l.position), '[]')
              from change_order_lines l where l.change_order_id = c.id),
    'company', jsonb_build_object('name', co.name, 'phone', co.phone, 'email', co.email, 'address', co.address, 'license_no', co.license_no)))
  returning token into v_token;
  return v_token;
end $$;

-- A report link is for viewing only.
create or replace function public.sign_submit(p_token text, p_decision text, p_name text, p_title text, p_signature text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare s sign_links; v_ip text;
begin
  select * into s from sign_links where token = p_token for update;
  if not found then raise exception 'This link isn''t valid.'; end if;
  if s.kind not in ('proposal','change_order') then raise exception 'This link is for viewing only.'; end if;
  if s.signed_at is not null then raise exception 'This was already %.', s.decision; end if;
  if s.revoked_at is not null or s.expires_at < now() then raise exception 'This link is no longer open. Ask for a new one.'; end if;
  if p_decision not in ('accepted','declined') then raise exception 'Choose accept or decline.'; end if;
  if length(trim(coalesce(p_name, ''))) < 2 then raise exception 'Type your full name.'; end if;
  if p_decision = 'accepted' and (p_signature is null or p_signature not like 'data:image/png;base64,%' or length(p_signature) > 400000) then
    raise exception 'Draw your signature to accept.';
  end if;
  begin v_ip := split_part(current_setting('request.headers', true)::json->>'x-forwarded-for', ',', 1); exception when others then v_ip := null; end;
  update sign_links set signed_at = now(), decision = p_decision, signer_name = left(trim(p_name), 120), signer_title = left(trim(coalesce(p_title, '')), 120),
    signature = case when p_decision = 'accepted' then p_signature end, signer_ip = v_ip where token = p_token;
  perform _sign_effect(s.kind, s.ref_id, s.company_id, p_decision, left(trim(p_name), 120));
  return jsonb_build_object('state', p_decision);
end $$;

-- The walkthrough screen also gets the job's approved change orders, item by item, to close out. No prices for crews.
create or replace function public.walk_get(p_job uuid) returns jsonb language plpgsql stable security definer set search_path = public as $$
declare v_access text := _walk_access(p_job); v_prices boolean := has_role('owner','estimator','pm','accounting');
begin
  if v_access is null then raise exception 'Job not found.' using errcode = '42501'; end if;
  return jsonb_build_object('access', v_access, 'prices', v_prices, 'can_write', has_role('owner','estimator','pm','scheduler') , 'me', auth.uid(),
    'job', (select jsonb_build_object('id', j.id, 'number', j.number, 'name', j.name, 'address', j.address, 'city', j.city, 'customer', (select name from customers c where c.id = j.customer_id)) from jobs j where j.id = p_job),
    'plans', (select coalesce(jsonb_agg(jsonb_build_object('id', f.id, 'name', f.name, 'path', f.path) order by f.created_at), '[]') from job_files f where f.job_id = p_job and f.kind = 'plan'),
    'work_orders', (select coalesce(jsonb_agg(jsonb_build_object('id', w.id, 'number', w.number, 'phase', w.phase, 'status', w.status)), '[]') from work_orders w
                    where w.job_id = p_job and w.status not in ('draft','void') and (v_access <> 'crew' or w.crew_id = my_crew()) and v_access <> 'field'),
    'marks', (select coalesce(jsonb_agg(jsonb_build_object('id', m.id, 'file_id', m.file_id, 'page', m.page, 'x', m.x, 'y', m.y, 'kind', m.kind, 'tag', m.tag, 'item_id', m.item_id, 'symbol', m.symbol,
        'label', m.label, 'qty', m.qty, 'unit_price', case when v_prices then m.unit_price end, 'location', m.location, 'note', m.note, 'photo_path', m.photo_path, 'photo_thumb', m.photo_thumb,
        'status', m.status, 'work_order_id', m.work_order_id, 'change_order_id', m.change_order_id,
        'change_order', (select jsonb_build_object('number', c.number, 'status', c.status) from change_orders c where c.id = m.change_order_id),
        'by', m.created_name, 'mine', m.created_by = auth.uid(), 'at', m.created_at) order by m.created_at), '[]')
      from walk_marks m where m.job_id = p_job),
    'closeout', (select coalesce(jsonb_agg(jsonb_build_object('id', c.id, 'number', c.number, 'title', c.title, 'completed_at', c.completed_at, 'completed_by', c.completed_by_name,
        'lines', (select coalesce(jsonb_agg(jsonb_build_object('id', l.id, 'position', l.position, 'description', l.description, 'location', l.location, 'note', l.note, 'qty', l.qty,
            'amount', case when v_prices then l.amount end, 'mark_id', l.mark_id, 'before', l.photo_thumb, 'after', l.done_thumb, 'after_path', l.done_path, 'done_note', l.done_note,
            'done_at', l.done_at, 'done_by', l.done_name, 'mine', l.done_by = auth.uid()) order by l.position), '[]')
          from change_order_lines l where l.change_order_id = c.id)) order by c.number), '[]')
      from change_orders c where c.job_id = p_job and c.status = 'approved'));
end $$;

revoke execute on function public.co_line_done(uuid, jsonb), public.change_order_complete(uuid), public.change_order_reopen(uuid), public.change_order_report(uuid) from public, anon;
grant execute on function public.co_line_done(uuid, jsonb), public.change_order_complete(uuid), public.change_order_reopen(uuid), public.change_order_report(uuid) to authenticated, service_role;
