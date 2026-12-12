// Admin portal helpers (super-admin only; the API refuses everyone else).

/** A customer company as GET /api/admin/companies returns it. */
export type Company = { id: string; slug: string; name: string; status: "active" | "suspended"; created_at: string;
  users: number; cameras: number; cameras_live: number; pcs: number; pcs_online: number; last_seen: string | null };
/** JSON request to the API; throws the server's error message. */
export async function call(url: string, method = "GET", body?: unknown) {
  const r = await fetch(url, { method, cache: "no-store", ...(body ? { headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) } : {}) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error ?? "Error");
  return j;
}
