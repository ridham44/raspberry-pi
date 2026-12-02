truncate crossings, visits, corrections restart identity;
delete from live_state;
update devices set last_seen = null, online = false, fps = null, cpu_temp = null;
select 'clean' as status;
