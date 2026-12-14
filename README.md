# NetraIQ

AI analytics for office CCTV. It watches the cameras a company already has and turns the video into reports:
who is in which room, what they are doing, how busy a space is, lunch and table use, and alerts (a fall, fire,
a stranger). People are shown as anonymous numbers in reports; enrolled staff (with their consent) are named.

## How it fits together

```
 cameras (NVR)
      │
 office PC  ── edge/ (Node app: camera gateway, AI reports, alerts, tunnel, Wi-Fi)
      │         cabin/ + pcedge/ (Python camera AI, one process per camera, settings per camera)
      │  results
 database ──── Supabase today; moving to the company's own PostgreSQL (tools/dbmigrate/)
      │
 api/  (NestJS: login, companies, live data, reports)     ◄── web/ (Next.js: dashboard, Admin portal)  ◄── browsers
```

Nothing calls anything else directly: the office PC writes to the database, and the website reads from it
through the API. The live video comes straight from the office PC.

| Folder | What it is | Runs on |
|---|---|---|
| `web/` | Website: dashboard, Live analysis, reports, notifications, staff, Account, Admin portal (`/admin`) | server or Vercel |
| `api/` | Website backend (NestJS): login, companies and logins, data, reports | server or Vercel |
| `edge/` | Office PC app (NestJS): camera gateway, AI reports, alerts, tunnel, Wi-Fi. Start with `run` | office PC |
| `cabin/` | Camera AI (Python): people, posture, activity, faces, fall and fire detection | office PC |
| `pcedge/` | The office PC's settings: one folder per camera (`slots/chNN`) | office PC |
| `supabase/` | Database setup files, run in order (`schema.sql` ... `schema8_files.sql`) | database |
| `tools/dbmigrate/` | Copies the database and files to the company's own PostgreSQL | any PC |
| `obstudy/`, `finetune/` | Model export (used by `pcedge/setup_pc.py`) and model training | office PC |

---

## Office PC setup page

On the office PC open **http://localhost:8003/setup** (the edge port in `pcedge/nvr.yaml`). It only works from that PC itself.

1. **Sign in**: paste the server address and the PC token from the Admin portal.
2. **Wi-Fi**: add the office network (saved to `pcedge/wifi.json`).
3. **Cameras**: pick the brand, enter IP / user / password; the camera is tested first and only saved if a picture arrives.

Restart the PC app (`run stop`, then `run`) after any change.

---

## Company server setup

### 1. What you need

- A Linux server with internet access (outgoing HTTPS to `*.supabase.co` and `fonts.googleapis.com`)
- **Docker with Docker Compose** (recommended), or Node.js 20+ and PM2 (section 5)
- About 2 GB of free RAM while building, about 300 MB while running
- The settings file **`.env.production`**. The project owner sends it to you privately; it is **not** in GitHub.

### 2. Get the code

```bash
git clone https://github.com/ridham44/raspberry-pi.git netraiq
cd netraiq
```

Put `.env.production` in this top folder (next to `docker-compose.yml`). Check that it holds all 8 settings listed
in `.env.example`.

### 3. Start it (Docker)

```bash
docker compose --env-file .env.production up -d --build
```

The first build takes about 5–8 minutes. Then open `http://SERVER-IP:3000` and log in with the dashboard username
and password from `.env.production`.

- **`--env-file .env.production` is required.** The `NEXT_PUBLIC_*` settings are built into the website, so
  without it the pages load but show no data.
- The API has no public port; only the website talks to it, inside Docker.
- Both parts restart by themselves after a crash or a server reboot.
- To use another port, add `WEB_PORT=8080` to `.env.production` and run the command again.
- Logs: `docker compose logs -f web api`. Stop: `docker compose down`.

### 4. Updating to a new version

When the project owner pushes changes to the `master` branch:

```bash
cd netraiq
git pull
docker compose --env-file .env.production up -d --build
```

### 5. Without Docker (Node.js 20+ and PM2)

```bash
cd netraiq/api
npm ci && npm run build
pm2 start "npm run start:env" --name netraiq-api        # port 4000, reads ../.env.production

cd ../web
npm ci
set -a; . ../.env.production; set +a                    # NEXT_PUBLIC_* for the build
API_URL=http://127.0.0.1:4000 npm run build
cp -r public .next/standalone/ && cp -r .next/static .next/standalone/.next/
cd .next/standalone
PORT=3000 HOSTNAME=0.0.0.0 pm2 start "node --env-file=../../../.env.production server.js" --name netraiq-web
pm2 save && pm2 startup                                 # start again after a reboot
```

To update, run `git pull` and repeat the steps, then `pm2 restart netraiq-api netraiq-web`.

### 6. Domain and HTTPS (recommended)

Put the website behind the company's usual reverse proxy (nginx, Caddy or IIS) with an HTTPS certificate, and
forward to `http://127.0.0.1:3000`. Only the website needs to be reachable; the API stays internal. Nginx example:

```nginx
server {
    server_name netraiq.company.com;
    location / {
        proxy_pass http://127.0.0.1:3000;
        proxy_set_header Host $host;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
    }
}
```

The login cookie works over HTTPS and, inside the office, over plain `http://SERVER-IP:3000`. The website detects
which one is in use from `X-Forwarded-Proto`, so keep that header line in the proxy configuration.

### 7. Settings (`.env.production`)

| Setting | Used by | What it is | When it is read |
|---|---|---|---|
| `NEXT_PUBLIC_SUPABASE_URL` | web, api | Supabase project address | web: at **build** time |
| `NEXT_PUBLIC_SUPABASE_ANON_KEY` | web, api | Supabase public (anon) key | web: at **build** time |
| `NEXT_PUBLIC_DEVICE_ID` | web | id of the people counter (`work24rspi`) | at **build** time |
| `SUPABASE_SERVICE_ROLE_KEY` | api | Supabase server key: reports, AI camera switching, corrections. **Secret** | at start |
| `ADMIN_PIN` | api | PIN for manual +1/−1 count corrections | at start |
| `DASHBOARD_USER` / `DASHBOARD_PASSWORD` | api | the dashboard login | at start |
| `AUTH_SECRET` | web, api | key that signs login sessions (changing it logs everyone out) | at start |
| `WEB_PORT` (optional) | docker | website port, default 3000 | at start |
| `COOKIE_SECURE` (optional) | api | `true`/`false` to force the login cookie mode; normally leave it out | at start |

If you change a build-time setting, rebuild (section 4). If you change a start-time setting,
`docker compose --env-file .env.production up -d` is enough. **Never commit `.env.production` or post it
anywhere.**

### 8. Quick check after starting

| Check | Expected result |
|---|---|
| `curl -I http://127.0.0.1:3000/login` | `200` |
| `docker compose ps` | `api` is `healthy`, `web` is running |
| Log in in the browser | the dashboard opens |
| Reports page | the AI reports list |
| Cameras page | camera pictures appear; this needs the office PC to be running |

If the cameras page is empty, the office PC is off or its system is stopped. That is not a server problem.

---

## Development

```bash
cd api && npm install && npm run build && node --env-file=.env dist/main.js   # API on :4000 (api/.env, see api/.env.example)
cd web && npm install && npm run dev                                          # website on :3000 (web/.env.local, see web/.env.example)
```
