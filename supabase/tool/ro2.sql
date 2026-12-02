-- Pi silent for 2 minutes -> close what it could not close itself (objects 'in view', people 'inside')
create or replace function refresh_online() returns void
language plpgsql security definer set search_path = public as $$
declare d record; last_t timestamptz;
begin
  update devices set online = false where online and last_seen < now() - interval '45 seconds';
  for d in select id, last_seen from devices loop
    select greatest(d.last_seen, (select updated_at from live_cabin where device_id = d.id),
                    (select updated_at from live_state where device_id = d.id)) into last_t;
    if last_t is not null and last_t < now() - interval '2 minutes' then
      update object_events set status = 'gone', out_time = greatest(in_time, last_t),
             duration_s = greatest(0, extract(epoch from (last_t - in_time)))::int
      where device_id = d.id and status = 'in_view';
      update visits set status = 'completed', out_time = greatest(in_time, last_t),
             duration_s = greatest(0, extract(epoch from (last_t - in_time)))::int
      where device_id = d.id and status = 'inside';
    end if;
  end loop;
end $$;
grant execute on function refresh_online() to anon, authenticated;
select refresh_online();
select status, count(*) from object_events group by 1;
