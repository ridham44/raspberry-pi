// Copy every table's rows from live Supabase into the new PostgreSQL. The new server's tables are emptied first,
// so this can be run again at switch-over time to bring the copy fully up to date. One transaction: all or nothing.
// Supabase is only read. Usage: node --env-file=../../.env copy-data.mjs
import { client } from "./db.mjs";
const U = process.env.SUPABASE_URL, K = process.env.SUPABASE_SERVICE_ROLE_KEY, H = { apikey: K, Authorization: `Bearer ${K}` };
// parents before children (foreign keys)
const ORDER = ["companies", "devices", "company_pcs", "app_users", "live_state", "crossings", "visits", "corrections",
  "live_cabin", "object_events", "identities", "live_tables", "table_events", "commands"];
const PAGE = 1000;

/** All rows of a table, page by page in primary-key order (so pages never overlap or skip). */
async function readAll(t, pk) {
  const rows = [];
  for (let from = 0; ; from += PAGE) {
    const r = await fetch(`${U}/rest/v1/${t}?select=*&order=${pk.map((k) => `${k}.asc`).join(",")}`,
      { headers: { ...H, Range: `${from}-${from + PAGE - 1}`, "Range-Unit": "items" } });
    if (!r.ok && r.status !== 206) throw new Error(`${t}: HTTP ${r.status} ${await r.text()}`);
    const page = await r.json();
    rows.push(...page);
    if (page.length < PAGE) return rows;
  }
}

const c = client(); await c.connect();
const tables = new Set((await c.query("select table_name from information_schema.tables where table_schema='public' and table_type='BASE TABLE'")).rows.map((r) => r.table_name));
const missing = ORDER.filter((t) => !tables.has(t));
if (missing.length) throw new Error(`run apply-schema.mjs first; missing: ${missing}`);
const colInfo = async (t) => (await c.query(
  "select column_name, data_type, is_identity, identity_generation from information_schema.columns where table_schema='public' and table_name=$1", [t])).rows;

try {
  await c.query("begin");
  await c.query(`truncate ${ORDER.join(", ")} restart identity cascade`);
  for (const t of ORDER) {
    const pk = (await c.query(`select a.attname from pg_index i join pg_attribute a on a.attrelid=i.indrelid and a.attnum=any(i.indkey)
      where i.indrelid=$1::regclass and i.indisprimary`, [t])).rows.map((r) => r.attname);
    const rows = await readAll(t, pk);
    const info = await colInfo(t);
    const cols = info.map((i) => i.column_name);
    const json = new Set(info.filter((i) => i.data_type === "jsonb" || i.data_type === "json").map((i) => i.column_name));
    const always = info.some((i) => i.identity_generation === "ALWAYS");
    for (let i = 0; i < rows.length; i += 500) {
      const chunk = rows.slice(i, i + 500), vals = [], ph = [];
      for (const r of chunk) {
        ph.push(`(${cols.map((col) => { const v = r[col]; vals.push(v === undefined ? null : json.has(col) && v !== null ? JSON.stringify(v) : v); return `$${vals.length}`; }).join(",")})`);
      }
      await c.query(`insert into ${t} (${cols.map((x) => `"${x}"`).join(",")}) ${always ? "overriding system value" : ""} values ${ph.join(",")}`, vals);
    }
    // identity counters continue after the copied ids
    for (const i of info.filter((x) => x.is_identity === "YES"))
      await c.query(`select setval(pg_get_serial_sequence('${t}', '${i.column_name}'), greatest(coalesce((select max("${i.column_name}") from ${t}), 0), 1), (select count(*) > 0 from ${t}))`);
    const n = (await c.query(`select count(*)::int n from ${t}`)).rows[0].n;
    console.log(`${t.padEnd(16)} copied ${String(rows.length).padStart(6)}  now ${n}${n !== rows.length ? "  MISMATCH" : ""}`);
  }
  await c.query("commit");
  console.log("Done: all tables copied.");
} catch (e) { await c.query("rollback").catch(() => {}); console.error(`FAILED, nothing changed: ${e.message}`); process.exitCode = 1; }
await c.end();
