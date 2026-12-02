import { createClient } from "@supabase/supabase-js";

// Server-only client with the service role key. Never import this from a client component.
export function adminClient() {
  return createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!, {
    auth: { persistSession: false },
  });
}

export function istDayStartUtc(d = new Date()): string {
  const ist = new Date(d.getTime() + 5.5 * 3600e3);
  ist.setUTCHours(0, 0, 0, 0);
  return new Date(ist.getTime() - 5.5 * 3600e3).toISOString();
}
