// Read-only: tables, columns and functions of the live Supabase database (from its REST API description),
// plus row counts and storage buckets. Writes live-schema.json (git-ignored).
import { writeFileSync } from "node:fs";
const U = process.env.SUPABASE_URL, K = process.env.SUPABASE_SERVICE_ROLE_KEY;
const H = { apikey: K, Authorization: `Bearer ${K}` };
const api = await (await fetch(`${U}/rest/v1/`, { headers: { ...H, Accept: "application/openapi+json" } })).json();
const tables = {}, rpcs = [];
for (const [name, def] of Object.entries(api.definitions ?? {}))
  tables[name] = Object.fromEntries(Object.entries(def.properties ?? {}).map(([c, p]) => [c, `${p.format}${(def.required ?? []).includes(c) ? " not null" : ""}${p.description?.includes("<pk/>") ? " PK" : ""}`]));
for (const p of Object.keys(api.paths ?? {})) if (p.startsWith("/rpc/")) rpcs.push(p.slice(5));
const counts = {};
for (const t of Object.keys(tables)) {
  const r = await fetch(`${U}/rest/v1/${t}?select=*&limit=1`, { headers: { ...H, Prefer: "count=exact" } });
  counts[t] = r.headers.get("content-range")?.split("/")[1] ?? `HTTP ${r.status}`;
}
const buckets = await (await fetch(`${U}/storage/v1/bucket`, { headers: H })).json();
writeFileSync("live-schema.json", JSON.stringify({ tables, rpcs, counts, buckets }, null, 1));
for (const t of Object.keys(tables).sort()) console.log(`${t.padEnd(22)} rows=${String(counts[t]).padStart(8)}  cols=${Object.keys(tables[t]).length}`);
console.log("rpcs:", rpcs.sort().join(", "));
console.log("buckets:", (Array.isArray(buckets) ? buckets : []).map((b) => `${b.name}${b.public ? "(public)" : ""}`).join(", "));
