-- People Counter: Supabase schema.
-- Run once in Supabase Dashboard -> SQL Editor -> New query -> paste -> Run.
-- The Pi never gets a secret Supabase key. It calls ingest() with the public anon key
-- plus its own device key, which is checked inside the database.

create extension if not exists pgcrypto;

-- ---------------------------------------------------------------- tables
create table if not exists devices (
  id          text primary key,                 -- e.g. 'work24rspi'
  name        text not null default 'Cabin camera',
  device_key  text not null default encode(gen_random_bytes(24), 'hex'),
  last_seen   timestamptz,
  online      boolean not null default false,
  fps         real,
  cpu_temp    real,
  source      text,
  error       text,
  video_url   text,                              -- current Cloudflare quick-tunnel URL
  created_at  timestamptz not null default now()
);

create table if not exists live_state (
  device_id   text primary key references devices(id) on delete cascade,
  inside      int  not null default 0,
  total_in    int  not null default 0,
  total_out   int  not null default 0,
  tracking    int  not null default 0,
  doors       jsonb not null default '[]',
  objects     jsonb not null default '{}',       -- e.g. {"person":2,"laptop":1}
  updated_at  timestamptz not null default now()
);

create table if not exists crossings (
  id          bigint generated always as identity primary key,
  device_id   text not null references devices(id) on delete cascade,
  ts          timestamptz not null default now(),
  door        text not null,
  direction   text not null check (direction in ('in','out')),
  track_id    int
);
create index if not exists crossings_device_ts on crossings (device_id, ts desc);

create table if not exists visits (
  id          bigint generated always as identity primary key,
  device_id   text not null references devices(id) on delete cascade,
  track_id    int,
  door_in     text,
  door_out    text,
  in_time     timestamptz not null default now(),
  out_time    timestamptz,
  duration_s  int,
  status      text not null default 'inside' check (status in ('inside','completed')),
  snapshot_url text,
  clothing    jsonb,                              -- later: {"top":"blue","bottom":"black"}
  ppe         jsonb,                              -- later: {"helmet":true,...}
  attention_pct real                              -- later
);
create index if not exists visits_device_in on visits (device_id, in_time desc);
create index if not exists visits_open on visits (device_id, status) where status = 'inside';

create table if not exists corrections (
  id          bigint generated always as identity primary key,
  device_id   text not null references devices(id) on delete cascade,
  ts          timestamptz not null default now(),
  delta       int not null check (delta in (-1, 1)),
  reason      text
);

-- ---------------------------------------------------------------- history views (IST)
create or replace view hourly_stats as
select device_id,
       date_trunc('hour', ts at time zone 'Asia/Kolkata') as hour,
       count(*) filter (where direction = 'in')  as ins,
       count(*) filter (where direction = 'out') as outs
from crossings group by 1, 2;

create or replace view daily_stats as
select c.device_id, c.day, c.ins, c.outs,
       v.visits, v.avg_duration_s
from (select device_id, (ts at time zone 'Asia/Kolkata')::date as day,
             count(*) filter (where direction = 'in')  as ins,
             count(*) filter (where direction = 'out') as outs
      from crossings group by 1, 2) c
left join (select device_id, (in_time at time zone 'Asia/Kolkata')::date as day,
                  count(*) as visits,
                  round(avg(duration_s))::int as avg_duration_s
           from visits group by 1, 2) v
  on v.device_id = c.device_id and v.day = c.day;

-- ---------------------------------------------------------------- ingest (called by the Pi)
-- p: {"type": "heartbeat"|"live"|"crossing", ...}
create or replace function ingest(p_device text, p_key text, p jsonb)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_id bigint;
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
      tracking = excluded.tracking, doors = excluded.doors, objects = excluded.objects,
      updated_at = now();

  elsif p->>'type' = 'crossing' then
    insert into crossings (device_id, ts, door, direction, track_id)
    values (p_device, coalesce((p->>'ts')::timestamptz, now()), p->>'door', p->>'direction', (p->>'track_id')::int);

    if p->>'direction' = 'in' then
      insert into visits (device_id, track_id, door_in, in_time)
      values (p_device, (p->>'track_id')::int, p->>'door', coalesce((p->>'ts')::timestamptz, now()))
      returning id into v_id;
    else
      -- close the oldest open visit (people often get a new track id on the way out)
      update visits set out_time = coalesce((p->>'ts')::timestamptz, now()),
             door_out = p->>'door', status = 'completed',
             duration_s = extract(epoch from (coalesce((p->>'ts')::timestamptz, now()) - in_time))::int
      where id = (select id from visits where device_id = p_device and status = 'inside'
                  order by in_time limit 1)
      returning id into v_id;
    end if;

  elsif p->>'type' = 'reset' then
    -- counts reset on the Pi (button or new day): close visits still open
    update visits set status = 'completed', out_time = now(),
           duration_s = extract(epoch from (now() - in_time))::int
    where device_id = p_device and status = 'inside';
  else
    raise exception 'unknown type %', p->>'type';
  end if;

  return jsonb_build_object('ok', true, 'visit_id', v_id);
end $$;

revoke all on function ingest(text, text, jsonb) from public;
grant execute on function ingest(text, text, jsonb) to anon, authenticated;

-- mark devices offline if no heartbeat for 3 minutes (called by the website)
create or replace function refresh_online() returns void
language sql security definer set search_path = public as $$
  update devices set online = false where online and last_seen < now() - interval '3 minutes';
$$;
grant execute on function refresh_online() to anon, authenticated;

-- ---------------------------------------------------------------- security
alter table devices     enable row level security;
alter table live_state  enable row level security;
alter table crossings   enable row level security;
alter table visits      enable row level security;
alter table corrections enable row level security;

-- Read-only for the website (anon key). device_key is hidden via column grants below.
drop policy if exists read_devices on devices;
create policy read_devices on devices for select using (true);
drop policy if exists read_live on live_state;
create policy read_live on live_state for select using (true);
drop policy if exists read_crossings on crossings;
create policy read_crossings on crossings for select using (true);
drop policy if exists read_visits on visits;
create policy read_visits on visits for select using (true);
drop policy if exists read_corrections on corrections;
create policy read_corrections on corrections for select using (true);

revoke select on devices from anon, authenticated;
grant select (id, name, last_seen, online, fps, cpu_temp, source, error, video_url, created_at)
  on devices to anon, authenticated;
grant select on hourly_stats, daily_stats to anon, authenticated;
-- (no insert/update/delete policies: writes only via ingest() or the server-side service key)

-- ---------------------------------------------------------------- realtime
do $$ begin
  alter publication supabase_realtime add table live_state, visits, devices, crossings;
exception when duplicate_object then null; end $$;

-- ---------------------------------------------------------------- the Pi
insert into devices (id, name) values ('work24rspi', 'Cabin camera') on conflict do nothing;
-- Show the device key to copy into the Pi's cloud.yaml:
select id, device_key from devices;
