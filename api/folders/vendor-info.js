/**
 * Cloud App Directory — vendor information for folders (shared, dependency-free)
 * -----------------------------------------------------------------------------
 * The directory's folders are vendors (Adobe, Microsoft…). Their company facts and security
 * assessment live in the imported `vendor_information` table, which has no link to the folders
 * table, so a folder finds its row by name: "GitHub" matches the row named "github.com", and a
 * vendor whose name differs but whose website is the folder's name.com matches too.
 *
 * The table holds requestor emails, costs and risk findings, so only admins get every column.
 * Everyone else gets the company facts an end user would want before asking for an app.
 *
 * Node 18+ (global fetch). No dependencies.
 */
const { query, DATASET } = require("../bigquery/bq-core");

// What an end user sees on a vendor's card. Everything else in the row is admin-only.
const PUBLIC_FIELDS = ["vendor_name", "vendor_website", "company_hq", "company_mission", "assessment_status", "sso_capability"];

// "github.com", "GitHub", "www.GitHub.com/" → "github"
const key = s => String(s || "").trim().toLowerCase()
  .replace(/^https?:\/\//, "").replace(/^www\./, "").replace(/\/.*$/, "")
  .replace(/\.(com|io|net|org|co|ai|app)$/, "").replace(/[^a-z0-9]/g, "");

async function listVendorInfo() {
  const { rows } = await query(`SELECT * FROM \`${DATASET}.vendor_information\``);
  return rows || [];
}

// Newest first, for a vendor imported twice (Thomson Reuters).
const updated = r => String(r.last_updated || "") + String(r.timestamp || "");
const newest = list => list.sort((a, b) => updated(b).localeCompare(updated(a)))[0] || null;

/** The vendor_information row for a folder name, or null. A name match beats a website match. */
function matchVendor(name, rows) {
  const k = key(name);
  if (!k) return null;
  return newest(rows.filter(r => key(r.vendor_name) === k)) || newest(rows.filter(r => key(r.vendor_website) === k));
}

/** Drop empty columns and, for non-admins, everything but the public facts. */
function shapeVendor(row, admin) {
  if (!row) return null;
  const out = {};
  for (const [k, v] of Object.entries(row)) {
    if (v === null || v === undefined || v === "" || /^not provided$/i.test(String(v).trim())) continue;
    if (!admin && !PUBLIC_FIELDS.includes(k)) continue;
    out[k] = v;
  }
  return out;
}

// ── Writes ───────────────────────────────────────────────────────────────────
// Admins edit every column but the key, the name the folder matches on, and the import timestamp.
const LOCKED = new Set(["vendor_id", "vendor_name", "timestamp"]);
let columnTypes = null;   // column → BigQuery type, read once from INFORMATION_SCHEMA
async function columns() {
  if (!columnTypes) {
    const { rows } = await query(`SELECT column_name, data_type FROM \`${DATASET}.INFORMATION_SCHEMA.COLUMNS\` WHERE table_name = 'vendor_information'`);
    columnTypes = Object.fromEntries(rows.map(r => [r.column_name, r.data_type]));
  }
  return columnTypes;
}

class VendorInfoError extends Error {
  constructor(message) { super(message); this.name = "ValidationError"; }
}

// A form value → the column's type. Blank clears the column.
function cast(col, type, raw) {
  const v = raw === null || raw === undefined ? "" : String(raw).trim();
  if (!v) return null;
  if (type === "INT64" || type === "NUMERIC") {
    const n = Number(v.replace(/[$,]/g, ""));
    if (!Number.isFinite(n) || (type === "INT64" && !Number.isInteger(n))) throw new VendorInfoError(`${col} must be a ${type === "INT64" ? "whole number" : "number"}`);
    return String(n);
  }
  if (type === "DATE" && !/^\d{4}-\d{2}-\d{2}$/.test(v)) throw new VendorInfoError(`${col} must be a date (YYYY-MM-DD)`);
  return v.slice(0, 5000);
}

/**
 * Save edits to the vendor_information row a folder matches, or add a row named after the folder
 * when none matches. `fields` holds only the columns the admin changed. Returns a summary of the
 * changes for the activity log ("" when nothing changed).
 */
async function saveVendorInfo(folderName, fields) {
  const types = await columns();
  const rows = await listVendorInfo();
  const row = matchVendor(folderName, rows);
  const sets = {};
  for (const [col, raw] of Object.entries(fields || {})) {
    if (LOCKED.has(col) || !types[col]) throw new VendorInfoError(`${col} can't be edited`);
    const value = cast(col, types[col], raw);
    const before = row && row[col] !== null && row[col] !== undefined ? String(row[col]) : null;
    if (value !== before) sets[col] = value;
  }
  const cols = Object.keys(sets);
  if (!cols.length) return "";
  const params = Object.fromEntries(cols.map(c => [c, { type: types[c], value: sets[c] }]));
  if (row) {
    params.vendor_id = { type: "INT64", value: row.vendor_id };
    await query(`UPDATE \`${DATASET}.vendor_information\` SET ${cols.map(c => `${c} = @${c}`).join(", ")} WHERE vendor_id = @vendor_id`, params);
  } else {
    params.vendor_name = { type: "STRING", value: folderName };
    await query(`INSERT INTO \`${DATASET}.vendor_information\` (vendor_id, vendor_name, ${cols.join(", ")})
      SELECT COALESCE(MAX(vendor_id), 0) + 1, @vendor_name, ${cols.map(c => `@${c}`).join(", ")} FROM \`${DATASET}.vendor_information\``, params);
  }
  const summary = cols.map(c => `${c}: ${row && row[c] != null ? row[c] : "(empty)"} → ${sets[c] == null ? "(empty)" : sets[c]}`);
  return (row ? "Vendor info " : "Vendor info added\n") + summary.join("\n");
}

module.exports = { listVendorInfo, matchVendor, shapeVendor, saveVendorInfo };
