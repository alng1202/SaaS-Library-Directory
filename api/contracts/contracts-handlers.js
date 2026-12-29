/**
 * Contract price import and renewal (admins only). Two calls, so nothing is written until an
 * admin has seen what an import would do:
 *
 *   POST /api/contracts/preview  { files: [{ filename, data (base64) }], entity?, map? }  → the plan
 *   POST /api/contracts/apply    { items: [{ appId, contract }], vendor?: [vendor contract], learn?: [{ label, ids | skip }] }
 *
 * `items` are product prices (an app's own contract); `vendor` are vendor prices (one contract billed
 * to a vendor for several apps, kept in vendor_contracts — vendor-contracts.js).
 *
 * Preview reads any mix of SaaS Manager exports, Finance portfolio PDFs and GL detail (sources.js)
 * and plans them together. When a file's kind or a required column can't be found (a renamed
 * export), it answers { needs } instead, and the dialog asks; `columns` and `kinds` carry the
 * answers back, and apply remembers them (columns.js). `map` is the admin's picks so far, { label: appId | [appIds] | "skip" };
 * the dialog sends it back with the files to re-plan after each pick. `choose` is the Compare picks,
 * { appId: lineKey }: the contract the admin chose for an app over the rules' pick. The older single-file form
 * { filename, data } still works.
 *
 * Apply writes Contract Pricing and then saves `learn` — the picks and vendors worth remembering —
 * to contract_aliases (aliases.js), so the next import places those rows by itself.
 *
 * An item with `edit: true` corrects the current term in place (Edit contract): it replaces the
 * term without pushing it onto history, since the old values were a mistake, not an earlier term.
 *
 * The Renew button uses apply too (one item, source "renewal"), so every contract write is
 * validated, keeps the superseded term in history, and lands in the activity log the same way.
 * Rules are documented in contracts-core.js.
 */
const { listRecords, getRecord, updateRecord } = require("../apps/apps-core");
const { logActivity, ACTIONS, AREAS } = require("../activity/activity-core");
const { ADMIN_GROUP } = require("../auth/groups-core");
const core = require("./contracts-core");
const sources = require("./sources");
const aliases = require("./aliases");
const vendorContracts = require("./vendor-contracts");

const forbidden = () => ({ status: 403, body: { error: `this requires membership in ${ADMIN_GROUP}` } });
const bad = error => ({ status: 400, body: { error } });
const NORTHWIND = "Northwind";

async function directoryApps() {
  return (await listRecords({ fresh: true })).map(r => ({
    id: r.id, name: r.fields["App Name"] || "", vendor: r.fields["Vendor"] || "", contract: core.parseContract(r.fields["Contract Pricing"])
  }));
}

/** Remembered answers; an import still works (with more picking) if the table can't be read. */
async function rememberedAliases() {
  try { return { aliases: await aliases.loadAliases(), warning: "" }; }
  catch (e) { return { aliases: {}, warning: `Remembered picks couldn't be loaded (${e.message || e}); rows they would place are listed for picking.` }; }
}

async function handlePreview(me, payload) {
  if (me.role !== "admin") return forbidden();
  const p = payload || {};
  const files = Array.isArray(p.files) ? p.files : p.data ? [{ filename: p.filename, data: p.data }] : [];
  const entity = p.entity == null ? NORTHWIND : String(p.entity);
  // Every entity's contracts are read and sorted by entity, but only Northwind's are imported for
  // now; the others come back in otherEntities for the dialog's WIP outline.
  if (core.key(entity) !== core.key(NORTHWIND)) return bad("Only Northwind contracts can be imported for now. Other entities are coming later.");
  if (!files.length || files.some(f => !f || !f.data)) return bad("files (each base64-encoded) are required");
  if (files.length > 10) return bad("at most 10 files per import");
  const bad_ = files.find(f => !/\.(xlsx|csv|pdf)$/i.test(f.filename || ""));
  if (bad_) return bad(`${bad_.filename || "A file"} isn't an .xlsx, .csv or .pdf file.`);
  const map = p.map && typeof p.map === "object" ? p.map : {};
  const choose = p.choose && typeof p.choose === "object" ? p.choose : {};
  const [apps, remembered, vcs, resellers] = await Promise.all([directoryApps(), rememberedAliases(),
    vendorContracts.listVendorContracts().catch(() => []), vendorContracts.listResellers()]);
  core.setResellers(resellers);
  // Column and file-kind answers: remembered ones, plus this upload's own ({ kind: { field: header } }, { filename: kind }).
  const picks = p.columns && typeof p.columns === "object" ? p.columns : {};
  const kinds = p.kinds && typeof p.kinds === "object" ? p.kinds : {};
  let src;
  try { src = await sources.readSources(files.map(f => ({ filename: f.filename, buffer: Buffer.from(f.data, "base64") })), { learned: remembered.aliases, picks, kinds }); }
  catch (e) { return bad(e.status === 400 ? e.message : `Couldn't read the files: ${e.message}`); }
  // A file the import can't read yet (an unknown layout, or renamed columns): ask before planning.
  if (src.needs.length) return { status: 200, body: { needs: src.needs, files: src.files, entity } };
  const plan = sources.planSources(src, apps, { map, choose, aliases: remembered.aliases, entity, vendorContracts: vcs });
  // Rows are sent without their contract title and reference beyond what the admin needs to
  // recognise them in the dialog; nothing in a preview is stored.
  return { status: 200, body: {
    files: src.files, entity, items: plan.items, vendorItems: plan.vendorItems, unmatched: plan.unmatched, learn: plan.learn, spend: plan.spend, otherEntities: plan.otherEntities,
    warning: remembered.warning,
    apps: apps.map(a => ({ id: a.id, name: a.name, contract: a.contract }))
  } };
}

