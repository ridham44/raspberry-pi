-- NetraIQ schema 8 (self-hosted PostgreSQL only): files that lived in Supabase Storage (bucket ai-reports):
-- notification snapshots + index, AI reports, staff photos, samples. Same paths as in the bucket.
create table if not exists files (
  path          text primary key check (path !~ '(^/|\.\.)'),    -- e.g. alerts/2026-12-12/20261212-162756-fall-28dc.jpg
  content       bytea not null,
  content_type  text not null default 'application/octet-stream',
  size          int generated always as (octet_length(content)) stored,
  updated_at    timestamptz not null default now()
);
create index if not exists files_prefix on files (path text_pattern_ops);   -- fast "list everything under alerts/..."
