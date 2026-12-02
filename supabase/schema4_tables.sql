-- Smart Table Monitoring: live state per table + history of changes (state, seats, meals).
create table if not exists live_tables (
  device_id   text not null references devices(id) on delete cascade,
  table_id    text not null,
  data        jsonb not null,                       -- table_monitor output (state, food, seated, meals...)
  updated_at  timestamptz not null default now(),
  primary key (device_id, table_id)
);

create table if not exists table_events (
  id              bigint generated always as identity primary key,
  device_id       text not null references devices(id) on delete cascade,
  table_id        text not null,
  ts              timestamptz not null,
  from_state      text,
  to_state        text,
  prev_duration_s int,
  kind            text,                             -- state | seat | meal
  notes           jsonb not null default '[]',
  food_items      jsonb not null default '[]',
  objects         jsonb not null default '[]',
  person_count    int
);
create index if not exists table_events_dev_ts on table_events (device_id, ts desc);
create unique index if not exists table_events_dedupe on table_events (device_id, table_id, ts, md5(notes::text), coalesce(to_state, ''));

alter table live_tables  enable row level security;
alter table table_events enable row level security;
drop policy if exists read_live_tables on live_tables;
create policy read_live_tables on live_tables for select using (true);
drop policy if exists read_table_events on table_events;
create policy read_table_events on table_events for select using (true);
do $$ begin
  alter publication supabase_realtime add table live_tables, table_events;
exception when duplicate_object then null; end $$;

-- route the new message types in ingest()
create or replace function ingest_tables(p_device text, p jsonb) returns bigint
language plpgsql security definer set search_path = public as $$
declare t jsonb; v_id bigint;
begin
  if p->>'type' = 'tables' then
    for t in select * from jsonb_array_elements(coalesce(p->'tables', '[]')) loop
      insert into live_tables (device_id, table_id, data, updated_at)
      values (p_device, t->>'table_id', t, now())
      on conflict (device_id, table_id) do update set data = excluded.data, updated_at = now();
    end loop;
    -- tables removed on the Pi disappear here too
    delete from live_tables where device_id = p_device
      and table_id not in (select x->>'table_id' from jsonb_array_elements(coalesce(p->'tables', '[]')) x);
  else  -- table_event
    insert into table_events (device_id, table_id, ts, from_state, to_state, prev_duration_s, kind, notes,
                              food_items, objects, person_count)
    values (p_device, p->>'table_id', (p->>'time')::timestamptz, p->>'from', p->>'to', (p->>'prev_duration_s')::int,
            coalesce(p->>'kind', case when p->>'from' = p->>'to' then 'seat' else 'state' end),
            coalesce(p->'notes', '[]'), coalesce(p->'food_items', '[]'), coalesce(p->'objects', '[]'),
            (p->>'person_count')::int)
    on conflict do nothing
    returning id into v_id;
  end if;
  return v_id;
end $$;
revoke all on function ingest_tables(text, jsonb) from public, anon, authenticated;

do $$
declare src text;
begin
  select pg_get_functiondef('ingest(text,text,jsonb)'::regprocedure) into src;
  if position('ingest_tables' in src) = 0 then
    src := replace(src,
      $r$  elsif p->>'type' = 'cabin' then$r$,
      $r$  elsif p->>'type' in ('tables', 'table_event') then
    v_id := ingest_tables(p_device, p);

  elsif p->>'type' = 'cabin' then$r$);
    execute src;
  end if;
end $$;

-- the Pi going offline: its table states can no longer be trusted (website shows 'camera offline')
select 'tables schema ok' as status;
