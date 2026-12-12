-- NetraIQ schema 7: company contact details + "change your password on first sign-in".
-- Run once in Supabase Dashboard -> SQL Editor -> New query -> paste -> Run. Safe to run again.
--
-- What it adds:
--   companies.email / phone / location     contact details of each customer company
--   app_users.email                        where a login's details are e-mailed (optional)
--   app_users.must_change_password         true = this login must pick its own password before anything else.
--                                          Every NEW login starts with true; an admin password reset sets it again.
--                                          Existing logins are not affected (false).

alter table companies add column if not exists email    text check (email is null or length(email) <= 120);
alter table companies add column if not exists phone    text check (phone is null or length(phone) <= 20);
alter table companies add column if not exists location text check (location is null or length(location) <= 120);

alter table app_users add column if not exists email text check (email is null or length(email) <= 120);
alter table app_users add column if not exists must_change_password boolean not null default false;  -- existing logins: false
alter table app_users alter column must_change_password set default true;                             -- new logins: true

-- check
select c.slug, c.name, c.email, c.phone, c.location,
       (select count(*) from app_users a where a.company_id = c.id and a.must_change_password) as logins_to_change_password
from companies c order by c.created_at;
