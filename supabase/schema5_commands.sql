-- Commands from the website to the Pi (e.g. "record a 2-minute test video").
create table if not exists commands (
  id          bigint generated always as identity primary key,
  device_id   text not null references devices(id) on delete cascade,
  kind        text not null check (kind in ('record', 'ai_select')),
  params      jsonb not null default '{}',
  status      text not null default 'pending' check (status in ('pending','running','done','failed')),
  result      jsonb,
  created_at  timestamptz not null default now(),
  started_at  timestamptz,
  finished_at timestamptz
);
-- 'ai_select' (the website's AI on/off switches) was added later; this brings older databases up to date.
alter table commands drop constraint if exists commands_kind_check;
alter table commands add constraint commands_kind_check check (kind in ('record', 'ai_select'));
create index if not exists commands_dev on commands (device_id, created_at desc);
alter table commands enable row level security;
drop policy if exists read_commands on commands;
create policy read_commands on commands for select using (true);
do $$ begin
  alter publication supabase_realtime add table commands;
exception when duplicate_object then null; end $$;

-- the Pi asks for the next command (device key checked); it is marked running
create or replace function claim_command(p_device text, p_key text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare c commands;
begin
  if not exists (select 1 from devices where id = p_device and device_key = p_key) then
    raise exception 'bad device key' using errcode = '28000';
  end if;
  -- commands nobody picked up within 10 minutes are dropped
  update commands set status = 'failed', result = '{"error":"not picked up in time"}', finished_at = now()
  where device_id = p_device and status = 'pending' and created_at < now() - interval '10 minutes';
  select * into c from commands where device_id = p_device and status = 'pending' order by created_at limit 1
    for update skip locked;
  if c.id is null then return null; end if;
  update commands set status = 'running', started_at = now() where id = c.id;
  return jsonb_build_object('id', c.id, 'kind', c.kind, 'params', c.params);
end $$;

create or replace function finish_command(p_device text, p_key text, p_id bigint, p_status text, p_result jsonb)
returns void language plpgsql security definer set search_path = public as $$
begin
  if not exists (select 1 from devices where id = p_device and device_key = p_key) then
    raise exception 'bad device key' using errcode = '28000';
  end if;
  update commands set status = p_status, result = p_result,
         finished_at = case when p_status in ('done','failed') then now() else finished_at end
  where id = p_id and device_id = p_device;
end $$;
revoke all on function claim_command(text, text) from public;
revoke all on function finish_command(text, text, bigint, text, jsonb) from public;
grant execute on function claim_command(text, text) to anon, authenticated;
grant execute on function finish_command(text, text, bigint, text, jsonb) to anon, authenticated;
select 'commands ok' as status;
