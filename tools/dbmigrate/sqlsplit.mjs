// Split a SQL file into statements: ";" ends a statement except inside '...' strings, "..." names,
// -- / /* */ comments and $tag$ ... $tag$ bodies.
export function splitSql(sql) {
  const out = []; let cur = "", i = 0;
  while (i < sql.length) {
    const ch = sql[i], two = sql.slice(i, i + 2);
    if (two === "--") { const e = sql.indexOf("\n", i); const j = e < 0 ? sql.length : e; cur += sql.slice(i, j); i = j; continue; }
    if (two === "/*") { const j = sql.indexOf("*/", i + 2) + 2; cur += sql.slice(i, j); i = j; continue; }
    if (ch === "'" || ch === '"') { let j = i + 1; while (j < sql.length) { if (sql[j] === ch) { if (sql[j + 1] === ch) { j += 2; continue; } break; } j++; } cur += sql.slice(i, j + 1); i = j + 1; continue; }
    if (ch === "$") { const m = /^\$[A-Za-z_]*\$/.exec(sql.slice(i)); if (m) { const j = sql.indexOf(m[0], i + m[0].length) + m[0].length; cur += sql.slice(i, j); i = j; continue; } }
    if (ch === ";") { if (cur.trim()) out.push(cur.trim()); cur = ""; i++; continue; }
    cur += ch; i++;
  }
  if (cur.replace(/--[^\n]*/g, "").trim()) out.push(cur.trim());
  return out;
}
