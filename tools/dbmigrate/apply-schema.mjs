// Create the NetraIQ tables, views and functions on the new PostgreSQL from supabase/schema*.sql, in order,
// leaving out what only exists on Supabase. Every left-out statement is printed. One transaction: all or nothing.
// Usage: node --env-file=../../.env apply-schema.mjs [--dry]
import { readFileSync, readdirSync } from "node:fs";
import { client } from "./db.mjs";
import { splitSql } from "./sqlsplit.mjs";

const DIR = "../../supabase";
const files = readdirSync(DIR).filter((f) => /^schema\d*(_.*)?\.sql$/.test(f))
  .sort((a, b) => (Number(a.match(/^schema(\d*)/)[1] || 1)) - (Number(b.match(/^schema(\d*)/)[1] || 1)));
const body = (s) => s.replace(/--[^\n]*/g, "").replace(/\s+/g, " ").trim();
/** Why a statement is left out, or null to run it. */
function skip(s) {
  const b = body(s).toLowerCase();
  if (/^(grant|revoke)\b/.test(b) && /\b(anon|authenticated|service_role)\b/.test(b)) return "Supabase access role";
  if (/^(create|drop) policy\b/.test(b)) return "Supabase row policy (public key)";
  if (/enable row level security/.test(b)) return "row security (only the server connects now)";
  if (/supabase_realtime/.test(b)) return "Supabase realtime";
  if (/^select\b/.test(b)) return "check query";
  if (/^insert into devices\b/.test(b)) return "sample device (real devices are copied)";
  return null;
}
const dry = process.argv.includes("--dry");
const c = client(); await c.connect();
let ran = 0, skipped = 0;
try {
  await c.query("begin");
  for (const f of files) {
    for (const s of splitSql(readFileSync(`${DIR}/${f}`, "utf8"))) {
      const why = skip(s);
      if (why) { skipped++; console.log(`  skip [${f}] ${why}: ${body(s).slice(0, 90)}`); continue; }
      if (!dry) {
        try { await c.query(s); } catch (e) { console.error(`\nFAILED in ${f}:\n${s.slice(0, 400)}\n-> ${e.message}`); throw e; }
      }
      ran++;
    }
    console.log(`${f}: done`);
  }
  await c.query(dry ? "rollback" : "commit");
  console.log(`\n${dry ? "DRY RUN, nothing changed. Would run" : "Ran"} ${ran} statements, left out ${skipped}.`);
} catch (e) { await c.query("rollback").catch(() => {}); console.error("Rolled back, nothing was changed."); process.exitCode = 1; }
await c.end();
