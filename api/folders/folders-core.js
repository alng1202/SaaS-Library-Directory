/**
 * Cloud App Directory — folders (shared, dependency-free)
 * -------------------------------------------------------
 * Admin-made folders the directory nests apps under (one row that opens onto its apps, like the
 * Adobe folder). The list lives in its own BigQuery table (field-maps.js's `folders` config); an
 * app's folder is stored on the app as the folder's NAME (apps.folder), the same way Category is.
 *
 * Because the app carries the name, a rename rewrites every app in the folder, and deleting a
 * folder clears it from its apps — they go back to the top level of the directory. Unlike a
 * category, a folder is optional, so there is nothing to refuse: no app is left pointing at a
 * folder that no longer exists.
 *
 * An app sits in at most one folder. Adding it to another moves it.
 *
 * The table and the apps.folder column are created by scripts/create-folders.js.
 *
 * Node 18+ (global fetch). No dependencies.
 */
const { bigqueryTableClient } = require("../bigquery/bigquery-table");
const { query, DATASET } = require("../bigquery/bq-core");
const { TABLES } = require("../bigquery/field-maps");
const { listRecords, updateMany } = require("../apps/apps-core");
const { saveVendorInfo } = require("./vendor-info");

const NAME_LIMIT = 100;

const table = bigqueryTableClient("folders");

class ValidationError extends Error {
  constructor(message) { super(message); this.name = "ValidationError"; }
}

const nameOf = rec => String((rec.fields || {})["Name"] || "").trim();
const appName = rec => String((rec.fields || {})["App Name"] || "").trim() || rec.id;
const folderOf = rec => String((rec.fields || {})["Folder"] || "").trim();
const same = (a, b) => a.toLowerCase() === b.toLowerCase();

const listFolders = () => table.list();

/** Wire shape for the browser. */
const toSafe = records => records
  .map(rec => ({ id: rec.id, name: nameOf(rec) }))
  .filter(f => f.name)
  .sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: "base" }));

function cleanName(raw) {
  const name = String(raw == null ? "" : raw).trim().slice(0, NAME_LIMIT);
  if (!name) throw new ValidationError("Folder name is required");
  return name;
}

async function assertUnique(name, exceptId) {
  const existing = await listFolders();
  if (existing.some(r => r.id !== exceptId && same(nameOf(r), name))) {
    throw new ValidationError(`A folder called "${name}" already exists`);
  }
}

/** The apps currently filed under this folder name. */
async function appsIn(name) {
  return (await listRecords({ fresh: true })).filter(a => same(folderOf(a), name));
}

// ── Writes ───────────────────────────────────────────────────────────────────
async function createFolder(payload) {
  const name = cleanName((payload || {}).name);
  await assertUnique(name);
  return table.create({ Name: name, "Created At": new Date().toISOString() });
}

/**
 * Rename and/or change which apps are in the folder, in one call:
 *   { name }        rename (every app in it follows)
 *   { add: [ids] }  file these apps here, moving them out of any other folder
 *   { remove: [ids] } take these apps out (only ones actually in this folder)
 * Returns { folder, changes } where `changes` is a human-readable summary for the activity log,
 * or "" when nothing changed.
 */
async function updateFolder(id, payload) {
  payload = payload || {};
  // Adding or removing apps needs the apps list as well as the folder; read both at once. Not on a
  // rename, which changes which apps carry the name before the list is used.
  const editsApps = payload.name === undefined && (Array.isArray(payload.add) || Array.isArray(payload.remove));
  const [rec, appsNow] = await Promise.all([table.get(id), editsApps ? listRecords({ fresh: true }) : null]);
  const before = nameOf(rec);
  const changes = [];
  let name = before;

  if (payload.name !== undefined) {
    name = cleanName(payload.name);
    if (name !== before) {
      if (!same(name, before)) await assertUnique(name, id);
      const members = await appsIn(before);
      await table.update(id, { Name: name });
      if (members.length) await updateMany(members.map(a => a.id), { Folder: name });
      changes.push(`Renamed: ${before} → ${name}`);
    }
  }

  const add = Array.isArray(payload.add) ? payload.add.map(String) : [];
  const remove = Array.isArray(payload.remove) ? payload.remove.map(String) : [];
  if (add.length || remove.length) {
    const byId = new Map((appsNow || await listRecords({ fresh: true })).map(a => [a.id, a]));
    const missing = [...add, ...remove].filter(x => !byId.has(x));
    if (missing.length) throw new ValidationError(`App${missing.length === 1 ? "" : "s"} not found: ${missing.join(", ")}`);
    const adding = add.map(x => byId.get(x)).filter(a => !same(folderOf(a), name));
    const removing = remove.map(x => byId.get(x)).filter(a => same(folderOf(a), name));
    if (adding.length) {
      await updateMany(adding.map(a => a.id), { Folder: name });
      changes.push(`Added: ${adding.map(appName).join(", ")}`);
      // Name where each moved app came from, so the log answers "why did it leave Adobe?".
      const moved = adding.filter(a => folderOf(a));
      if (moved.length) changes.push(`Moved from: ${moved.map(a => `${appName(a)} (${folderOf(a)})`).join(", ")}`);
    }
    if (removing.length) {
      await updateMany(removing.map(a => a.id), { Folder: null });
      changes.push(`Removed: ${removing.map(appName).join(", ")}`);
    }
  }

  // { vendorInfo: {column: value} } edits the folder's vendor_information row.
  if (payload.vendorInfo && typeof payload.vendorInfo === "object") {
    const vendorChanges = await saveVendorInfo(name, payload.vendorInfo);
    if (vendorChanges) changes.push(vendorChanges);
  }

  return { folder: { id, name }, changes: changes.join("\n") };
}

/** Hard delete. Its apps go back to the top level. Returns { name, apps } for the log. */
async function deleteFolder(id) {
  const rec = await table.get(id);
  const name = nameOf(rec);
  const members = await appsIn(name);
  if (members.length) await updateMany(members.map(a => a.id), { Folder: null });
  await query(`DELETE FROM \`${DATASET}.${TABLES.folders.bqTable}\` WHERE record_id = @id`, {
    id: { type: "STRING", value: id }
  });
  return { name, apps: members.map(appName) };
}

module.exports = { ValidationError, listFolders, toSafe, createFolder, updateFolder, deleteFolder, nameOf };
