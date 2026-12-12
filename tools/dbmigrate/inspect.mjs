// Read-only look at the new server: version, our rights, extensions, existing tables.
import { client } from "./db.mjs";
const c = client();
await c.connect();
const q = async (s) => (await c.query(s)).rows;
console.log("server:", (await q("select version()"))[0].version.split(",")[0]);
console.log("me:", await q("select current_user, current_database(), (select rolcreaterole from pg_roles where rolname=current_user) createrole, (select rolsuper from pg_roles where rolname=current_user) super"));
console.log("can create in public:", (await q("select has_schema_privilege('public','CREATE') ok"))[0].ok);
console.log("extensions installed:", (await q("select extname from pg_extension")).map((r) => r.extname).join(", "));
console.log("pgcrypto available:", (await q("select count(*)::int n from pg_available_extensions where name='pgcrypto'"))[0].n === 1);
console.log("tables:", (await q("select table_schema||'.'||table_name t from information_schema.tables where table_schema not in ('pg_catalog','information_schema')")).map((r) => r.t).join(", ") || "(none)");
console.log("db size:", (await q("select pg_size_pretty(pg_database_size(current_database())) s"))[0].s);
await c.end();
