# Database move: Supabase -> self-hosted PostgreSQL

One-off tools. They read `DATABASE_URL` (new server) and `SUPABASE_URL` / `SUPABASE_SERVICE_ROLE_KEY` (old) from
the root `.env`. Supabase is only ever read. Run from this folder in PowerShell after `npm install`:

| Step | Command | What it does |
|---|---|---|
| 1 | `node --env-file=..\..\.env inspect.mjs` | read-only: server version, rights, tables |
| 2 | `node --env-file=..\..\.env apply-schema.mjs [--dry]` | creates tables/views/functions from `supabase/schema*.sql`, leaving out Supabase-only parts (printed) |
| 3 | `node --env-file=..\..\.env live-schema.mjs` then `compare.mjs` | checks every live Supabase table/column exists on the new server |
| 4 | `node --env-file=..\..\.env copy-data.mjs` | empties the new tables and copies all rows (one transaction; run again at switch-over) |
| 5 | `node --env-file=..\..\.env copy-files.mjs` | copies the `ai-reports` storage bucket into the `files` table (`supabase/schema8_files.sql`) |

The new server uses a self-signed certificate: the connection is encrypted but the certificate is not verified.
