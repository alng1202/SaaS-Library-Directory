/**
 * Cloud App Directory — entities (shared, dependency-free)
 * --------------------------------------------------------
 * The canonical list of operating entities, in its own BigQuery table (see field-maps.js's
 * `entities` table config). Apps link to these rows by id rather than storing the name as a
 * free-standing value on each app, so a linked row can be renamed freely and every app that
 * points at it follows automatically — no per-app rewrite needed.
 *
 *   GOOGLE_CLOUD_PROJECT — the GCP project holding the dataset
 *   GOOGLE_SA_KEY_FILE / GOOGLE_SA_KEY — same service-account key every other Google API here uses
 *
 * Archiving is a status flag, never a delete: an archived entity stays attached to the apps
 * that used it (so the history survives) but disappears from the pickers so nobody can
 * assign it again.
 *
 * Node 18+ (global fetch). No dependencies.
 */
const { bigqueryTableClient } = require("../bigquery/bigquery-table");

const STATUS = { ACTIVE: "Active", ARCHIVED: "Archived" };
const NAME_LIMIT = 100;
const NOTES_LIMIT = 2000;

const table = bigqueryTableClient("entities");

class ValidationError extends Error {
  constructor(message) { super(message); this.name = "ValidationError"; }
}

const text = (v, limit) => String(v == null ? "" : v).trim().slice(0, limit);
const statusOf = rec => {
  const v = (rec.fields || {})["Status"];
  return ((v && typeof v === "object" ? v.name : v) || STATUS.ACTIVE);
};
const nameOf = rec => String((rec.fields || {})["Name"] || "").trim();
const isArchived = rec => statusOf(rec) === STATUS.ARCHIVED;

const listEntities = () => table.list();

/** Wire shape for the browser. */
const toSafe = records => records
  .map(rec => ({
    id: rec.id,
    name: nameOf(rec),
    archived: isArchived(rec),
    notes: String((rec.fields || {})["Notes"] || ""),
    archivedAt: String((rec.fields || {})["Archived At"] || "")
  }))
  .sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: "base" }));

/**
 * id → { name, archived } for resolving the link field on Apps. One call, cached briefly:
 * every /api/apps request needs it, and the list changes rarely.
 */
let cache = { at: 0, map: null };
const CACHE_MS = 30000;
async function entityMap({ fresh = false } = {}) {
  if (!fresh && cache.map && Date.now() - cache.at < CACHE_MS) return cache.map;
  const map = new Map();
  for (const rec of await listEntities()) map.set(rec.id, { name: nameOf(rec), archived: isArchived(rec) });
  cache = { at: Date.now(), map };
  return map;
}
const invalidateCache = () => { cache = { at: 0, map: null }; };

/**
 * Names that may be assigned right now. Request validators call this instead of a hardcoded
 * list, so an entity added through the admin screen is immediately accepted and an archived
 * one is immediately refused.
 */
async function activeEntityNames() {
  return (await listEntities()).filter(r => !isArchived(r)).map(nameOf).filter(Boolean);
}

/** name → record id, for translating what the browser sends into link ids. Active only. */
async function nameToId({ includeArchived = false } = {}) {
  const map = new Map();
  for (const rec of await listEntities()) {
    if (!includeArchived && isArchived(rec)) continue;
    const n = nameOf(rec);
    if (n) map.set(n.toLowerCase(), rec.id);
  }
  return map;
}

// ── Writes ───────────────────────────────────────────────────────────────────
async function createEntity(payload) {
  const name = text((payload || {}).name, NAME_LIMIT);
  if (!name) throw new ValidationError("Entity name is required");
  const existing = await listEntities();
  if (existing.some(r => nameOf(r).toLowerCase() === name.toLowerCase())) {
    throw new ValidationError(`"${name}" already exists`);
  }
  const rec = await table.create({ Name: name, Status: STATUS.ACTIVE, Notes: text((payload || {}).notes, NOTES_LIMIT) });
  invalidateCache();
  return rec;
}

async function renameEntity(id, payload) {
  const name = text((payload || {}).name, NAME_LIMIT);
  if (!name) throw new ValidationError("Entity name is required");
  const existing = await listEntities();
  if (existing.some(r => r.id !== id && nameOf(r).toLowerCase() === name.toLowerCase())) {
    throw new ValidationError(`"${name}" already exists`);
  }
  const rec = await table.update(id, { Name: name });
  invalidateCache();
  return rec;
}

// Archive / restore. Never deletes — the tag stays on every app that used it.
async function setArchived(id, archived) {
  const rec = await table.update(id, {
    Status: archived ? STATUS.ARCHIVED : STATUS.ACTIVE,
    "Archived At": archived ? new Date().toISOString().slice(0, 10) : null
  });
  invalidateCache();
  return rec;
}

async function setNotes(id, notes) {
  const rec = await table.update(id, { Notes: text(notes, NOTES_LIMIT) });
  invalidateCache();
  return rec;
}

module.exports = {
  STATUS, ValidationError,
  listEntities, toSafe, entityMap, invalidateCache, nameToId, activeEntityNames,
  createEntity, renameEntity, setArchived, setNotes,
  nameOf, isArchived
};
