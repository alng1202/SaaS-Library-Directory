/**
 * Cloud App Directory — Apps data access (shared, dependency-free)
 * --------------------------------------------------------------------
 * One place for read/create/delete + field gating, backed by BigQuery (saas_directory.apps,
 * saas_directory.v_apps — see bigquery/schema.sql). Reads go through the v_apps VIEW so
 * "Stale InfoSec Review" is always present, exactly reproducing the legacy computed-field-on-read
 * behavior the app was built against (a computed field's current value showing up on every
 * read). Writes go to the base `apps` table — that column doesn't exist there, only on the view,
 * so it must never be sent in an INSERT/UPDATE.
 *
 *   GOOGLE_CLOUD_PROJECT, GOOGLE_SA_KEY_FILE / GOOGLE_SA_KEY — see api/bigquery/bq-core.js
 *
 * Node 18+ (global fetch). No dependencies.
 */

const { entityMap, nameToId } = require("../entities/entities-core");
const {
  DEFAULT_LICENSE_RECLAMATION_POLICY,
  RECLAMATION_POLICY_FIELD
} = require("../policies/license-reclamation");
const { query, generateId, DATASET } = require("../bigquery/bq-core");
const { TABLES } = require("../bigquery/field-maps");

const CFG = TABLES.apps;
const TABLE = `\`${DATASET}.apps\``;
const VIEW = `\`${DATASET}.v_apps\``;

// Fields only admins (privileged users) may see; stripped server-side for everyone else.
// Archived entity tags are admin-only: end users see just the live ones.
// Pricing is admin-only for now, until it's ready to show end users. Contract Pricing is what
// Northwind actually pays, so it stays admin-only for good.
// Helpdesk Provisioning is admin-only by decision (2026-10-27): the "Ask Helpdesk" label shows in the admin view only.
// Contract Status (unavailable / available / subscription) and a subscription's plan and seats are
// admin-only like the contract itself.
const RESTRICTED_FIELDS = ["Last Reviewed by InfoSec", "Stale InfoSec Review", "Ticket", "Admin Notes", "Entity Archived", "Pricing", "Contract Pricing", "Helpdesk Provisioning", "Contract Status", "Subscription Plan", "Subscription Seats"];

// Applied to NEW apps only. updateRecord deliberately does not call withDefaultReclamationPolicy:
// once an admin edits this field (including after adopting wording from a newer policy PDF), their
// value is authoritative and must not be replaced by the default.
function withDefaultReclamationPolicy(fields) {
  const out = { ...(fields || {}) };
  if (!String(out[RECLAMATION_POLICY_FIELD] || "").trim()) {
    out[RECLAMATION_POLICY_FIELD] = DEFAULT_LICENSE_RECLAMATION_POLICY;
  }
  return out;
}

// ── Row <-> wire-field mapping ────────────────────────────────────────────────
// "Stale InfoSec Review" is deliberately NOT in CFG.fields (field-maps.js) — it's a v_apps-only
// computed column, not a real column on the base `apps` table, and must never appear in a
// write. Handled here, one level up from the shared map, instead.

function rowToFields(row) {
  const out = {};
  for (const [legacyField, bqCol] of Object.entries(CFG.fields)) {
    const v = row[bqCol];
    if (CFG.arrayCols.includes(bqCol)) {
      if (Array.isArray(v) && v.length) out[legacyField] = v;
    } else if (CFG.boolCols.includes(bqCol)) {
      if (v === true) out[legacyField] = true;
    } else if (v !== null && v !== undefined && v !== "") {
      out[legacyField] = v;
    }
  }
  if (row.stale_infosec_review !== null && row.stale_infosec_review !== undefined) {
    out["Stale InfoSec Review"] = row.stale_infosec_review;
  }
  return out;
}

// Free trials are never kept in Pricing, hand-entered or scraped (withoutFreeTrials in pricing-core.js).
function pricingWithoutTrials(raw) {
  if (typeof raw !== "string" || !raw) return raw;
  let pricing;
  try { pricing = JSON.parse(raw); } catch (e) { return raw; }
  return JSON.stringify(require("../scrape/pricing-core").withoutFreeTrials(pricing));
}

