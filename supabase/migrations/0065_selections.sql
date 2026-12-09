-- 0065: the selection studio. The office offers a customer a list of options and upgrades from the price book for
-- one job; the customer opens a private link, picks quantities, sees the total and submits. The picks become a
-- change order, sent for signature on the spot, so nothing is added to the contract until the customer signs it.

alter table public.price_items add column selectable boolean not null default false, add column blurb text not null default '';

create table public.selections (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies(id) on delete cascade,
  job_id uuid not null references public.jobs(id) on delete cascade,
  token text not null unique default encode(gen_random_bytes(24), 'hex'),
  title text not null default 'Options and upgrades', intro text not null default '',
  status text not null default 'open' check (status in ('open','converted','closed')),
  submitted_at timestamptz, submitted_name text, change_order_id uuid references public.change_orders(id) on delete set null,
  viewed_at timestamptz, created_name text not null default '', created_at timestamptz not null default now()
);
create table public.selection_options (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies(id) on delete cascade,
  selection_id uuid not null references public.selections(id) on delete cascade,
  position int not null default 0, price_item_id uuid references public.price_items(id) on delete set null,
  name text not null, category text not null default '', blurb text not null default '', unit text not null default 'ea', price numeric(12,2) not null default 0,
  qty numeric(8,2) not null default 0 check (qty >= 0 and qty <= 500), room text not null default ''
);
create index selections_job on public.selections (job_id); create index selection_options_sel on public.selection_options (selection_id, position);
alter table public.selections enable row level security; alter table public.selection_options enable row level security;   -- reached only through the functions below
revoke all on public.selections, public.selection_options from anon, authenticated;

-- The part of sending a change order that makes the frozen copy and its signing link. Callers check who is asking.
create function public._change_order_link(p_id uuid) returns text language plpgsql security definer set search_path = public as $$
declare co change_orders; j jobs; c companies; v_token text;
begin
  select * into co from change_orders where id = p_id;
  select * into j from jobs where id = co.job_id; select * into c from companies where id = co.company_id;
  update sign_links set revoked_at = now() where kind = 'change_order' and ref_id = co.id and signed_at is null and revoked_at is null;
  insert into sign_links (company_id, kind, ref_id, snapshot) values (co.company_id, 'change_order', co.id, jsonb_build_object(
    'title', 'Change order ' || co.number || ': ' || co.title, 'description', co.description, 'amount', co.amount,
    'job', j.name, 'address', j.address, 'contract_amount', j.contract_amount,
    'lines', (select coalesce(jsonb_agg(jsonb_build_object('description', l.description, 'location', l.location, 'note', l.note, 'qty', l.qty, 'unit_price', l.unit_price, 'amount', l.amount, 'photo', l.photo_thumb) order by l.position), '[]')
              from change_order_lines l where l.change_order_id = co.id),
    'company', jsonb_build_object('name', c.name, 'phone', c.phone, 'email', c.email, 'address', c.address, 'license_no', c.license_no)))
  returning token into v_token;
  perform set_config('app.co_decide', '1', true);
  update change_orders set status = 'sent' where id = co.id;
  perform set_config('app.co_decide', '', true);
  return v_token;
end $$;
create or replace function public.change_order_send(p_id uuid) returns text language plpgsql security definer set search_path = public as $$
declare co change_orders;
begin
  perform _need('owner','pm','estimator');
  select * into co from change_orders where id = p_id and company_id = my_company();
  if not found then raise exception 'Change order not found.'; end if;
  if co.status not in ('draft','sent') then raise exception 'This change order is %.', co.status; end if;
  return _change_order_link(p_id);
end $$;

create function public._selection_json(s public.selections) returns jsonb language sql stable security definer set search_path = public as $$
  select jsonb_build_object('id', s.id, 'token', s.token, 'job_id', s.job_id, 'title', s.title, 'intro', s.intro, 'status', s.status, 'created_at', s.created_at, 'created_name', s.created_name, 'viewed_at', s.viewed_at,
    'submitted_at', s.submitted_at, 'submitted_name', s.submitted_name, 'change_order_id', s.change_order_id,
    'change_order', (select jsonb_build_object('number', o.number, 'status', o.status, 'amount', o.amount) from change_orders o where o.id = s.change_order_id),
    'total', (select coalesce(sum(round(o.qty * o.price, 2)), 0) from selection_options o where o.selection_id = s.id),
    'options', (select coalesce(jsonb_agg(jsonb_build_object('id', o.id, 'name', o.name, 'category', o.category, 'blurb', o.blurb, 'unit', o.unit, 'price', o.price, 'qty', o.qty, 'room', o.room) order by o.position), '[]') from selection_options o where o.selection_id = s.id))
$$;

-- The office: offer options on a job (the price book items given, or every item marked for the studio).
create function public.selection_start(p_job uuid, p_title text default '', p_intro text default '', p_items uuid[] default null) returns jsonb language plpgsql security definer set search_path = public as $$
declare co uuid := my_company(); s selections; n int;
begin
  perform _need('owner','pm','estimator');
  if not exists (select 1 from jobs where id = p_job and company_id = co and status not in ('closed','canceled') and not is_service) then raise exception 'Pick an open job.'; end if;
  if (select count(*) from selections where job_id = p_job and status = 'open') >= 3 then raise exception 'This job already has selections waiting on the customer. Close one first.'; end if;
  insert into selections (company_id, job_id, title, intro, created_name) values (co, p_job, coalesce(nullif(left(trim(p_title), 120), ''), 'Options and upgrades'), left(trim(coalesce(p_intro, '')), 1000), my_name()) returning * into s;
  insert into selection_options (company_id, selection_id, position, price_item_id, name, category, blurb, unit, price)
  select co, s.id, row_number() over (order by i.category, i.name), i.id, i.name, i.category, i.blurb, i.unit, i.price from price_items i
  where i.company_id = co and i.active and case when p_items is null then i.selectable else i.id = any(p_items) end;
  get diagnostics n = row_count;
  if n = 0 then raise exception 'Choose at least one price book item to offer.'; end if;
  if n > 80 then raise exception 'That is too many to offer at once. Keep it to 80.'; end if;
  return _selection_json(s);
