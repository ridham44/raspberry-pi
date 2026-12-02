#!/bin/bash
# Free Cloudflare quick tunnel for the live view (no account needed).
# The public URL changes on each start; it is written to /tmp/tunnel-url and
# cloud_sync.py sends it to Supabase so the website always has the current link.
set -u
command -v cloudflared >/dev/null || { echo "install: see README-CLOUD.md"; exit 1; }
rm -f /tmp/tunnel-url
cloudflared tunnel --no-autoupdate --url http://localhost:${PORT:-8001} 2>&1 | while read -r line; do
  echo "$line"
  url=$(echo "$line" | grep -o 'https://[a-z0-9-]*\.trycloudflare\.com')
  [ -n "$url" ] && echo "$url" > /tmp/tunnel-url
done
