-- Re-identification: one "person of the day" across many entries/exits.
create table if not exists identities (
  id          bigint generated always as identity primary key,
  device_id   text not null references devices(id) on delete cascade,
  day         date not null,
  person_no   int not null,                      -- "Person 3" of that day
  first_in    timestamptz not null,
  last_in     timestamptz,
  last_out    timestamptz,
  entries     int not null default 0,
  total_s     int not null default 0,            -- completed sessions only; live session added by the website
  status      text not null default 'inside' check (status in ('inside','out')),
  last_card   jsonb,
  unique (device_id, day, person_no)
);
create index if not exists identities_dev_day on identities (device_id, day desc);

alter table visits add column if not exists person_no int;
alter table visits add column if not exists match_score real;     -- re-ID similarity when matched to an earlier visit

alter table identities enable row level security;
drop policy if exists read_identities on identities;
create policy read_identities on identities for select using (true);
do $$ begin
  alter publication supabase_realtime add table identities;
exception when duplicate_object then null; end $$;

-- person_in / person_out now carry person_no (decided on the Pi) and the day (IST)
create or replace function ingest_identity(p_device text, p jsonb, v_ts timestamptz)
returns bigint language plpgsql security definer set search_path = public as $$
declare v_id bigint; v_day date := (v_ts at time zone 'Asia/Kolkata')::date; v_dur int;
begin
  if p->>'type' = 'person_in' then
    insert into visits (device_id, track_id, door_in, in_time, source, person_no, match_score)
    values (p_device, (p->>'person_id')::int, 'camera', v_ts, 'frame', (p->>'person_no')::int, (p->>'match_score')::real)
    returning id into v_id;
    insert into identities (device_id, day, person_no, first_in, last_in, entries, status)
    values (p_device, v_day, (p->>'person_no')::int, v_ts, v_ts, 1, 'inside')
    on conflict (device_id, day, person_no) do update
      set entries = identities.entries + 1, last_in = v_ts, status = 'inside';
  else
    update visits set out_time = v_ts, door_out = 'camera', status = 'completed',
           duration_s = greatest(0, extract(epoch from (v_ts - in_time))::int),
           doing = p->>'doing', gender = p->'gender', attention = p->>'attention',
           ppe = p->'ppe', clothing = p->'clothing'
    where id = (select id from visits where device_id = p_device and status = 'inside' and source = 'frame'
                  and track_id = (p->>'person_id')::int order by in_time desc limit 1)
    returning id, duration_s into v_id, v_dur;
    if p ? 'person_no' then
      update identities set total_s = total_s + coalesce(v_dur, 0), last_out = v_ts, status = 'out',
             last_card = jsonb_build_object('doing', p->>'doing', 'gender', p->'gender', 'clothing', p->'clothing')
      where device_id = p_device and day = v_day and person_no = (p->>'person_no')::int;
    end if;
  end if;
  return v_id;
end $$;
revoke all on function ingest_identity(text, jsonb, timestamptz) from public, anon, authenticated;

-- route person_in/person_out in ingest() to the function above
do $$
declare src text;
begin
  select pg_get_functiondef('ingest(text,text,jsonb)'::regprocedure) into src;
  if position('ingest_identity' in src) = 0 then
    src := replace(src,
      $r$  elsif p->>'type' = 'person_in' then$r$,
      $r$  elsif p->>'type' in ('person_in', 'person_out') and p ? 'person_no' then
    v_id := ingest_identity(p_device, p, v_ts);

  elsif p->>'type' = 'person_in' then$r$);
    execute src;
  end if;
end $$;

-- reset (Pi restart) also marks identities out
create or replace function close_identities(p_device text) returns void
language sql security definer set search_path = public as $$
  update identities set status = 'out', last_out = now() where device_id = p_device and status = 'inside';
$$;

select 'identity schema ok' as status;

-- Totals computed from visits (always consistent, also after a Pi restart closes sessions)
create or replace view person_days as
select device_id, (in_time at time zone 'Asia/Kolkata')::date as day, person_no,
       count(*) as entries, coalesce(sum(duration_s), 0)::int as total_s,
       min(in_time) as first_in, max(out_time) as last_out,
       bool_or(status = 'inside') as inside,
       max(in_time) filter (where status = 'inside') as current_in,
       jsonb_agg(jsonb_build_object('in', in_time, 'out', out_time, 's', duration_s) order by in_time) as sessions
from visits where source = 'frame' and person_no is not null
group by 1, 2, 3;
grant select on person_days to anon, authenticated;
select 'view ok' as status;
