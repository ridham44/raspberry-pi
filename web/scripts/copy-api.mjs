// Copies the compiled API (../api/dist) into server-api/ so the Vercel deploy of this folder includes it.
import fs from "node:fs";
import path from "node:path";
const src = path.resolve(import.meta.dirname, "../../api/dist"), dst = path.resolve(import.meta.dirname, "../server-api");
if (!fs.existsSync(path.join(src, "app.factory.js"))) { console.error("Build the API first: cd ../api && npm run build"); process.exit(1); }
fs.rmSync(dst, { recursive: true, force: true });
fs.cpSync(src, dst, { recursive: true, filter: (f) => !f.endsWith(".map") && !f.endsWith(".d.ts") && !f.endsWith("tsbuildinfo") });
console.log("API copied to server-api/");
