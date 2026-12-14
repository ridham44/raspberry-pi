// HTTP(S) GET with HTTP Digest (or Basic) login, for the NVR's snapshot.cgi (self-signed certificate).
// Python used urllib's HTTPDigestAuthHandler; Node has no built-in digest client, so this is a small one.
import * as crypto from "node:crypto";
import * as http from "node:http";
import * as https from "node:https";

const md5 = (s: string) => crypto.createHash("md5").update(s).digest("hex");
const agent = new https.Agent({ rejectUnauthorized: false, keepAlive: true, maxSockets: 2 });

type Challenge = { realm: string; nonce: string; qop?: string; opaque?: string; algorithm?: string };

function parseChallenge(h: string): Challenge | null {
  if (!/^digest/i.test(h)) return null;
  const out: Record<string, string> = {};
  for (const m of h.slice(6).matchAll(/(\w+)=(?:"([^"]*)"|([^,\s]*))/g)) out[m[1].toLowerCase()] = m[2] ?? m[3];
  return out.realm !== undefined && out.nonce ? (out as unknown as Challenge) : null;
}

function get(url: string, headers: Record<string, string>, timeoutMs: number) {
  return new Promise<{ status: number; headers: Record<string, string | string[] | undefined>; body: Buffer }>((resolve, reject) => {
    const plain = url.startsWith("http:");                           // some camera brands answer on plain HTTP
    const req = (plain ? http : https).get(url, { agent: plain ? undefined : agent, headers, timeout: timeoutMs }, (res) => {
      const chunks: Buffer[] = [];
      res.on("data", (c: Buffer) => chunks.push(c));
      res.on("end", () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body: Buffer.concat(chunks) }));
      res.on("error", reject);
    });
    req.on("timeout", () => req.destroy(new Error("timed out")));
    req.on("error", reject);
  });
}

/** One client per camera: remembers the last digest challenge so most requests need a single round trip. */
export class DigestClient {
  private ch: Challenge | null = null;
  private nc = 0;
  constructor(private user: string, private pass: string) {}

  private authHeader(url: string): string | undefined {
    if (!this.ch) return undefined;
    const u = new URL(url), uri = u.pathname + u.search, c = this.ch;
    const ha1 = md5(`${this.user}:${c.realm}:${this.pass}`), ha2 = md5(`GET:${uri}`);
    const qop = c.qop?.split(",").map((s) => s.trim()).includes("auth") ? "auth" : undefined;
    const nc = (++this.nc).toString(16).padStart(8, "0"), cnonce = crypto.randomBytes(8).toString("hex");
    const resp = qop ? md5(`${ha1}:${c.nonce}:${nc}:${cnonce}:${qop}:${ha2}`) : md5(`${ha1}:${c.nonce}:${ha2}`);
    return `Digest username="${this.user}", realm="${c.realm}", nonce="${c.nonce}", uri="${uri}", response="${resp}"`
      + (c.opaque ? `, opaque="${c.opaque}"` : "") + (c.algorithm ? `, algorithm=${c.algorithm}` : "")
      + (qop ? `, qop=${qop}, nc=${nc}, cnonce="${cnonce}"` : "");
  }

  async fetch(url: string, timeoutMs = 8000): Promise<Buffer> {
    for (let attempt = 0; attempt < 2; attempt++) {
      const auth = this.authHeader(url);
      const r = await get(url, auth ? { Authorization: auth } : {}, timeoutMs);
      if (r.status === 200) return r.body;
      if (r.status !== 401) throw new Error(`HTTP Error ${r.status}`);
      const www = ([] as string[]).concat(r.headers["www-authenticate"] ?? []);
      const digest = www.map(parseChallenge).find(Boolean) ?? null;
      if (digest) { this.ch = digest; this.nc = 0; continue; }
      if (www.some((h) => /^basic/i.test(h))) {                 // Basic fallback (as urllib's HTTPBasicAuthHandler)
        const b = await get(url, { Authorization: "Basic " + Buffer.from(`${this.user}:${this.pass}`).toString("base64") }, timeoutMs);
        if (b.status === 200) return b.body;
        throw new Error(`HTTP Error ${b.status}`);
      }
      throw new Error("HTTP Error 401: Unauthorized");
    }
    throw new Error("HTTP Error 401: Unauthorized");
  }
}
