# NetraIQ website: running it on the company server

This folder is the NetraIQ dashboard website (Next.js 15). It used to run on Vercel; it now runs on our own server.

The website only shows data. It reads everything from Supabase (counts, AI reports, camera status), and the live
video comes straight from the office PC through its own public link. So the server needs **only this `web/` folder,
the settings file, and internet access**. No cameras, Python or AI run on the server.

```
office PC (cameras + AI)  ──►  Supabase  ◄──  this website (company server)  ◄──  browsers
          └──────── live video link (https://….trycloudflare.com) ─────────────────────┘
```

## 1. What you need

- A Linux server with internet access (outgoing HTTPS to `*.supabase.co` and `fonts.googleapis.com`)
- **Docker with Docker Compose** (recommended), or Node.js 20+ (see section 5)
- About 1.5 GB of free RAM while building, about 200 MB while running
- The settings file **`.env.production`**. The project owner sends it to you privately; it is **not** in GitHub.

## 2. Get the code

```bash
git clone https://github.com/ridham44/raspberry-pi.git netraiq
cd netraiq/web
```

Put the `.env.production` file you received into this `web/` folder, next to `Dockerfile`. Then check that it
holds all 8 settings listed in `.env.example`.

## 3. Start it (Docker)

```bash
docker compose --env-file .env.production up -d --build
```

The first build takes about 3–5 minutes. Then open `http://SERVER-IP:3000` and log in with the dashboard
username and password from `.env.production`.

- To use another port, add `WEB_PORT=8080` to `.env.production` and run the command again.
- It restarts by itself after a crash or a server reboot (`restart: unless-stopped`).
- Logs: `docker compose logs -f web`. Stop: `docker compose down`.

**`--env-file .env.production` is required.** The 3 `NEXT_PUBLIC_*` settings are built into the browser code
during the build, so without this flag the pages load but show no data.

## 4. Updating to a new version

When the project owner pushes changes to the `master` branch:

```bash
cd netraiq
git pull
cd web
docker compose --env-file .env.production up -d --build
```

## 5. Without Docker (Node.js 20+ and PM2)

```bash
cd netraiq/web
npm ci
npm run build                        # reads .env.production automatically
cp -r public .next/standalone/
cp -r .next/static .next/standalone/.next/
cp .env.production .next/standalone/
cd .next/standalone
PORT=3000 HOSTNAME=0.0.0.0 pm2 start server.js --name netraiq
pm2 save && pm2 startup              # start again after a reboot
```

To update, run `git pull` and repeat the steps from `npm ci`, then `pm2 restart netraiq`.

## 6. Domain and HTTPS (recommended)

Put the site behind the company's usual reverse proxy (nginx, Caddy or IIS) with an HTTPS certificate, and
forward to `http://127.0.0.1:3000`. Nginx example:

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

The login cookie works over HTTPS and, inside the office, over plain `http://SERVER-IP:3000`. The website
detects which one is in use from `X-Forwarded-Proto`, so keep that header line in the proxy configuration.

## 7. Settings (`.env.production`)

| Setting | What it is | When it is read |
|---|---|---|
| `NEXT_PUBLIC_SUPABASE_URL` | Supabase project address | at **build** time |
| `NEXT_PUBLIC_SUPABASE_ANON_KEY` | Supabase public (anon) key | at **build** time |
| `NEXT_PUBLIC_DEVICE_ID` | id of the people counter (`work24rspi`) | at **build** time |
| `SUPABASE_SERVICE_ROLE_KEY` | Supabase server key: reports, AI camera switching, corrections. **Secret** | at start |
| `ADMIN_PIN` | PIN for manual +1/−1 count corrections | at start |
| `DASHBOARD_USER` / `DASHBOARD_PASSWORD` | the dashboard login | at start |
| `AUTH_SECRET` | key that signs login sessions (changing it logs everyone out) | at start |
| `WEB_PORT` (optional) | server port for Docker, default 3000 | at start |
| `COOKIE_SECURE` (optional) | `true`/`false` to force the login cookie mode; normally leave it out | at start |

If you change a build-time setting, rebuild (section 4). If you change a start-time setting, `docker compose up -d`
is enough. **Never commit `.env.production` or post it anywhere.** The repository is public.

## 8. Quick check after starting

| Check | Expected result |
|---|---|
| `curl -I http://127.0.0.1:3000/login` | `200` |
| Log in in the browser | the dashboard opens |
| Cameras page | camera pictures appear; this needs the office PC to be running |
| Reports page | the AI reports list |

If the cameras page is empty, the office PC is off or its stack is stopped. That is not a server problem.

## Development (project owner)

```bash
npm install
npm run dev        # http://localhost:3000, uses .env.local
```
