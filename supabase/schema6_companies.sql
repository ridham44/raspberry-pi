-- NetraIQ schema 6: companies (multi-company SaaS), step 1 of 6.
-- Run once in Supabase Dashboard -> SQL Editor -> New query -> paste -> Run. Safe to run again.
--
-- What it adds:
--   companies     one row per customer (Work24 = company #1)
--   app_users     logins: username + bcrypt password hash (never the password), role, company
--   company_pcs   one row per customer PC; only a hash of the PC's token is stored (the token stays on the PC)
--   devices.company_id / devices.pc_id   every camera belongs to one company (and the PC that runs it)
--
-- Every data table (live_cabin, visits, identities, live_tables, table_events, ...) already points to a
-- camera in `devices`, so its company is always devices.company_id. The website and API filter by that.
-- Nothing in the running system changes yet: the existing website and office PC keep working as they are.
--
-- These new tables are private: no access with the public (anon) key at all, only the server's API
-- (service role) through the functions below.

create extension if not exists pgcrypto;

-- ---------------------------------------------------------------- tables
create table if not exists companies (
  id          uuid primary key default gen_random_uuid(),       -- the company's ID ("token" in the plan)
  slug        text not null unique check (slug ~ '^[a-z0-9][a-z0-9-]{1,30}$'),   -- short name, e.g. 'work24'
  name        text not null,
  status      text not null default 'active' check (status in ('active', 'suspended')),
  created_at  timestamptz not null default now()
);

create table if not exists app_users (
  id                   uuid primary key default gen_random_uuid(),
  company_id           uuid references companies(id) on delete cascade,      -- null only for super-admins
  username             text not null check (username ~ '^[A-Za-z0-9._@-]{3,40}$'),   -- unique, any letter case
  password_hash        text not null,                     -- bcrypt (pgcrypto crypt); the password is never stored
  role                 text not null check (role in ('superadmin', 'owner', 'admin', 'viewer')),
  disabled             boolean not null default false,
  password_changed_at  timestamptz,
  last_login           timestamptz,
  created_at           timestamptz not null default now(),
  constraint app_users_superadmin_no_company check ((role = 'superadmin') = (company_id is null))
);
create unique index if not exists app_users_username on app_users (lower(username));
create index if not exists app_users_company on app_users (company_id);

create table if not exists company_pcs (
  id          uuid primary key default gen_random_uuid(),
  company_id  uuid not null references companies(id) on delete cascade,
  name        text not null default 'Office PC',
  token_hash  text not null unique,                       -- sha256 of the PC token; the token itself is only on the PC
  created_by  uuid references app_users(id) on delete set null,
  created_at  timestamptz not null default now(),
  last_seen   timestamptz,
  revoked_at  timestamptz                                 -- set = this PC can no longer send data
);
create index if not exists company_pcs_company on company_pcs (company_id);

alter table devices add column if not exists company_id uuid references companies(id) on delete cascade;
alter table devices add column if not exists pc_id uuid references company_pcs(id) on delete set null;
create index if not exists devices_company on devices (company_id);

-- ---------------------------------------------------------------- Work24 = company #1 (all existing cameras)
insert into companies (slug, name) values ('work24', 'Work24') on conflict (slug) do nothing;
update devices set company_id = (select id from companies where slug = 'work24') where company_id is null;
alter table devices alter column company_id set not null;

-- ---------------------------------------------------------------- functions for the API (service role only)
-- Log in: returns the user + company only when the password matches and the account and company are active.
create or replace function check_login(p_username text, p_password text)
returns table (user_id uuid, username text, role text, company_id uuid, company_slug text, company_name text)
language plpgsql security definer set search_path = public, extensions as $$
declare r record;
begin
  select a.id, a.username as uname, a.role as urole, a.company_id as cid, c.slug as cslug, c.name as cname into r
  from app_users a left join companies c on c.id = a.company_id
  where lower(a.username) = lower(p_username) and not a.disabled
    and a.password_hash = crypt(p_password, a.password_hash)
    and (a.company_id is null or c.status = 'active');
  if not found then return; end if;
  update app_users set last_login = now() where app_users.id = r.id;
  user_id := r.id; username := r.uname; role := r.urole;
  company_id := r.cid; company_slug := r.cslug; company_name := r.cname;
  return next;
end $$;

-- Set or change a password (8+ characters), stored as a bcrypt hash.
create or replace function set_password(p_user uuid, p_password text) returns void
language plpgsql security definer set search_path = public, extensions as $$
begin
  if length(coalesce(p_password, '')) < 8 then
    raise exception 'password must be at least 8 characters' using errcode = '22023';
  end if;
  update app_users set password_hash = crypt(p_password, gen_salt('bf', 12)), password_changed_at = now()
  where id = p_user;
  if not found then raise exception 'no such user' using errcode = 'P0002'; end if;
end $$;

-- Add a login to a company (or a super-admin when p_company is null).
create or replace function create_user(p_company uuid, p_username text, p_password text, p_role text)
returns uuid language plpgsql security definer set search_path = public, extensions as $$
declare v_id uuid;
begin
  if length(coalesce(p_password, '')) < 8 then
    raise exception 'password must be at least 8 characters' using errcode = '22023';
  end if;
  insert into app_users (company_id, username, password_hash, role)
  values (p_company, p_username, crypt(p_password, gen_salt('bf', 12)), p_role)
  returning id into v_id;
  return v_id;
end $$;

-- Super-admin "New company": the company and its owner login in one step.
create or replace function create_company(p_slug text, p_name text, p_owner_username text, p_owner_password text)
returns uuid language plpgsql security definer set search_path = public, extensions as $$
declare v_company uuid;
begin
  insert into companies (slug, name) values (lower(p_slug), p_name) returning id into v_company;
  perform create_user(v_company, p_owner_username, p_owner_password, 'owner');
  return v_company;
end $$;

-- ---------------------------------------------------------------- security: private to the server
alter table companies   enable row level security;     -- no policies = no access with the public key
alter table app_users   enable row level security;
alter table company_pcs enable row level security;
revoke all on companies, app_users, company_pcs from anon, authenticated;

revoke all on function check_login(text, text)                  from public, anon, authenticated;
revoke all on function set_password(uuid, text)                 from public, anon, authenticated;
revoke all on function create_user(uuid, text, text, text)      from public, anon, authenticated;
revoke all on function create_company(text, text, text, text)   from public, anon, authenticated;
grant execute on function check_login(text, text)                to service_role;
grant execute on function set_password(uuid, text)               to service_role;
grant execute on function create_user(uuid, text, text, text)    to service_role;
grant execute on function create_company(text, text, text, text) to service_role;

-- ---------------------------------------------------------------- check: every camera now has a company
select c.slug, c.name, count(d.id) as cameras
from companies c left join devices d on d.company_id = c.id
group by c.slug, c.name order by c.slug;
