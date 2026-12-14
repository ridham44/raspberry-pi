import { HttpException, Injectable } from "@nestjs/common";
import { createClient, SupabaseClient } from "@supabase/supabase-js";
import { env } from "./config";

/** The database client (service-role key, server only). The browser never talks to the database: every read goes
 *  through this API, which filters by the logged-in user's company. */
@Injectable()
export class SupabaseService {
  readonly admin: SupabaseClient = createClient(env.supabaseUrl, env.serviceKey, { auth: { persistSession: false } });
}

/** The error shape the website expects: {"error": "..."} with the given status. */
export function fail(message: string, status = 500): never {
  throw new HttpException({ error: message }, status);
}
