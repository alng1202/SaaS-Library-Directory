/**
 * Tiny .env.local loader (zero dependencies).
 * ------------------------------------------
 * Reads KEY=VALUE lines from `.env.local` in the project root and sets process.env for any
 * key that isn't already set (so a real env var / inline `KEY=… node server.js` still wins).
 *
 * Local-dev convenience only — put your secrets here instead of a long launch command:
 *   GOOGLE_SA_KEY_FILE, GOOGLE_SA_SUBJECT, ADMIN_GROUPS, ...
 * See .env.local.example. NEVER commit .env.local — it's gitignored.
 *
 * Required BEFORE anything else in server.js so modules that read env at load time
 * (e.g. groups-core's ADMIN_GROUPS) see the values.
 */
const fs = require("fs");
const path = require("path");

try {
  const text = fs.readFileSync(path.join(__dirname, ".env.local"), "utf8");
  let n = 0;
  for (let line of text.split(/\r?\n/)) {
    line = line.trim();
    if (!line || line.startsWith("#")) continue;          // skip blanks + comments
    const eq = line.indexOf("=");
    if (eq === -1) continue;
    const key = line.slice(0, eq).trim();
    let val = line.slice(eq + 1).trim();
    // strip one layer of surrounding quotes, if present
    if (val.length >= 2 && ((val[0] === '"' && val.endsWith('"')) || (val[0] === "'" && val.endsWith("'")))) {
      val = val.slice(1, -1);
    }
    if (key && !(key in process.env)) { process.env[key] = val; n++; }
  }
  if (n) console.log(`Loaded ${n} setting(s) from .env.local`);
} catch (e) {
  if (e.code !== "ENOENT") console.error(".env.local load error:", e.message);  // missing file is fine
}