async function handleApply(me, payload) {
  if (me.role !== "admin") return forbidden();
  const items = Array.isArray(payload && payload.items) ? payload.items : [];
  const learn = Array.isArray(payload && payload.learn) ? payload.learn : [];
  const vendor = Array.isArray(payload && payload.vendor) ? payload.vendor : [];
  if (!items.length && !learn.length && !vendor.length) return bad("items is required");
  if (items.length > 500) return bad("at most 500 contracts per import");
  // Validate everything before writing anything, so one bad row can't leave an import half done.
  let clean;
  try { clean = items.map(it => ({ appId: String(it.appId || ""), edit: it.edit === true, contract: core.cleanContract(it.contract || {}) })); }
  catch (e) { return bad(e.message); }
  if (clean.some(it => !it.appId)) return bad("every item needs an appId");
  const results = [];
  for (const it of clean) {
    try {
      const before = await getRecord(it.appId);
      const prev = core.parseContract(before.fields["Contract Pricing"]);
      // No usable Application (the row only had a contract title): store the app's own name, so
      // the next import still finds it by "earlier import".
      const application = it.contract.application || before.fields["App Name"] || "";
      const term = { ...it.contract, application, updatedAt: new Date().toISOString(), updatedBy: me.email };
      // An import has no notes column, so it keeps the notes admins wrote on the current term. Not on
      // an edit: that keeps the term's "import" source too, and a cleared note must stay cleared.
      if (prev && !it.edit && it.contract.source === "import") for (const k of ["adminNote", "userNote", "billing"]) if (prev[k] != null && prev[k] !== "" && term[k] == null) term[k] = prev[k];
      // Edit keeps the term's own source and the history as they were; only its values change.
      const next = it.edit && prev
        ? { ...core.withoutReferences(term), source: prev.source || term.source, history: prev.history || [] }
        : core.withHistory(term, prev);
      const updated = await updateRecord(it.appId, { "Contract Pricing": JSON.stringify(next) });
      const name = (updated.fields || {})["App Name"];
      const c = next;
      await logActivity({
        action: ACTIONS.APP_EDITED, area: AREAS.DIRECTORY, recordId: it.appId, item: name,
        actorEmail: me.email, actorName: me.name,
        // The term, not the price: the log is a record of what changed, not a price list. No contract
        // or file name either: the uploaded contract is deleted, so the log must not point at it.
        details: `Contract Pricing: ${it.edit && prev ? "edited" : c.source === "renewal" ? "renewed" : c.source === "import" ? "imported" : "updated"}`
          + ` — ${c.start || "?"} → ${c.end}${c.lines ? ` (${c.lines.length} contracts)` : ""}${c.reseller ? ` via ${c.reseller}` : ""}`
      });
      results.push({ appId: it.appId, name, ok: true, contract: next });
    } catch (e) {
      results.push({ appId: it.appId, ok: false, error: String(e.message || e) });
    }
  }
  // Vendor prices: one record per vendor contract, linked to the apps it covers.
  for (const v of vendor.slice(0, 100)) {
    try {
      const saved = await vendorContracts.saveVendorContract({ id: v.id || undefined, name: v.name, vendor: v.vendor, reseller: v.reseller,
        entity: v.entity || "Northwind", appIds: v.appIds, contract: { ...(v.contract || {}), source: "import" } }, me);
      results.push({ vendorId: saved.id, name: saved.name, ok: true, vendor: saved });
    } catch (e) { results.push({ vendorId: v.id || "", name: v.name, ok: false, error: String(e.message || e) }); }
  }
  let learned = 0, learnError = "";
  if (learn.length) {
    try { learned = await aliases.saveAliases(learn, me.email); }
    catch (e) { learnError = String(e.message || e); }
  }
  const failed = results.filter(r => !r.ok).length;
  return { status: failed && failed === results.length ? 502 : 200, body: { results, written: results.length - failed, failed, learned, learnError } };
}

module.exports = { handlePreview, handleApply };
