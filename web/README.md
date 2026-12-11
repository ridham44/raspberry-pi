# NetraIQ website (Next.js)

The dashboard pages. Everything under `/api/...` is forwarded to the NestJS API in `../api` (see `next.config.ts`).
The page guard (`middleware.ts`) checks the login cookie, which the API signs with the same `AUTH_SECRET`.

**Server setup:** see the main [README](../README.md).

## Development

```bash
npm install
cp .env.example .env.local     # then fill it in
npm run dev                    # http://localhost:3000 (the API must run on API_URL, default http://127.0.0.1:4000)
```
