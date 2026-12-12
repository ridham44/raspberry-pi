// Settings and fixed lists shared by every module (ported from web/lib/supabase.ts + web/lib/server.ts).

export const env = {
  supabaseUrl: process.env.SUPABASE_URL || process.env.NEXT_PUBLIC_SUPABASE_URL || "",
  anonKey: process.env.SUPABASE_ANON_KEY || process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY || "",
  serviceKey: process.env.SUPABASE_SERVICE_ROLE_KEY || "",
  adminPin: process.env.ADMIN_PIN || "",
  user: process.env.DASHBOARD_USER || "",                  // Work24's own login (our company's dashboard)
  password: process.env.DASHBOARD_PASSWORD || "",
  superUser: process.env.SUPERADMIN_USER || "",            // the Admin portal (/admin): companies, no camera data
  superPassword: process.env.SUPERADMIN_PASSWORD || "",
  authSecret: process.env.AUTH_SECRET || "",
  cookieSecure: process.env.COOKIE_SECURE?.toLowerCase(),
  appUrl: (process.env.APP_URL || "").replace(/\/+$/, ""),        // website address for e-mails (else taken from the request)
  smtp: {                                                   // e-mail for new logins / password resets; empty host = no e-mail
    host: process.env.SMTP_HOST || "",
    port: Number(process.env.SMTP_PORT || 587),
    secure: (process.env.SMTP_SECURE || "").toLowerCase() === "true" || Number(process.env.SMTP_PORT) === 465,
    user: process.env.SMTP_USER || "",
    pass: process.env.SMTP_PASS || "",
    from: process.env.SMTP_FROM || process.env.SMTP_USER || "",
  },
  port: Number(process.env.API_PORT || process.env.PORT || 4000),
};

/** Cameras on the office NVR. `key` = the gateway's name (snapshots, AI selection); `id` = its Supabase device. */
export const CAMERAS: { key: string; id: string; name: string }[] = [
  { key: "ch01", id: "nvr-ch01", name: "Staircase" },
  { key: "ch02", id: "nvr-ch02", name: "Operation" },
  { key: "ch03", id: "nvr-ch03", name: "Hall 2" },
  { key: "ch04", id: "nvr-ch04", name: "Hall 1" },
  { key: "ch05", id: "nvr-ch05", name: "Main entry" },
  { key: "ch07", id: "nvr-ch07", name: "Conference" },
  { key: "ch08", id: "nvr-ch08", name: "Development" },
  { key: "ch09", id: "nvr-ch09", name: "Kitchen" },
  { key: "ch10", id: "nvr-ch10", name: "Corridor" },
  { key: "ch11", id: "nvr-ch11", name: "Development (view 2)" },
  { key: "picam", id: "work24rspi-picam", name: "Pi camera" },
];
/** The office gateway: serves every camera's snapshot and runs the AI selection. */
export const GATEWAY_DEVICE = "work24rspi-nvr";
export const MAX_AI = 4;
/** Device used by the server-side routes (the website's default camera, as before). */
export const DEVICE = "nvr-ch08";

/** Start of today (India time) as a UTC ISO string. */
export function istDayStartUtc(d = new Date()): string {
  const ist = new Date(d.getTime() + 5.5 * 3600e3);
  ist.setUTCHours(0, 0, 0, 0);
  return new Date(ist.getTime() - 5.5 * 3600e3).toISOString();
}
