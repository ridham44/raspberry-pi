// Read-only: compare tables/columns/functions on the new server with live Supabase (live-schema.json).
import { readFileSync } from "node:fs";
import { client } from "./db.mjs";
const live = JSON.parse(readFileSync("live-schema.json", "utf8"));
const c = client(); await c.connect();
const cols = (await c.query("select table_name t, column_name c from information_schema.columns where table_schema='public'")).rows;
const have = {}; for (const r of cols) (have[r.t] ??= new Set()).add(r.c);
let diffs = 0;
for (const [t, def] of Object.entries(live.tables)) {
  if (!have[t]) { console.log(`MISSING table/view: ${t}`); diffs++; continue; }
  for (const col of Object.keys(def)) if (!have[t].has(col)) { console.log(`MISSING column: ${t}.${col} (${def[col]})`); diffs++; }
  for (const col of have[t]) if (!(col in def)) console.log(`extra on new server: ${t}.${col}`);
}
const fns = new Set((await c.query("select proname from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public'")).rows.map((r) => r.proname));
for (const f of live.rpcs) if (!fns.has(f)) console.log(`missing function: ${f}`);
console.log(diffs ? `${diffs} differences` : "All live tables and columns exist on the new server.");
await c.end();
