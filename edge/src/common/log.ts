// Small file logger in the same format as the Python services ("2026-12-11 10:53:40,954 INFO name: message"),
// each part writing to the log file it always used, plus the console.
import * as fs from "node:fs";
import * as path from "node:path";

function stamp(): string {
  const d = new Date();
  const p = (n: number, w = 2) => String(n).padStart(w, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())},${p(d.getMilliseconds(), 3)}`;
}

export type Log = {
  info: (msg: string) => void;
  warn: (msg: string) => void;
  error: (msg: string) => void;
};

/** Logger `name` appending to `file` (rotated to <file>.prev when over maxBytes). */
export function fileLog(name: string, file?: string, maxBytes = 5_000_000): Log {
  if (file) fs.mkdirSync(path.dirname(file), { recursive: true });
  const write = (level: string, msg: string) => {
    const line = `${stamp()} ${level} ${name}: ${msg}`;
    if (level === "INFO") console.log(line); else console.warn(line);
    if (!file) return;
    try {
      if (fs.existsSync(file) && fs.statSync(file).size > maxBytes) fs.renameSync(file, file.replace(/(\.log)?$/, ".prev.log"));
      fs.appendFileSync(file, line + "\n", "utf-8");
    } catch { /* logging must never stop the service */ }
  };
  return { info: (m) => write("INFO", m), warn: (m) => write("WARNING", m), error: (m) => write("ERROR", m) };
}

export const errText = (e: unknown, n = 200) => String((e as Error)?.message ?? e).slice(0, n);
export const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