function fieldsToRow(fields) {
  const row = {};
  for (const [legacyField, bqCol] of Object.entries(CFG.fields)) {
    if (!(legacyField in (fields || {}))) continue;
    const raw = legacyField === "Pricing" ? pricingWithoutTrials(fields[legacyField]) : fields[legacyField];
    if (CFG.arrayCols.includes(bqCol)) row[bqCol] = Array.isArray(raw) ? raw : (raw == null ? [] : [raw]);
    else if (CFG.boolCols.includes(bqCol)) row[bqCol] = raw === true;
    else row[bqCol] = raw === undefined ? null : raw;
  }
  return row;
}

// ── Reads (via v_apps, so Stale InfoSec Review is always present) ──────────────

// Short-TTL cache, mirroring entities-core.js's entityMap() pattern: every /api/apps request
// needs the full list (for name matching or the directory itself), and it changes rarely.
// Invalidated on every write in this module so a create/edit/delete is visible immediately.
let cache = { at: 0, list: null };
const CACHE_MS = 30000;
const invalidateCache = () => { cache = { at: 0, list: null }; };

async function listRecords({ fresh = false } = {}) {
  if (!fresh && cache.list && Date.now() - cache.at < CACHE_MS) return cache.list;
  const { rows } = await query(`SELECT * FROM ${VIEW}`);
  const records = rows.map(r => ({ id: r.record_id, fields: rowToFields(r) }));
  cache = { at: Date.now(), list: records };
  return records;
}

async function getRecord(id) {
  const { rows } = await query(`SELECT * FROM ${VIEW} WHERE record_id = @id`, { id: { type: "STRING", value: id } });
  if (!rows.length) throw new Error(`BigQuery: app "${id}" not found`);
  return { id: rows[0].record_id, fields: rowToFields(rows[0]) };
}

/**
 * NAME MATCHING, and why it is shaped like this.
 *
 * People do not type what the directory calls things. They ask for Claude, not Anthropic; Photoshop,
 * not Adobe; Excel, not Office 365. An unmatched name is not a harmless miss either — /request-license
 * tells them to run /new-app, which starts a second security assessment on software already carried.
 *
 * Squashing — lowercase and drop spaces, on both sides — costs nothing, needs no data, and is
 * verified collision-free across the current names. It cannot fold accents, but nothing further is
 * layered on top of it: the live Apps table has no Aliases column (confirmed against the schema
 * before this table moved to BigQuery), so name-only squash matching is the actual, current
 * behavior, not a fallback from something richer.
 *
 * Matching runs in memory over the cached apps list rather than as a query, since the table is
 * only ~271 rows — fewer round trips than the formula-query approach this replaced, and the
 * result is cached the same short 30s window as any other read here.
 */
const squash = s => String(s == null ? "" : s).trim().toLowerCase().replace(/ /g, "");

// Look up one app by name. Used by the license workflow to check a requested app exists.
async function findByName(name) {
  const needle = squash(name);
  if (!needle) return null;
  const records = await listRecords();
  return records.find(r => squash(r.fields["App Name"]) === needle) || null;
}

/**
 * Exact and near matches for an app name.
 *
 * Backs the new-app request pre-check (/api/apps/request-check), which has to decide whether the
 * directory already carries the app before sending someone off to file a request for it. A near
 * miss is worth showing: someone who doesn't know the directory has an app is unlikely to guess
 * what the entry is called, and that's the whole point of the pre-check.
 */
async function searchByName(name, { limit = 5 } = {}) {
  const needle = squash(name);
  if (!needle) return { exact: null, partial: [] };
  const records = await listRecords();
  const exact = records.find(r => squash(r.fields["App Name"]) === needle) || null;
  const partial = [];
  for (const r of records) {
    if (exact && r.id === exact.id) continue;
    if (partial.length >= limit) continue;
    // Substring test, so "figma" also turns up "FigJam by Figma" — mirrors the original
    // FIND()>0 formula behavior from before this table moved to BigQuery.
    if (squash(r.fields["App Name"]).includes(needle)) partial.push(r);
  }
  return { exact, partial };
}

