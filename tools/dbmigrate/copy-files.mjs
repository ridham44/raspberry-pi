// Copy every file of the Supabase Storage bucket "ai-reports" into the new PostgreSQL's files table (same paths).
// Supabase is only read. Files already copied with the same size are skipped, files deleted there are deleted
// here, so it can be run again (a mirror).
// Usage: node --env-file=../../.env copy-files.mjs [--list]
import { readFileSync } from "node:fs";
import { client } from "./db.mjs";
import { splitSql } from "./sqlsplit.mjs";
const U = process.env.SUPABASE_URL, K = process.env.SUPABASE_SERVICE_ROLE_KEY, H = { apikey: K, Authorization: `Bearer ${K}` };
const BUCKET = "ai-reports";

/** Every file under a folder (the storage API lists one level at a time; folders come back without an id). */
async function list(prefix = "") {
  const out = [];
  for (let offset = 0; ; offset += 1000) {
    const r = await fetch(`${U}/storage/v1/object/list/${BUCKET}`, { method: "POST", headers: { ...H, "Content-Type": "application/json" },
      body: JSON.stringify({ prefix, limit: 1000, offset, sortBy: { column: "name", order: "asc" } }) });
    if (!r.ok) throw new Error(`list ${prefix}: HTTP ${r.status}`);
    const items = await r.json();
    for (const it of items) {
      const p = prefix ? `${prefix}/${it.name}` : it.name;
      if (it.id === null) out.push(...await list(p));
      else if (it.name !== ".emptyFolderPlaceholder") out.push({ path: p, size: it.metadata?.size ?? 0, type: it.metadata?.mimetype || "application/octet-stream" });
    }
    if (items.length < 1000) return out;
  }
}

const all = await list();
const total = all.reduce((s, f) => s + f.size, 0);
const byTop = {};
for (const f of all) { const k = f.path.split("/")[0]; byTop[k] = (byTop[k] ?? 0) + 1; }
console.log(`${all.length} files, ${(total / 1048576).toFixed(1)} MB:`, JSON.stringify(byTop));
if (process.argv.includes("--list")) process.exit(0);

const c = client(); await c.connect();
for (const s of splitSql(readFileSync("../../supabase/schema8_files.sql", "utf8"))) await c.query(s);
const have = new Map((await c.query("select path, size from files")).rows.map((r) => [r.path, r.size]));
let copied = 0, skipped = 0, failed = 0, bytes = 0;
const todo = all.filter((f) => have.get(f.path) !== f.size || !f.size);
skipped = all.length - todo.length;
for (let i = 0; i < todo.length; i += 8) {                         // 8 downloads at a time
  const got = await Promise.all(todo.slice(i, i + 8).map(async (f) => {
    try {
      const r = await fetch(`${U}/storage/v1/object/${BUCKET}/${f.path.split("/").map(encodeURIComponent).join("/")}`, { headers: H });
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      return { f, buf: Buffer.from(await r.arrayBuffer()) };
    } catch (e) { failed++; console.log(`  failed ${f.path}: ${e.message}`); return null; }
  }));
  for (const g of got.filter(Boolean)) {                         // one database write at a time
    const { f, buf } = g;
    try {
      await c.query(`insert into files (path, content, content_type) values ($1, $2, $3)
        on conflict (path) do update set content = excluded.content, content_type = excluded.content_type, updated_at = now()`, [f.path, buf, f.type]);
      copied++; bytes += buf.length;
    } catch (e) { failed++; console.log(`  failed ${f.path}: ${e.message}`); }
  }
  if ((i / 8) % 25 === 0) console.log(`  ${Math.min(i + 8, todo.length)} / ${todo.length}`);
}
// mirror deletions too (e.g. notifications cleared on the website since the last copy)
const gone = (await c.query("delete from files where not (path = any($1::text[])) returning path", [all.map((f) => f.path)])).rowCount;
if (gone) console.log(`removed ${gone} files that are no longer in Supabase`);
const n = (await c.query("select count(*)::int n, coalesce(sum(size),0)::bigint b from files")).rows[0];
console.log(`copied ${copied} (${(bytes / 1048576).toFixed(1)} MB), already there ${skipped}, failed ${failed}. files table now: ${n.n} files, ${(Number(n.b) / 1048576).toFixed(1)} MB`);
await c.end();
if (failed) process.exitCode = 1;
