/**
 * Cloud App Directory — snapshot export endpoints (admin only)
 * -------------------------------------------------------------
 *   POST   /api/snapshots              generate a new snapshot (kind: actions | apps; apps can includePricing), upload it, log the request
 *   GET    /api/snapshots              list every snapshot's manifest, newest first
 *   GET    /api/snapshots/:id/download stream the export file back, log the download
 *   DELETE /api/snapshots/:id          delete the export file + manifest, log the deletion
 *
 * Admin-gated the same inline way every other handler in this app does — see
 * activity-handlers.js's handleList for the pattern this copies.
 */
const { buildSnapshot, CATEGORIES, KINDS } = require("./exports-core");
const { listSnapshotManifests, getSnapshotManifest, getSnapshotFile, deleteSnapshot } = require("../gcs/gcs-core");
const { logActivity, ACTIONS, AREAS } = require("../activity/activity-core");

const ok = body => ({ status: 200, body });
const fail = (status, error) => ({ status, body: { error } });

const CONTENT_TYPES = {
  csv: "text/csv",
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  pdf: "application/pdf"
};

function requireAdmin(me) {
  if (!me || !me.email) return fail(401, "not authenticated");
  if (me.role !== "admin") return fail(403, "only admins can manage snapshots");
  return null;
}

async function handleCreate(me, body) {
  const guard = requireAdmin(me);
  if (guard) return guard;

  const format = String((body || {}).format || "").toLowerCase();
  if (!CONTENT_TYPES[format]) return fail(400, `format must be one of: ${Object.keys(CONTENT_TYPES).join(", ")}`);

  // Requests from before snapshot kinds existed carry no kind and were always activity exports.
  const kind = String((body || {}).kind || "actions");
  if (!KINDS.includes(kind)) return fail(400, `kind must be one of: ${KINDS.join(", ")}`);

  const categories = Array.isArray((body || {}).categories) ? body.categories : [];
  if (kind === "actions" && !categories.length) return fail(400, "at least one activity category must be selected");
  const appFilters = (body || {}).appFilters || {};
  const includePricing = (body || {}).includePricing === true;
  const pricingOnly = includePricing && (body || {}).pricingOnly === true;
  const pricingFilters = (body || {}).pricingFilters || {};
  const from = (body || {}).from ? String(body.from).slice(0, 10) : "";
  const to = (body || {}).to ? String(body.to).slice(0, 10) : "";

  try {
    const manifest = await buildSnapshot({ kind, format, categories, appFilters, includePricing, pricingOnly, pricingFilters, from, to }, me);
    return ok({ manifest });
  } catch (e) {
    // buildSnapshot's own validation (e.g. no app label chosen) is the caller's mistake, not a
    // storage/BigQuery fault.
    const msg = String((e && e.message) || e);
    return fail(/must be selected|kind must be/.test(msg) ? 400 : 502, msg);
  }
}

async function handleList(me) {
  const guard = requireAdmin(me);
  if (guard) return guard;

  try {
    const manifests = await listSnapshotManifests();
    // Bucket name only — not a secret, and it's what the Snapshots tab needs to link straight
    // into the GCP console for whoever wants to browse the files directly.
    return ok({ manifests, categories: CATEGORIES, bucket: process.env.GCS_BUCKET || "" });
  } catch (e) {
    return fail(502, String((e && e.message) || e));
  }
}

async function handleDownload(me, id) {
  const guard = requireAdmin(me);
  if (guard) return guard;
  if (!id) return fail(400, "snapshot id is required");

  const manifest = await getSnapshotManifest(id).catch(() => null);
  if (!manifest) return fail(404, "snapshot not found");

  try {
    const buffer = await getSnapshotFile(id, manifest.filename);
    await logActivity({
      action: ACTIONS.SNAPSHOT_DOWNLOADED,
      area: AREAS.EXPORTS,
      item: `${(manifest.format || "").toUpperCase()} snapshot`,
      recordId: id,
      actorEmail: me.email,
      actorName: me.name || ""
    });
    return { status: 200, binary: true, filename: manifest.filename, contentType: CONTENT_TYPES[manifest.format] || "application/octet-stream", buffer };
  } catch (e) {
    return fail(502, String((e && e.message) || e));
  }
}

async function handleDelete(me, id) {
  const guard = requireAdmin(me);
  if (guard) return guard;
  if (!id) return fail(400, "snapshot id is required");

  const manifest = await getSnapshotManifest(id).catch(() => null);
  if (!manifest) return fail(404, "snapshot not found");

  try {
    await deleteSnapshot(id, manifest.filename);
    await logActivity({
      action: ACTIONS.SNAPSHOT_DELETED,
      area: AREAS.EXPORTS,
      item: `${(manifest.format || "").toUpperCase()} snapshot`,
      recordId: id,
      actorEmail: me.email,
      actorName: me.name || "",
      details: manifest.summary || ""
    });
    return ok({ deleted: true });
  } catch (e) {
    return fail(502, String((e && e.message) || e));
  }
}

module.exports = { handleCreate, handleList, handleDownload, handleDelete };
