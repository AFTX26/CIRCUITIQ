-- Work that follows other work. A link says one work order comes after another (with a gap in days if wanted), for
-- any two work orders in the company: trim after rough-in, a service call after a panel change, house B after house A
-- for the same crew. Nothing is blocked by a link. The schedule warns when the later one starts too early, and when
-- the earlier one moves it offers to move what follows, keeping each one's length.
create table public.wo_links (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies(id) on delete cascade,
  before_id uuid not null references public.work_orders(id) on delete cascade,
  after_id uuid not null references public.work_orders(id) on delete cascade,
  lag_days int not null default 0 check (lag_days between 0 and 365),
  created_name text not null default '', created_at timestamptz not null default now(),
  unique (before_id, after_id), check (before_id <> after_id)
);
create index wo_links_after on public.wo_links (after_id);
create index wo_links_company on public.wo_links (company_id);
alter table public.wo_links enable row level security;
create policy read on public.wo_links for select to authenticated using (company_id = (select my_company()) and (select my_role()) in ('owner','pm','scheduler','accounting'));

-- The days a work order is on the calendar: its confirmed dates, or the date the crew offered, or the target dates.
create function public._wo_span(w public.work_orders, out d1 date, out d2 date) language sql immutable as $$
  select coalesce(w.scheduled_start, w.proposed_start, w.target_start),
    case when w.scheduled_start is not null then coalesce(w.scheduled_end, w.scheduled_start) when w.proposed_start is not null then w.proposed_start else greatest(coalesce(w.target_end, w.target_start), w.target_start) end
$$;

create function public.wo_link_set(p_after uuid, p_before uuid, p_lag int default 0) returns void language plpgsql security definer set search_path = public as $$
declare a work_orders := _wo_office(p_after, 'owner','pm','scheduler'); b work_orders;
begin
  select * into b from work_orders where id = p_before and company_id = a.company_id;
  if not found then raise exception 'Work order not found.'; end if;
  if p_before = p_after then raise exception 'A work order can''t follow itself.'; end if;
  if coalesce(p_lag, 0) not between 0 and 365 then raise exception 'The gap should be between 0 and 365 days.'; end if;
  if exists (with recursive f as (select after_id from wo_links where before_id = p_after union select l.after_id from wo_links l join f on l.before_id = f.after_id) select 1 from f where after_id = p_before)
    then raise exception 'WO-% already comes after WO-%, so it can''t also come before it.', b.number, a.number; end if;
  insert into wo_links (company_id, before_id, after_id, lag_days, created_name) values (a.company_id, p_before, p_after, coalesce(p_lag, 0), my_name())
  on conflict (before_id, after_id) do update set lag_days = excluded.lag_days;
  perform _log(a.company_id, 'work_order', p_after, 'follows', jsonb_build_object('after', b.number, 'gap_days', coalesce(p_lag, 0)));
end $$;

create function public.wo_link_remove(p_after uuid, p_before uuid) returns void language plpgsql security definer set search_path = public as $$
declare a work_orders := _wo_office(p_after, 'owner','pm','scheduler');
begin
  delete from wo_links where after_id = p_after and before_id = p_before and company_id = a.company_id;
  if not found then raise exception 'Those two aren''t linked.'; end if;
end $$;

-- Walk what follows a work order that now ends on p_end, collecting the ones that start too early and where each
-- would have to go. acc: {moves: {id: {...}}, stuck: [...]}.
create function public._wo_follow(p_before uuid, p_end date, p_depth int, acc jsonb) returns jsonb language plpgsql stable security definer set search_path = public as $$
declare f record; v_start date; v_end date; v_need date; v_new_end date;
begin
  if p_depth > 25 or p_end is null then return acc; end if;
  for f in select w, l.lag_days from wo_links l join work_orders w on w.id = l.after_id where l.before_id = p_before and w.status not in ('void','declined','expired','invoiced','paid') order by w.number loop
    select coalesce((acc->'moves'->(f.w).id::text->>'to')::date, s.d1), coalesce((acc->'moves'->(f.w).id::text->>'to_end')::date, s.d2) into v_start, v_end from _wo_span(f.w) s;
    v_need := p_end + 1 + f.lag_days;
    if v_start is null or v_start >= v_need then continue; end if;
    if (f.w).status not in ('accepted','scheduled') then
      if not exists (select 1 from jsonb_array_elements(acc->'stuck') x where x->>'id' = (f.w).id::text) then
        acc := jsonb_set(acc, '{stuck}', acc->'stuck' || jsonb_build_object('id', (f.w).id, 'number', (f.w).number, 'title', _wo_label(f.w), 'starts', v_start, 'needs', v_need, 'status', (f.w).status));
      end if;
      continue;
    end if;
    v_new_end := v_need + (v_end - v_start);
    acc := jsonb_set(acc, array['moves', (f.w).id::text], jsonb_build_object('id', (f.w).id, 'number', (f.w).number, 'title', _wo_label(f.w), 'crew', (select name from crews where id = (f.w).crew_id),
      'from', coalesce(acc->'moves'->(f.w).id::text->>'from', (select d1::text from _wo_span(f.w))), 'to', v_need, 'to_end', v_new_end));
    acc := _wo_follow((f.w).id, v_new_end, p_depth + 1, acc);
  end loop;
  return acc;
end $$;

-- After a work order moves: what follows it and now starts too early. With p_apply, those are moved (each crew is
-- told); without, it only says what would move. Work a crew hasn't accepted yet can't be moved and is listed as stuck.
create function public.wo_followers_shift(p_id uuid, p_apply boolean default false) returns jsonb language plpgsql security definer set search_path = public as $$
declare w work_orders := _wo_office(p_id, 'owner','pm','scheduler'); acc jsonb; m jsonb; x work_orders;
begin
  acc := _wo_follow(w.id, (select d2 from _wo_span(w)), 0, jsonb_build_object('moves', '{}'::jsonb, 'stuck', '[]'::jsonb));
  if coalesce(p_apply, false) then
    for m in select value from jsonb_each(acc->'moves') loop
      update work_orders set status = 'scheduled', scheduled_start = (m->>'to')::date, scheduled_end = (m->>'to_end')::date where id = (m->>'id')::uuid and company_id = w.company_id returning * into x;
      perform _log(x.company_id, 'work_order', x.id, 'scheduled', jsonb_build_object('start', m->>'to', 'end', m->>'to_end', 'because', 'WO-' || w.number || ' moved'));
      perform _wo_tell_crew(x, 'Rescheduled: ' || _wo_label(x), 'Now starts ' || to_char((m->>'to')::date, 'Mon FMDD') || ', because the work before it moved.');
    end loop;
  end if;
  return jsonb_build_object('applied', coalesce(p_apply, false), 'stuck', acc->'stuck',
    'moves', (select coalesce(jsonb_agg(value order by (value->>'to')::date, (value->>'number')::int), '[]') from jsonb_each(acc->'moves')));
end $$;

revoke execute on function public._wo_span(public.work_orders), public._wo_follow(uuid, date, int, jsonb) from public, anon, authenticated;
revoke execute on function public.wo_link_set(uuid, uuid, int), public.wo_link_remove(uuid, uuid), public.wo_followers_shift(uuid, boolean) from public, anon;
grant execute on function public.wo_link_set(uuid, uuid, int), public.wo_link_remove(uuid, uuid), public.wo_followers_shift(uuid, boolean) to authenticated, service_role;
revoke all on public.wo_links from anon; revoke insert, update, delete on public.wo_links from authenticated;