// ── Writes ───────────────────────────────────────────────────────────────────
async function createRecord(fields) {
  const row = fieldsToRow(withDefaultReclamationPolicy(fields));
  const id = generateId();
  const cols = ["record_id", ...Object.keys(row)];
  const params = { record_id: { type: "STRING", value: id } };
  for (const col of Object.keys(row)) params[col] = { type: CFG.columnTypes[col], value: row[col] };
  await query(`INSERT INTO ${TABLE} (${cols.join(", ")}) VALUES (${cols.map(c => "@" + c).join(", ")})`, params);
  invalidateCache();
  return getRecord(id);
}

/**
 * Pass `before` (the record as read just before this write) to skip reading it back: the saved
 * record is then `before` with the written columns laid over it, the same as a re-read would return
 * (v_apps adds only Stale InfoSec Review, recomputed here). That saves a BigQuery round trip on
 * every Edit app save.
 */
async function updateRecord(id, fields, { before } = {}) {
  const row = fieldsToRow(fields);
  const cols = Object.keys(row);
  if (cols.length) {
    const params = { id: { type: "STRING", value: id } };
    for (const col of cols) params[col] = { type: CFG.columnTypes[col], value: row[col] };
    await query(`UPDATE ${TABLE} SET ${cols.map(c => `${c} = @${c}`).join(", ")} WHERE record_id = @id`, params);
  }
  invalidateCache();
  if (!before || before.id !== id) return getRecord(id);
  const out = { ...(before.fields || {}) };
  const written = rowToFields(row);   // only the written columns that hold a value
  for (const [legacyField, bqCol] of Object.entries(CFG.fields)) {
    if (!(bqCol in row)) continue;
    if (legacyField in written) out[legacyField] = written[legacyField];
    else delete out[legacyField];
  }
  if ("Last Reviewed by InfoSec" in fields) out["Stale InfoSec Review"] = staleInfosec(out["Last Reviewed by InfoSec"]);
  return { id, fields: out };
}

// v_apps's stale_infosec_review: 1 when never reviewed or reviewed over a year ago.
function staleInfosec(date) {
  if (!date) return 1;
  const d = new Date(String(date).slice(0, 10) + "T00:00:00Z");
  if (isNaN(d)) return 1;
  d.setUTCFullYear(d.getUTCFullYear() + 1);
  return new Date().toISOString().slice(0, 10) > d.toISOString().slice(0, 10) ? 1 : 0;
}

/**
 * The same fields on several apps in one statement — moving apps in or out of a folder touches
 * dozens at once, and BigQuery queues concurrent DML on one table. Unlike updateRecord it returns
 * nothing; callers that need the result re-read the list.
 */
async function updateMany(ids, fields) {
  const row = fieldsToRow(fields);
  const cols = Object.keys(row);
  if (!ids.length || !cols.length) return;
  const params = { ids: { type: "ARRAY<STRING>", value: ids } };
  for (const col of cols) params[col] = { type: CFG.columnTypes[col], value: row[col] };
  await query(`UPDATE ${TABLE} SET ${cols.map(c => `${c} = @${c}`).join(", ")} WHERE record_id IN UNNEST(@ids)`, params);
  invalidateCache();
}

async function deleteRecord(id) {
  await query(`DELETE FROM ${TABLE} WHERE record_id = @id`, { id: { type: "STRING", value: id } });
  invalidateCache();
}

// Approved = the "Approved" single-select starts with "Yes" (single-selects arrive as a string,
// occasionally as { name }).
function isApprovedRec(rec) {
  const v = (rec.fields || {})["Approved"];
  const s = (v && typeof v === "object" ? v.name : v) || "";
  return String(s).toLowerCase().startsWith("yes");
}
function isNotApprovedRec(rec) {
  const v = (rec.fields || {})["Approved"];
  const s = (v && typeof v === "object" ? v.name : v) || "";
  return String(s).toLowerCase().startsWith("no");
}
// Non-admins only ever receive approved apps (enforced server-side, not just hidden in the UI).
const approvedOnly = records => records.filter(isApprovedRec);

