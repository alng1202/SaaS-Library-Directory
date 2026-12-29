/**
 * Cloud App Directory — folder management workflow (shared, dependency-free)
 * -------------------------------------------------------------------------
 * Plain (me, input) → { status, body } functions used by the Cloud Run server, so authorization
 * remains separate from HTTP routing.
 *
 *   GET    /api/folders        any signed-in user — the app forms need the list
 *   POST   /api/folders        admin — add a folder
 *   PATCH  /api/folders/{id}   admin — rename it, or add/remove apps ({ name, add, remove })
 *   DELETE /api/folders/{id}   admin — delete it; its apps go back to the top level
 */
const { ValidationError, listFolders, toSafe, createFolder, updateFolder, deleteFolder, nameOf } = require("./folders-core");
const { listVendorInfo, matchVendor, shapeVendor } = require("./vendor-info");
const { logActivity, ACTIONS, AREAS } = require("../activity/activity-core");
const { DATASET } = require("../bigquery/bq-core");

const ok = body => ({ status: 200, body });
const fail = (status, error) => ({ status, body: { error } });
const isAdmin = me => me.role === "admin";
// bigqueryTableClient.get() throws 'BigQuery: record "<id>" not found in <table>'.
const notFound = e => String(e.message || "").includes("not found in");

// The row a vendor_information name came from; a vendor imported twice keeps the newer one.
const newestByName = (rows, name) => rows
  .filter(r => String(r.vendor_name || "").trim() === name)
  .sort((a, b) => (String(b.last_updated || "") + String(b.timestamp || "")).localeCompare(String(a.last_updated || "") + String(a.timestamp || "")))[0] || null;

function gate(me) {
  if (!me || !me.email) return fail(401, "not authenticated");
  if (me.role === "blocked") return fail(403, "not authorized to use this directory");
  return null;
}

async function handleList(me) {
  const denied = gate(me);
  if (denied) return denied;
  // Each folder carries its vendor's row from vendor_information. A failed read of that table
  // still lists the folders; they just show without a vendor card.
  const [records, vendorRows] = await Promise.all([
    listFolders(),
    listVendorInfo().catch(e => { console.warn("vendor_information read failed:", e.message); return []; })
  ]);
  const folders = toSafe(records).map(f => ({ ...f, vendor: shapeVendor(matchVendor(f.name, vendorRows), isAdmin(me)) }));
  // Admins name new vendors from this list, so the folder matches its vendor_information row.
  const vendorNames = isAdmin(me)
    ? [...new Set(vendorRows.map(r => String(r.vendor_name || "").trim()).filter(Boolean))].sort((x, y) => x.localeCompare(y, undefined, { sensitivity: "base" }))
    : undefined;
  // The same rows with their website, for the search under "Add a vendor" (admins only).
  const vendorOptions = isAdmin(me)
    ? vendorNames.map(name => {
      const r = newestByName(vendorRows, name);
      const val = col => { const v = String((r && r[col]) || "").trim(); return /^not provided$/i.test(v) ? "" : v; };
      return { name, website: val("vendor_website"), hq: val("company_hq") };
    })
    : undefined;
  // Where vendor_information lives, for the "Open in BigQuery" button on Manage vendors.
  const vendorTable = isAdmin(me) ? { project: process.env.GOOGLE_CLOUD_PROJECT || "", dataset: DATASET, table: "vendor_information" } : undefined;
  return ok({ folders, vendorNames, vendorOptions, vendorTable, privileged: isAdmin(me) });
}

async function handleCreate(me, payload) {
  const denied = gate(me);
  if (denied) return denied;
  if (!isAdmin(me)) return fail(403, "only admins can add folders");
  try {
    const rec = await createFolder(payload);
    await logActivity({
      action: ACTIONS.FOLDER_ADDED, area: AREAS.FOLDERS, recordId: rec.id,
      item: nameOf(rec), actorEmail: me.email, actorName: me.name
    });
    return ok({ folder: { id: rec.id, name: nameOf(rec) } });
  } catch (e) {
    if (e instanceof ValidationError) return fail(400, e.message);
    throw e;
  }
}

async function handlePatch(me, id, payload) {
  const denied = gate(me);
  if (denied) return denied;
  if (!isAdmin(me)) return fail(403, "only admins can change folders");
  if (!id) return fail(400, "folder id is required");
  try {
    const { folder, changes } = await updateFolder(id, payload);
    // A save that changed nothing (re-adding an app already in it) isn't an edit worth logging.
    if (changes) await logActivity({
      action: ACTIONS.FOLDER_EDITED, area: AREAS.FOLDERS, recordId: id,
      item: folder.name, actorEmail: me.email, actorName: me.name, details: changes
    });
    return ok({ folder });
  } catch (e) {
    if (e instanceof ValidationError || e.name === "ValidationError") return fail(400, e.message);
    if (notFound(e)) return fail(404, "folder not found");
    throw e;
  }
}

async function handleDelete(me, id) {
  const denied = gate(me);
  if (denied) return denied;
  if (!isAdmin(me)) return fail(403, "only admins can delete folders");
  if (!id) return fail(400, "folder id is required");
  try {
    const { name, apps } = await deleteFolder(id);
    await logActivity({
      action: ACTIONS.FOLDER_DELETED, area: AREAS.FOLDERS, recordId: id, item: name,
      actorEmail: me.email, actorName: me.name,
      details: apps.length ? `Back at the top level: ${apps.join(", ")}` : ""
    });
    return ok({ deleted: id });
  } catch (e) {
    if (notFound(e)) return fail(404, "folder not found");
    throw e;
  }
}

module.exports = { handleList, handleCreate, handlePatch, handleDelete };
