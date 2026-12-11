import { HttpException, Injectable } from "@nestjs/common";
import { createClient, SupabaseClient } from "@supabase/supabase-js";
import { env } from "./config";

/** Two Supabase clients: `anon` (read-only via row-level security) and `admin` (service-role key, server only). */
@Injectable()
export class SupabaseService {
  readonly anon: SupabaseClient = createClient(env.supabaseUrl, env.anonKey, { auth: { persistSession: false } });
  readonly admin: SupabaseClient = createClient(env.supabaseUrl, env.serviceKey, { auth: { persistSession: false } });
}

/** The error shape the website expects: {"error": "..."} with the given status. */
export function fail(message: string, status = 500): never {
  throw new HttpException({ error: message }, status);
}