// ── Per-app seat requirements ────────────────────────────────────────────────
/**
 * Does a seat on this app need the requestor's manager to sign off?
 *
 * NOT the same question as isApprovedRec() above, which asks whether the APP is approved for the
 * directory at all. This asks whether a SEAT on an already-approved app needs a second person. The
 * two are easy to confuse, which is why the column is `Requires Manager Approval` and not
 * anything shorter.
 *
 * The per-app checkbox is the sole authority. Choosing the AI category checks it as an editable
 * default in the admin form, but an admin may turn it off for an app that does not need sign-off.
 * The box is a legacy-shaped checkbox field, absent rather than false when unticked, so
 * **absent reads as "no approval needed"**. That is the permissive direction and it is deliberate; if
 * the policy ever becomes "approval unless stated otherwise", widen it here rather than backfilling
 * every record.
 */
const requiresManagerApproval = rec =>
  ((rec && rec.fields) || {})["Requires Manager Approval"] === true;

// ── Entity links ─────────────────────────────────────────────────────────────
// Apps LINK to rows in the Entities table rather than storing the name, which is what makes
// renaming and archiving possible. On the wire we still speak names — the browser never sees a
// record id.

/**
 * Resolve each app's Entities links into two name arrays: live tags and archived ones, kept
 * separate so the UI can hide archived tags behind a toggle and show them only to admins.
 */
async function withEntityNames(records) {
  const map = await entityMap();
  return records.map(rec => {
    const fields = { ...(rec.fields || {}) };
    const live = [], archived = [];
    for (const id of Array.isArray(fields["Entities"]) ? fields["Entities"] : []) {
      const e = map.get(id);
      if (!e || !e.name) continue;
      (e.archived ? archived : live).push(e.name);
    }
    const byName = (a, b) => a.localeCompare(b, undefined, { sensitivity: "base" });
    delete fields["Entities"];
    fields["Entity"] = live.sort(byName);
    fields["Entity Archived"] = archived.sort(byName);
    return { id: rec.id, fields };
  });
}

/**
 * Translate entity NAMES from the browser into link record ids before a write. Archived
 * entities aren't assignable, so an archived name is rejected rather than silently dropped —
 * a tag that vanishes without explanation is worse than an error.
 */
async function resolveEntityWrite(fields) {
  if (!fields || !("Entity" in fields)) return fields;
  const out = { ...fields };
  const raw = out["Entity"];
  const names = Array.isArray(raw) ? raw : (raw ? [raw] : []);
  const byName = await nameToId();               // active only
  const ids = [];
  for (const n of names) {
    const id = byName.get(String(n).trim().toLowerCase());
    // A bad entity name is the caller's mistake, not a server fault — carry a status so the
    // route answers 400 rather than a misleading 502.
    if (!id) { const e = new Error(`"${n}" is not an active entity`); e.status = 400; throw e; }
    if (!ids.includes(id)) ids.push(id);
  }
  delete out["Entity"];
  delete out["Entity Archived"];                 // derived, never written
  out["Entities"] = ids;
  return out;
}

// The current term's note for users, from the stored Contract Pricing JSON ("" when none).
function contractUserNote(raw) {
  try {
    const c = typeof raw === "string" ? JSON.parse(raw) : raw;
    return c && typeof c.userNote === "string" ? c.userNote.trim() : "";
  } catch { return ""; }
}

// Map records to the wire shape, stripping admin-only fields for non-privileged users.
function toSafe(records, privileged) {
  return records.map(rec => {
    const fields = { ...(rec.fields || {}) };
    if (!privileged) {
      // The contract's "Note for users" is written for end users, so it alone comes out of the
      // admin-only Contract Pricing (price, term and admin note stay withheld).
      const userNote = contractUserNote(fields["Contract Pricing"]);
      for (const f of RESTRICTED_FIELDS) delete fields[f];
      if (userNote) fields["Contract User Note"] = userNote;
    }
    return { id: rec.id, fields };
  });
}

module.exports = { listRecords, findByName, searchByName, getRecord, createRecord, updateRecord, updateMany, deleteRecord, toSafe, approvedOnly, isApprovedRec, isNotApprovedRec,
  requiresManagerApproval, withEntityNames, resolveEntityWrite, withDefaultReclamationPolicy,
  DEFAULT_LICENSE_RECLAMATION_POLICY, RECLAMATION_POLICY_FIELD, RESTRICTED_FIELDS };
