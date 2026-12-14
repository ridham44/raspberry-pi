-- Schema 9: lock the database so only the server (service role) can read or write it.
-- Run this in the Supabase SQL editor AFTER the website + API with company filtering are deployed
-- (every page now reads through /api/*, which filters by the logged-in company).
-- Before this, the public anon key could read every company's rows; after it, it can read nothing.

do $$
declare r record;
begin
  -- 1. drop the open "read" policies
  for r in select schemaname, tablename, policyname from pg_policies
           where schemaname = 'public' and policyname like 'read_%' loop
    execute format('drop policy if exists %I on %I.%I', r.policyname, r.schemaname, r.tablename);
  end loop;

  -- 2. no table / view access for the public roles
  for r in select table_name from information_schema.tables where table_schema = 'public' loop
    execute format('revoke all on public.%I from anon, authenticated', r.table_name);
  end loop;

  -- 3. the database functions are called only by the server (the PC token routes hold the device key)
  for r in select p.oid::regprocedure as sig from pg_proc p join pg_namespace n on n.oid = p.pronamespace
           where n.nspname = 'public' and p.prokind = 'f' loop
    execute format('revoke execute on function %s from public, anon, authenticated', r.sig);
  end loop;
end $$;

-- Realtime is no longer used by the website (pages poll the API).
-- To undo: re-run the grants in schema.sql / schema6_companies.sql.