end $$;
create function public.selection_list(p_job uuid) returns jsonb language plpgsql stable security definer set search_path = public as $$
begin
  perform _need('owner','pm','estimator','scheduler','accounting');
  return (select coalesce(jsonb_agg(_selection_json(s) order by s.created_at desc), '[]') from selections s where s.job_id = p_job and s.company_id = my_company());
end $$;
create function public.selection_close(p_id uuid) returns void language plpgsql security definer set search_path = public as $$
begin
  perform _need('owner','pm','estimator');
  update selections set status = 'closed' where id = p_id and company_id = my_company() and status = 'open';
  if not found then raise exception 'Only a selection still waiting on the customer can be closed.'; end if;
end $$;

-- The customer's page.
create function public.selection_get(p_token text) returns jsonb language plpgsql security definer set search_path = public as $$
declare s selections; j jobs; c companies;
begin
  select * into s from selections where token = p_token;
  if not found then return jsonb_build_object('state', 'missing'); end if;
  if s.viewed_at is null then update selections set viewed_at = now() where id = s.id returning * into s; end if;
  select * into j from jobs where id = s.job_id; select * into c from companies where id = s.company_id;
  return _selection_json(s) - 'id' - 'job_id' - 'created_name' - 'change_order_id' || jsonb_build_object('state', s.status,
    'company', jsonb_build_object('name', c.name, 'phone', c.phone, 'email', c.email), 'job', j.name, 'address', concat_ws(', ', nullif(j.address, ''), nullif(j.city, '')),
    'customer', (select name from customers where id = j.customer_id),
    'sign', (select l.token from sign_links l where l.kind = 'change_order' and l.ref_id = s.change_order_id and l.signed_at is null and l.revoked_at is null and l.expires_at > now() order by l.created_at desc limit 1));
end $$;
-- p_picks: [{id, qty, room}]. Makes the change order and its signing link, and says where to sign.
create function public.selection_submit(p_token text, p_picks jsonb, p_name text) returns jsonb language plpgsql security definer set search_path = public as $$
declare s selections; j jobs; v_name text := left(trim(coalesce(p_name, '')), 120); v_co uuid; v_total numeric; v_n int; v_token text;
begin
  select * into s from selections where token = p_token for update;
  if not found then raise exception 'This link isn''t valid.'; end if;
  if s.status <> 'open' then raise exception 'These selections were already sent in.'; end if;
  if length(v_name) < 2 then raise exception 'Type your full name.'; end if;
  if jsonb_typeof(p_picks) is distinct from 'array' then raise exception 'Nothing was chosen.'; end if;
  select * into j from jobs where id = s.job_id;
  if j.status in ('closed','canceled') then raise exception 'This job is closed. Call the office.'; end if;
  update selection_options o set qty = least(greatest(round(coalesce(nullif(x->>'qty', '')::numeric, 0), 2), 0), 500), room = left(trim(coalesce(x->>'room', '')), 120)
  from jsonb_array_elements(p_picks) x where o.selection_id = s.id and o.id = nullif(x->>'id', '')::uuid;
  select count(*), coalesce(sum(round(qty * price, 2)), 0) into v_n, v_total from selection_options where selection_id = s.id and qty > 0;
  if v_n = 0 then raise exception 'Choose at least one option.'; end if;
  insert into change_orders (company_id, job_id, title, description, created_by) values (s.company_id, s.job_id, s.title, 'Chosen by ' || v_name || ' in the selection studio.', null) returning id into v_co;
  insert into change_order_lines (company_id, change_order_id, position, description, location, qty, unit_price, amount)
  select s.company_id, v_co, row_number() over (order by position), name, room, qty, price, round(qty * price, 2) from selection_options where selection_id = s.id and qty > 0;
  update change_orders set amount = v_total where id = v_co;
  v_token := _change_order_link(v_co);
  update selections set status = 'converted', submitted_at = now(), submitted_name = v_name, change_order_id = v_co where id = s.id;
  perform _notify_roles(s.company_id, '{owner,pm,estimator}', v_name || ' chose ' || v_n || ' option' || case when v_n = 1 then '' else 's' end || ' for J-' || j.number || ' ' || j.name,
    to_char(v_total, 'FM$999,999,990.00') || '. A change order was made and is waiting for their signature.', '/jobs/' || j.id || '?tab=changes');
  return jsonb_build_object('sign', v_token, 'total', v_total);
end $$;

revoke execute on function public._change_order_link(uuid), public._selection_json(public.selections), public.selection_start(uuid, text, text, uuid[]), public.selection_list(uuid), public.selection_close(uuid), public.selection_get(text), public.selection_submit(text, jsonb, text) from public, anon, authenticated;
grant execute on function public.selection_start(uuid, text, text, uuid[]), public.selection_list(uuid), public.selection_close(uuid) to authenticated, service_role;
grant execute on function public.selection_get(text), public.selection_submit(text, jsonb, text) to anon, authenticated, service_role;
