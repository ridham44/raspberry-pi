-- Cabin Monitor additions: live cabin snapshot, object in/out log, richer visits.
-- Safe to run more than once.

create table if not exists live_cabin (
  device_id      text primary key references devices(id) on delete cascade,
  in_cabin       int not null default 0,
  visitors_today int not null default 0,
  peak_today     int not null default 0,
  objects_now    jsonb not null default '{}',   -- {"chair":2,"laptop":2}
  objects_unique jsonb not null default '{}',   -- {"chair":2,"laptop":3,"tv":1}
  people         jsonb not null default '[]',   -- person cards from Cabin Monitor
  system         jsonb not null default '{}',   -- mode, temp, heat
  updated_at     timestamptz not null default now()
);

create table if not exists object_events (
  id          bigint generated always as identity primary key,
  device_id   text not null references devices(id) on delete cascade,
  label       text not null,
  track_key   text,
  in_time     timestamptz not null,
  out_time    timestamptz,
  duration_s  int,
  status      text not null default 'in_view' check (status in ('in_view','gone'))
);
create index if not exists object_events_dev_in on object_events (device_id, in_time desc);
create index if not exists object_events_open on object_events (device_id, label, track_key) where status = 'in_view';

alter table visits add column if not exists source text default 'door';   -- 'door' (counter) | 'frame' (cabin monitor)
alter table visits add column if not exists doing text;
alter table visits add column if not exists gender jsonb;
alter table visits add column if not exists attention text;

-- ---------------------------------------------------------------- ingest v2
create or replace function ingest(p_device text, p_key text, p jsonb)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_id bigint;
  v_ts timestamptz := coalesce((p->>'ts')::timestamptz, now());
begin
  if not exists (select 1 from devices where id = p_device and device_key = p_key) then
    raise exception 'bad device key' using errcode = '28000';
  end if;

  if p->>'type' = 'heartbeat' then
    update devices set last_seen = now(), online = true,
      fps = (p->>'fps')::real, cpu_temp = (p->>'cpu_temp')::real,
      source = p->>'source', error = p->>'error',
      video_url = coalesce(p->>'video_url', video_url)
    where id = p_device;

  elsif p->>'type' = 'live' then
    insert into live_state (device_id, inside, total_in, total_out, tracking, doors, objects, updated_at)
    values (p_device, (p->>'inside')::int, (p->>'total_in')::int, (p->>'total_out')::int,
            coalesce((p->>'tracking')::int, 0), coalesce(p->'doors', '[]'), coalesce(p->'objects', '{}'), now())
    on conflict (device_id) do update set
      inside = excluded.inside, total_in = excluded.total_in, total_out = excluded.total_out,
      tracking = excluded.tracking, doors = excluded.doors, objects = excluded.objects, updated_at = now();

  elsif p->>'type' = 'crossing' then
    insert into crossings (device_id, ts, door, direction, track_id)
    values (p_device, v_ts, p->>'door', p->>'direction', (p->>'track_id')::int);
    if p->>'direction' = 'in' then
      insert into visits (device_id, track_id, door_in, in_time, source)
      values (p_device, (p->>'track_id')::int, p->>'door', v_ts, 'door') returning id into v_id;
    else
      update visits set out_time = v_ts, door_out = p->>'door', status = 'completed',
             duration_s = extract(epoch from (v_ts - in_time))::int
      where id = (select id from visits where device_id = p_device and status = 'inside' and source = 'door'
                  order by in_time limit 1)
      returning id into v_id;
    end if;

  elsif p->>'type' = 'reset' then
    update visits set status = 'completed', out_time = now(),
           duration_s = extract(epoch from (now() - in_time))::int
    where device_id = p_device and status = 'inside'
      and (p->>'source' is null or source = p->>'source');
    if p->>'source' = 'frame' then
      update object_events set status = 'gone', out_time = now(),
             duration_s = extract(epoch from (now() - in_time))::int
      where device_id = p_device and status = 'in_view';
    end if;

  -- ---------- Cabin Monitor
  elsif p->>'type' = 'cabin' then
    insert into live_cabin (device_id, in_cabin, visitors_today, peak_today, objects_now, objects_unique, people, system, updated_at)
    values (p_device, coalesce((p->>'in_cabin')::int, 0), coalesce((p->>'visitors_today')::int, 0),
            coalesce((p->>'peak_today')::int, 0), coalesce(p->'objects_now', '{}'), coalesce(p->'objects_unique', '{}'),
            coalesce(p->'people', '[]'), coalesce(p->'system', '{}'), now())
    on conflict (device_id) do update set
      in_cabin = excluded.in_cabin, visitors_today = excluded.visitors_today, peak_today = excluded.peak_today,
      objects_now = excluded.objects_now, objects_unique = excluded.objects_unique,
      people = excluded.people, system = excluded.system, updated_at = now();

  elsif p->>'type' = 'person_in' then
    insert into visits (device_id, track_id, door_in, in_time, source)
    values (p_device, (p->>'person_id')::int, 'camera', v_ts, 'frame') returning id into v_id;

  elsif p->>'type' = 'person_out' then
    update visits set out_time = v_ts, door_out = 'camera', status = 'completed',
           duration_s = extract(epoch from (v_ts - in_time))::int,
           doing = p->>'doing', gender = p->'gender', attention = p->>'attention',
           ppe = p->'ppe', clothing = p->'clothing'
    where id = (select id from visits where device_id = p_device and status = 'inside' and source = 'frame'
                  and track_id = (p->>'person_id')::int order by in_time desc limit 1)
    returning id into v_id;

  elsif p->>'type' = 'object_in' then
    insert into object_events (device_id, label, track_key, in_time)
    values (p_device, p->>'label', p->>'track_key', v_ts) returning id into v_id;

  elsif p->>'type' = 'object_out' then
    update object_events set out_time = v_ts, status = 'gone',
           duration_s = extract(epoch from (v_ts - in_time))::int
    where id = (select id from object_events where device_id = p_device and status = 'in_view'
                  and label = p->>'label' and track_key = p->>'track_key' order by in_time desc limit 1)
    returning id into v_id;

  else
    raise exception 'unknown type %', p->>'type';
  end if;

  return jsonb_build_object('ok', true, 'id', v_id);
end $$;

revoke all on function ingest(text, text, jsonb) from public;
grant execute on function ingest(text, text, jsonb) to anon, authenticated;

alter table live_cabin    enable row level security;
alter table object_events enable row level security;
drop policy if exists read_live_cabin on live_cabin;
create policy read_live_cabin on live_cabin for select using (true);
drop policy if exists read_object_events on object_events;
create policy read_object_events on object_events for select using (true);

do $$ begin
  alter publication supabase_realtime add table live_cabin, object_events;
exception when duplicate_object then null; end $$;

select 'cabin schema ok' as status;
