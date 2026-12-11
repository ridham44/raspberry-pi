// India time helpers (the office runs on IST, UTC+5:30, no daylight saving). Python used datetime with an IST
// timezone; here timestamps are seconds (float) like Python's time.time(), and these helpers format them in IST.

export const IST_OFFSET_S = 5.5 * 3600;

/** Seconds since 1970 (like time.time()). */
export const now = () => Date.now() / 1000;

/** Parts of a timestamp in IST. */
export function ist(t: number) {
  const d = new Date((t + IST_OFFSET_S) * 1000);
  return {
    year: d.getUTCFullYear(), month: d.getUTCMonth() + 1, day: d.getUTCDate(),
    hour: d.getUTCHours(), minute: d.getUTCMinutes(), second: d.getUTCSeconds(),
    weekday: (d.getUTCDay() + 6) % 7, // Monday = 0 like Python
  };
}

const p2 = (n: number) => String(n).padStart(2, "0");

/** strftime-like formatting in IST for the codes used in this project: %Y %m %d %H %M %S %b %a %A %B %y */
export function fmt(t: number, f: string): string {
  const x = ist(t);
  const mon = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"][x.month - 1];
  const monL = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"][x.month - 1];
  const day = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"][x.weekday];
  const dayL = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"][x.weekday];
  return f.replace(/%[YmdHMSbaABy%]/g, (c) => ({
    "%Y": String(x.year), "%m": p2(x.month), "%d": p2(x.day), "%H": p2(x.hour), "%M": p2(x.minute), "%S": p2(x.second),
    "%b": mon, "%B": monL, "%a": day, "%A": dayL, "%y": p2(x.year % 100), "%%": "%",
  } as Record<string, string>)[c]);
}

/** IST date string YYYY-MM-DD. */
export const istDate = (t: number) => fmt(t, "%Y-%m-%d");

/** Timestamp of an IST wall-clock time. month 1-12. */
export function istTs(year: number, month: number, day: number, hour = 0, minute = 0, second = 0): number {
  return Date.UTC(year, month - 1, day, hour, minute, second) / 1000 - IST_OFFSET_S;
}

/** Start of the IST day containing t. */
export function istDayStart(t: number): number {
  const x = ist(t);
  return istTs(x.year, x.month, x.day);
}

/** ISO 8601 in IST like Python isoformat(timespec="seconds"|"minutes"): 2026-12-09T14:20:00+05:30 */
export function isoIst(t: number, spec: "seconds" | "minutes" = "seconds"): string {
  return fmt(t, spec === "seconds" ? "%Y-%m-%dT%H:%M:%S" : "%Y-%m-%dT%H:%M") + "+05:30";
}

/** Parse "2026-12-09T14:22:57" (naive = IST, as written by the camera monitors) or ISO with offset -> seconds. */
export function parseIstIso(s: string): number {
  if (/[zZ]|[+-]\d\d:?\d\d$/.test(s)) return Date.parse(s) / 1000;
  const m = s.match(/^(\d{4})-(\d\d)-(\d\d)[T ](\d\d):(\d\d)(?::(\d\d)(?:\.\d+)?)?$/);
  if (!m) return NaN;
  return istTs(+m[1], +m[2], +m[3], +m[4], +m[5], +(m[6] ?? 0));
}
