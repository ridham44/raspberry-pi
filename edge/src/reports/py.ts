// Python-compatible helpers for the AI reports port (pcedge/ai_reports.py). The website and other tools read what
// this service writes, so numbers, JSON text and files have to come out exactly as the Python version wrote them:
//   * round() is banker's rounding on the exact binary value (round(2.5) = 2, round(0.125, 2) = 0.12)
//   * sum() of floats is Neumaier-compensated (Python 3.12+)
//   * // is floor division, truthiness of [] / {} / "" / 0 is false, Counter.most_common() keeps insertion order on ties
//   * json.dumps writes ", " / ": " separators, floats with ".0", \uXXXX escapes unless ensure_ascii=False
//   * files written in text mode on Windows get CRLF line ends
import * as fs from "node:fs";

/** Python round(x, n): round half to even on the exact value of the double. */
export function pyRound(x: number, n = 0): number {
  if (!Number.isFinite(x)) return x;
  const neg = x < 0;
  const a = Math.abs(x);
  if (a >= 1e21) return x;
  const full = a.toFixed(100);                     // exact decimal expansion (toFixed uses the exact binary value)
  const dot = full.indexOf(".");
  const tail = full.slice(dot + 1 + n);
  let r: number;
  if (/^50*$/.test(tail)) {                        // an exact tie: keep the even last digit
    const kept = n ? full.slice(0, dot + 1 + n) : full.slice(0, dot);
    const last = Number(kept[kept.length - 1]);
    r = last % 2 === 0 ? parseFloat(kept) : parseFloat(a.toFixed(n));   // toFixed rounds ties away from zero
  } else {
    r = parseFloat(a.toFixed(n));
  }
  return neg ? -r : r;
}

/** Python int(x): numbers truncate toward zero, strings must be whole numbers ("12", " +3 ", "1_000"). */
export function pyInt(x: unknown): number {
  if (typeof x === "number") {
    if (!Number.isFinite(x)) throw new Error("cannot convert float NaN or infinity to integer");
    return Math.trunc(x) + 0;
  }
  if (typeof x === "boolean") return x ? 1 : 0;
  if (typeof x === "string") {
    const s = x.trim();
    if (!/^[+-]?\d+(_\d+)*$/.test(s)) throw new Error(`invalid literal for int() with base 10: ${pyRepr(x)}`);
    return Number(s.replace(/_/g, ""));
  }
  throw new Error(`int() argument must be a string, a bytes-like object or a real number, not '${x === null || x === undefined ? "NoneType" : typeof x}'`);
}

/** Python a // b (float_floor_div from CPython, also right for whole numbers). */
export function pyFloorDiv(vx: number, wx: number): number {
  if (wx === 0) throw new Error("division by zero");
  let mod = vx % wx;
  let div = (vx - mod) / wx;
  if (mod && (wx < 0) !== (mod < 0)) { mod += wx; div -= 1; }
  let fd: number;
  if (div) {
    fd = Math.floor(div);
    if (div - fd > 0.5) fd += 1;
  } else fd = 0;
  return fd + 0;
}

/** Python sum() of numbers (3.12+: Neumaier-compensated for floats; exact for whole numbers either way). */
export function pySum(xs: Iterable<number | boolean>): number {
  let f = 0, c = 0;
  for (const v of xs) {
    const x = typeof v === "boolean" ? (v ? 1 : 0) : v;
    const t = f + x;
    if (Math.abs(f) >= Math.abs(x)) c += (f - t) + x;
    else c += (x - t) + f;
    f = t;
  }
  if (c && Number.isFinite(c)) f += c;
  return f;
}

/** Python max()/min() of a non-empty sequence (raises like Python on an empty one). */
export function pyMax(xs: number[]): number {
  if (!xs.length) throw new Error("max() arg is an empty sequence");
  let m = xs[0];
  for (const x of xs) if (x > m) m = x;
  return m;
}
export function pyMin(xs: number[]): number {
  if (!xs.length) throw new Error("min() arg is an empty sequence");
  let m = xs[0];
  for (const x of xs) if (x < m) m = x;
  return m;
}

