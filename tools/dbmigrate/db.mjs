// Connection to the new PostgreSQL. The server has a self-signed certificate: the link is encrypted (TLS) but the
// certificate is not checked against a public authority, as in libpq's sslmode=require.
import pg from "pg";
export function client() {
  const u = new URL(process.env.DATABASE_URL);
  u.searchParams.delete("sslmode");
  return new pg.Client({ connectionString: u.toString(), ssl: { rejectUnauthorized: false } });
}
