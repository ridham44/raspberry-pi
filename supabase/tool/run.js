const { Client } = require("pg");
const fs = require("fs");
const ref = "srpsjmimecacfzmexfyd";
const pw = process.env.PGPW;
const targets = [
  { host: `db.${ref}.supabase.co`, port: 5432, user: "postgres" },
  ...["ap-south-1","ap-southeast-1","us-east-1","eu-central-1","us-west-1","eu-west-1","ap-northeast-1","ap-southeast-2"].flatMap(r =>
    [0,1].map(n => ({ host: `aws-${n}-${r}.pooler.supabase.com`, port: 5432, user: `postgres.${ref}` }))),
];
(async () => {
  for (const t of targets) {
    const c = new Client({ ...t, password: pw, database: "postgres", ssl: { rejectUnauthorized: false }, connectionTimeoutMillis: 7000 });
    try {
      await c.connect();
      console.log("connected", t.host);
      const r = await c.query(fs.readFileSync(process.argv[2], "utf8"));
      const last = Array.isArray(r) ? r[r.length - 1] : r;
      console.log(JSON.stringify(last.rows));
      fs.writeFileSync("conn.json", JSON.stringify(t));
      await c.end(); return;
    } catch (e) { console.log("fail", t.host, e.message.slice(0, 120)); try { await c.end(); } catch {} }
  }
  process.exit(1);
})();