/** Python truthiness. */
export function pyBool(x: unknown): boolean {
  if (x === null || x === undefined || x === false || x === 0 || x === "" || Number.isNaN(x)) return false;
  if (Array.isArray(x)) return x.length > 0;
  if (x instanceof Map || x instanceof Set) return x.size > 0;
  if (typeof x === "object") return Object.keys(x as object).length > 0;
  return true;
}

/** Python `a or b`. */
export const pyOr = <A, B>(a: A, b: B): A | B => (pyBool(a) ? a : b);

/** Python str() of a simple value. */
export function pyStr(x: unknown): string {
  if (x === null || x === undefined) return "None";
  if (x === true) return "True";
  if (x === false) return "False";
  if (typeof x === "string") return x;
  if (typeof x === "number") return Number.isInteger(x) ? String(x) : pyFloatRepr(x);
  return pyRepr(x);
}

/** Python repr() of simple values (strings, numbers, lists, dicts), for log messages like "AI cameras -> ['ch09']". */
export function pyRepr(x: unknown): string {
  if (x === null || x === undefined) return "None";
  if (x === true) return "True";
  if (x === false) return "False";
  if (typeof x === "number") return Number.isInteger(x) ? String(x) : pyFloatRepr(x);
  if (typeof x === "string") {
    const q = x.includes("'") && !x.includes('"') ? '"' : "'";
    let s = x.replace(/\\/g, "\\\\").replace(/\n/g, "\\n").replace(/\r/g, "\\r").replace(/\t/g, "\\t");
    if (q === "'") s = s.replace(/'/g, "\\'");
    return q + s + q;
  }
  if (Array.isArray(x)) return "[" + x.map(pyRepr).join(", ") + "]";
  if (typeof x === "object") return "{" + Object.entries(x as object).map(([k, v]) => pyRepr(k) + ": " + pyRepr(v)).join(", ") + "}";
  return String(x);
}

/** Python str.strip() / rstrip() (Python's whitespace set: str.isspace()). */
const PYWS = "\\t\\n\\v\\f\\r\\x1c-\\x20\\x85\\xa0\\u1680\\u2000-\\u200a\\u2028\\u2029\\u202f\\u205f\\u3000";
const STRIP_RE = new RegExp(`^[${PYWS}]+|[${PYWS}]+$`, "g");
const RSTRIP_RE = new RegExp(`[${PYWS}]+$`);
export const pyStrip = (s: string) => s.replace(STRIP_RE, "");
export const pyRstrip = (s: string) => s.replace(RSTRIP_RE, "");

/** Python `x in container` for lists, strings and dicts (TypeError on None like Python). */
export function pyIn(x: unknown, c: unknown): boolean {
  if (Array.isArray(c)) return c.some((y) => y === x);
  if (typeof c === "string") return typeof x === "string" && c.includes(x);
  if (c instanceof Set || c instanceof Map) return c.has(x);
  if (c && typeof c === "object") return Object.prototype.hasOwnProperty.call(c, String(x));
  throw new Error(`argument of type '${c === null || c === undefined ? "NoneType" : typeof c}' is not iterable`);
}

/** Python str.capitalize(). */
export const pyCapitalize = (s: string) => (s ? s[0].toUpperCase() + s.slice(1).toLowerCase() : s);

/** Python float repr (shortest round-trip digits; exponent below 1e-4 and from 1e16). */
export function pyFloatRepr(x: number): string {
  if (Number.isNaN(x)) return "NaN";
  if (!Number.isFinite(x)) return x > 0 ? "Infinity" : "-Infinity";
  if (x === 0) return Object.is(x, -0) ? "-0.0" : "0.0";
  const [m, e] = x.toExponential().split("e");
  const exp = Number(e);
  const sign = m.startsWith("-") ? "-" : "";
  const digits = m.replace("-", "").replace(".", "");
  if (exp >= -4 && exp < 16) {
    if (exp >= 0) {
      const ip = digits.slice(0, exp + 1).padEnd(exp + 1, "0");
      return sign + ip + "." + (digits.slice(exp + 1) || "0");
    }
    return sign + "0." + "0".repeat(-exp - 1) + digits;
  }
  const mant = digits.length > 1 ? digits[0] + "." + digits.slice(1) : digits;
  return sign + mant + "e" + (exp < 0 ? "-" : "+") + String(Math.abs(exp)).padStart(2, "0");
}

/** collections.Counter: insertion-ordered counts; most_common() sorts stably by count (ties keep first-seen order). */
export class Counter<K> extends Map<K, number> {
  constructor(items?: Iterable<K>) {
    super();
    if (items) for (const k of items) this.add(k);
  }
  of(k: K): number { return this.get(k) ?? 0; }
  add(k: K, v = 1) { this.set(k, this.of(k) + v); return this; }
  mostCommon(n?: number): [K, number][] {
    const e = [...this.entries()].sort((a, b) => b[1] - a[1]);
    return n === undefined ? e : e.slice(0, n);
  }
  total(): number { return pySum(this.values()); }
}

/** Map.get with a default inserted on first use (collections.defaultdict). */
export function getOr<K, V>(m: Map<K, V>, k: K, mk: () => V): V {
  let v = m.get(k);
  if (v === undefined) { v = mk(); m.set(k, v); }
  return v;
}

/** Numeric ascending sort (Python sorted() of numbers). */
export const numSort = (xs: number[]) => [...xs].sort((a, b) => a - b);
/** String sort by code point (Python sorted() of str). */
export function strSort<T extends string>(xs: Iterable<T>): T[] {
  return [...xs].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
}
export const cmp = (a: any, b: any): number => (a < b ? -1 : a > b ? 1 : 0);

// ------------------------------------------------------------------ json.dumps
export type Path = (string | number)[];
export type DumpOpts = { indent?: number; ensureAscii?: boolean; floats?: (path: Path) => boolean };

const escAscii = (s: string) => s.replace(/[\u007f-￿]/g, (c) => "\\u" + c.charCodeAt(0).toString(16).padStart(4, "0"));

/** Python json.dumps(obj, indent=?, ensure_ascii=?). `floats` says which whole numbers Python held as floats
 *  (JavaScript cannot tell 5.0 from 5), so they are written "5.0" like Python. undefined values are left out. */
export function pyDumps(v: unknown, opts: DumpOpts = {}): string {
  const ea = opts.ensureAscii ?? true;
  const ind = opts.indent;
  const str = (s: string) => (ea ? escAscii(JSON.stringify(s)) : JSON.stringify(s));
  const path: Path = [];
  const enc = (x: unknown, level: number): string => {
    if (x === null || x === undefined) return "null";
    if (x === true) return "true";
    if (x === false) return "false";
    if (typeof x === "number") {
      if (!Number.isFinite(x) || !Number.isInteger(x) || (opts.floats && opts.floats(path))) return pyFloatRepr(x);
      return String(x + 0);
    }
    if (typeof x === "string") return str(x);
    const nl = ind === undefined ? "" : "\n" + " ".repeat(ind * (level + 1));
    const end = ind === undefined ? "" : "\n" + " ".repeat(ind * level);
    const sep = ind === undefined ? ", " : ",";
    if (Array.isArray(x)) {
      if (!x.length) return "[]";
      const parts = x.map((y, i) => { path.push(i); const r = enc(y, level + 1); path.pop(); return r; });
      return "[" + nl + parts.join(sep + nl) + end + "]";
    }
    if (typeof x === "object") {
      const ent = Object.entries(x as object).filter(([, y]) => y !== undefined);
      if (!ent.length) return "{}";
      const parts = ent.map(([k, y]) => { path.push(k); const r = str(k) + ": " + enc(y, level + 1); path.pop(); return r; });
      return "{" + nl + parts.join(sep + nl) + end + "}";
    }
    return str(String(x));
  };
  return enc(v, 0);
}

// Which numbers in the report data are Python floats (round(x, 1), pct(), float(temp)...), by key.
const PCT_DICTS = new Set(["posture_pct", "activity_pct", "kitchen_tasks_pct_of_people_seen", "objects_avg",
  "items_seen_pct_of_time", "states_pct", "group_size_pct_of_sitting_time"]);
const FLOAT_KEYS = new Set(["minutes_observed", "avg_fps", "fps", "people_avg", "room_occupied_pct", "talking_pct",
  "moments_2plus_standing_pct", "avg_people", "standing_pct", "temp_c", "temp_c_avg", "temp_c_min", "temp_c_max",
  "food_on_table_pct", "seated_avg", "eating_people_avg", "meal_minutes_median", "computer_work_pct", "conversation_pct"]);

export function reportFloats(path: Path): boolean {
  const last = path[path.length - 1];
  if (typeof last !== "string") return false;
  const parent = path[path.length - 2];
  if (path.includes("per_person_today")) return true;               // person_table(): every number is round(x, 1)
  if (typeof parent === "string" && PCT_DICTS.has(parent)) return true;
  if (parent === "sitting_minutes") return true;                     // median / shortest / longest
  if (last === "talking_pct" && parent === "liveliest_conversation") return false;   // round(100 * x): an int
  return FLOAT_KEYS.has(last);
}

/** json.dumps for this service's data (report stats, samples, today/days). */
export const dumps = (v: unknown, opts: Omit<DumpOpts, "floats"> = {}) => pyDumps(v, { ...opts, floats: reportFloats });

// ------------------------------------------------------------------ files like Python's text mode
const NL = process.platform === "win32" ? "\r\n" : "\n";
const toNative = (s: string) => (NL === "\n" ? s : s.replace(/\n/g, NL));

/** Path.write_text(s, encoding="utf-8"): newlines become CRLF on Windows. */
export function writeText(file: string, s: string) {
  fs.writeFileSync(file, toNative(s), "utf-8");
}
/** open(file, "a", encoding="utf-8").write(s). */
export function appendText(file: string, s: string) {
  fs.appendFileSync(file, toNative(s), "utf-8");
}
/** Path.read_text(): universal newlines. */
export function readText(file: string): string {
  return fs.readFileSync(file, "utf-8").replace(/\r\n?/g, "\n");
}
/** str.splitlines() for text without the rarer Unicode line breaks. */
export const splitLines = (s: string) => {
  const out = s.split(/\r\n|[\n\r\v\f\x1c\x1d\x1e\x85\u2028\u2029]/);
  if (out.length && out[out.length - 1] === "") out.pop();
  return out;
};

// ------------------------------------------------------------------ csv.DictReader (excel dialect)
/** csv.DictReader over a file opened with encoding="utf-8", errors="ignore" (no newline=""). */
export function readCsvDicts(file: string): Record<string, string | null>[] {
  const text = fs.readFileSync(file).toString("utf-8").replace(/�/g, "").replace(/\r\n?/g, "\n");
  const rows: string[][] = [];
  let row: string[] = [], field = "", inQ = false, quotedField = false, i = 0, rowStarted = false;
  const endField = () => { row.push(field); field = ""; quotedField = false; };
  while (i < text.length) {
    const c = text[i];
    if (inQ) {
      if (c === '"') {
        if (text[i + 1] === '"') { field += '"'; i += 2; continue; }
        inQ = false; i++; continue;
      }
      field += c; i++; continue;
    }
    if (c === '"' && field === "" && !quotedField) { inQ = true; quotedField = true; rowStarted = true; i++; continue; }
    if (c === ",") { endField(); rowStarted = true; i++; continue; }
    if (c === "\n") {
      if (rowStarted || field !== "") endField();
      rows.push(row); row = []; rowStarted = false; i++; continue;
    }
    field += c; rowStarted = true; i++;
  }
  if (rowStarted || field !== "" || inQ) { endField(); rows.push(row); }
  if (!rows.length) return [];
  const names = rows[0];
  const out: Record<string, string | null>[] = [];
  for (const r of rows.slice(1)) {
    if (!r.length) continue;                                  // DictReader skips blank lines
    const d: Record<string, string | null> = {};
    names.forEach((k, j) => { d[k] = j < r.length ? r[j] : null; });
    out.push(d);
  }
  return out;
}
