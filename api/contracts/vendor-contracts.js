/**
 * Vendor contracts: one contract billed to a vendor that covers several directory apps (Clovity's
 * Atlassian contract for Jira, Jira Service Management, Confluence and Jira Product Discovery).
 *
 * Two prices are kept apart on purpose:
 *   product price  an app's own contract — apps.contract_pricing, as before (JPD's $487.50)
 *   vendor price   a record here, linked to the apps it covers, never copied onto them
 * An app can have both. Admins create, edit, renew and re-link vendor contracts on the Contracts
 * page; the contract import creates and renews them from contract titles that name several apps.
 *
 * Also keeps the reseller list (Clovity, Cyderes, …) as data: the built-in seed in
 * contracts-core.js, plus admins' additions and removals saved in contract_aliases as
 * "reseller:<key>" rows. No code change is needed for a new reseller or a new shared contract.
 *
 *   GET    /api/vendor-contracts                admin — { contracts, resellers }
 *   POST   /api/vendor-contracts                admin — { name, vendor, reseller, entity, appIds, contract }
 *   PATCH  /api/vendor-contracts/{id}           admin — any of those; { contract, renew: true } keeps the old term in history
 *   PATCH  /api/vendor-contracts/resellers      admin — { add: [names], remove: [names] }
 *   PATCH  /api/vendor-contracts/matches        admin — { add: [{ label, appIds } | { label, skip }], forget: [labels] }
 *   DELETE /api/vendor-contracts/{id}           admin
 *
 * Table saas_directory.vendor_contracts, created on first use. Admin data only.
 */
const { query, generateId, DATASET } = require("../bigquery/bq-core");
const { logActivity, ACTIONS, AREAS } = require("../activity/activity-core");
const { listRecords } = require("../apps/apps-core");
const core = require("./contracts-core");

const TABLE = `\`${DATASET}.vendor_contracts\``;
const ALIASES = `\`${DATASET}.contract_aliases\``;

let ensured = null;
function ensureTable() {
  ensured = ensured || query(`CREATE TABLE IF NOT EXISTS ${TABLE} (
    contract_id STRING NOT NULL,
    name        STRING,      -- what admins call it: usually the vendor billed ("Atlassian")
    vendor      STRING,      -- the vendor billed
    reseller    STRING,      -- who it's bought through ("Clovity"); "" when direct
    entity      STRING,      -- whose contract it is ("Northwind")
    app_ids     STRING,      -- JSON array of the apps it covers
    contract    STRING,      -- JSON: start, end, total, yearly, currency, source, history (contracts-core shape)
    updated_at  TIMESTAMP,
    updated_by  STRING
  )`).catch(e => { ensured = null; throw e; });
  return ensured;
}

const parseJson = (s, fallback) => { try { return s ? JSON.parse(s) : fallback; } catch (e) { return fallback; } };
const shape = r => ({
  id: r.contract_id, name: r.name || "", vendor: r.vendor || "", reseller: r.reseller || "", entity: r.entity || "",
  appIds: parseJson(r.app_ids, []), contract: core.parseContract(r.contract)
});

async function listVendorContracts() {
  await ensureTable();
  const { rows } = await query(`SELECT * FROM ${TABLE}`);
  return rows.map(shape).sort((a, b) => a.name.localeCompare(b.name));
}

/** The vendor-contract term: a contract's price fields only (no per-app bundle or line data). */
function cleanTerm(c) {
  const t = core.cleanContract({ ...(c || {}), lines: undefined, bundle: undefined });
  delete t.application;
  return t;
}
const text = (v, n = 120) => String(v == null ? "" : v).trim().slice(0, n);

async function cleanFields(p, apps) {
  const out = {};
  if (p.name !== undefined) { out.name = text(p.name); if (!out.name) throw Object.assign(new Error("A name is required."), { status: 400 }); }
  if (p.vendor !== undefined) out.vendor = text(p.vendor);
  if (p.reseller !== undefined) out.reseller = text(p.reseller);
  if (p.entity !== undefined) out.entity = text(p.entity) || "Northwind";
  if (p.appIds !== undefined) {
    const known = new Set(apps.map(a => a.id));
    out.appIds = [...new Set((Array.isArray(p.appIds) ? p.appIds : []).map(String))].filter(id => known.has(id));
    if (out.appIds.length < 1) throw Object.assign(new Error("Pick at least one app it covers."), { status: 400 });
  }
  return out;
}

async function writeRow(id, row, by) {
  const params = {
    id: { type: "STRING", value: id }, name: { type: "STRING", value: row.name }, vendor: { type: "STRING", value: row.vendor || "" },
    reseller: { type: "STRING", value: row.reseller || "" }, entity: { type: "STRING", value: row.entity || "Northwind" },
    apps: { type: "STRING", value: JSON.stringify(row.appIds || []) }, contract: { type: "STRING", value: JSON.stringify(row.contract) },
    by: { type: "STRING", value: String(by || "") }
  };
  await query(`DELETE FROM ${TABLE} WHERE contract_id = @id`, { id: params.id });
  await query(`INSERT INTO ${TABLE} (contract_id, name, vendor, reseller, entity, app_ids, contract, updated_at, updated_by)
    VALUES (@id, @name, @vendor, @reseller, @entity, @apps, @contract, CURRENT_TIMESTAMP(), @by)`, params);
}

/**
 * Create or update one vendor contract. `item` is { id?, name, vendor, reseller, entity, appIds,
 * contract, renew?, source? }: with an id and renew (or an import), a changed term goes onto history;
 * without renew, the term is corrected in place.
 */
async function saveVendorContract(item, me, apps) {
  apps = apps || (await listRecords({ fresh: true })).map(r => ({ id: r.id, name: r.fields["App Name"] || "" }));
  const existing = item.id ? (await listVendorContracts()).find(c => c.id === item.id) : null;
  if (item.id && !existing) throw Object.assign(new Error("That vendor contract no longer exists."), { status: 404 });
  const fields = await cleanFields(item, apps);
  const row = { ...(existing || {}), ...fields };
  if (!row.name) throw Object.assign(new Error("A name is required."), { status: 400 });
  if (!row.appIds || !row.appIds.length) throw Object.assign(new Error("Pick at least one app it covers."), { status: 400 });
  if (item.contract) {
    const term = { ...cleanTerm(item.contract), updatedAt: new Date().toISOString(), updatedBy: me.email };
    const prev = existing && existing.contract;
    // An import has no notes column: it keeps the admin note on the current term.
    if (prev && term.source === "import" && prev.adminNote != null && term.adminNote == null) term.adminNote = prev.adminNote;
    row.contract = prev && (item.renew || term.source === "import") ? core.withHistory(term, prev)
      : { ...term, history: (prev && prev.history) || [] };
  }
  if (!row.contract) throw Object.assign(new Error("A contract term is required."), { status: 400 });
  const id = existing ? existing.id : generateId();
  await ensureTable();
  await writeRow(id, row, me.email);
  const names = row.appIds.map(x => (apps.find(a => a.id === x) || {}).name).filter(Boolean);
  await logActivity({
    action: ACTIONS.APP_EDITED, area: AREAS.DIRECTORY, recordId: id, item: `${row.name} vendor contract`,
    actorEmail: me.email, actorName: me.name,
    details: `Vendor contract ${existing ? (item.renew || (item.contract && item.contract.source === "import") ? "renewed" : "updated") : "added"}`
      + ` — ${row.contract.start || "?"} → ${row.contract.end}; covers ${names.join(", ")}${row.reseller ? `; via ${row.reseller}` : ""}`
  });
  return { id, ...row };
}

// ── Resellers as data ───────────────────────────────────────────────────────
/** The reseller list now: the built-in seed plus admins' additions, minus their removals. */
async function listResellers() {
  let rows = [];
  try {
    const r = await query(`SELECT label, skip FROM ${ALIASES} WHERE STARTS_WITH(alias_key, "reseller:")
      QUALIFY ROW_NUMBER() OVER (PARTITION BY alias_key ORDER BY learned_at DESC) = 1`);
    rows = r.rows;
  } catch (e) { rows = []; }   // no aliases table yet: the seed alone
  const removed = new Set(rows.filter(r => r.skip === "removed").map(r => core.vendorKey(r.label)));
  const added = rows.filter(r => r.skip !== "removed").map(r => r.label);
  const all = [...core.RESELLERS, ...added].filter(n => !removed.has(core.vendorKey(n)));
  return [...new Map(all.map(n => [core.vendorKey(n), n])).values()].sort((a, b) => a.localeCompare(b));
}
async function editResellers({ add = [], remove = [] }, me) {
  const aliases = require("./aliases");
  await aliases.loadAliases();   // makes sure the table exists
  const rows = [...add.map(l => ({ label: text(l), skip: "" })), ...remove.map(l => ({ label: text(l), skip: "removed" }))].filter(r => r.label);
  if (!rows.length) return 0;
  const params = { by: { type: "STRING", value: me.email } }, values = [];
  rows.forEach((r, i) => {
    values.push(`(@id${i}, @k${i}, @l${i}, "", @s${i}, "", "reseller", @by, CURRENT_TIMESTAMP())`);
    Object.assign(params, { [`id${i}`]: { type: "STRING", value: generateId() }, [`k${i}`]: { type: "STRING", value: "reseller:" + core.vendorKey(r.label) },
      [`l${i}`]: { type: "STRING", value: r.label }, [`s${i}`]: { type: "STRING", value: r.skip } });
  });
  await query(`INSERT INTO ${ALIASES} (alias_id, alias_key, label, app_ids, skip, entity, how, learned_by, learned_at) VALUES ${values.join(", ")}`, params);
  return rows.length;
}

// ── HTTP handlers ───────────────────────────────────────────────────────────
const ok = body => ({ status: 200, body });
const fail = (status, error) => ({ status, body: { error } });
const adminOnly = me => (!me || me.role !== "admin") ? fail(403, "this requires an admin") : null;
const guard = async fn => { try { return await fn(); } catch (e) { return fail(e.status || 502, String(e.message || e)); } };

async function handleList(me) {
  const aliases = require("./aliases");
  return adminOnly(me) || guard(async () => ok({ contracts: await listVendorContracts(), resellers: await listResellers(),
    matches: await aliases.listMatches().catch(() => []), formats: await aliases.listFormats().catch(() => []) }));
}
async function handleCreate(me, payload) {
  return adminOnly(me) || guard(async () => ok({ contract: await saveVendorContract({ ...(payload || {}), id: undefined }, me) }));
}
async function handlePatch(me, id, payload) {
  const denied = adminOnly(me); if (denied) return denied;
  if (id === "resellers") return guard(async () => { await editResellers(payload || {}, me); return ok({ resellers: await listResellers() }); });
  // Name matches the import remembers: { add: [{ label, appIds } | { label, skip }], forget: [labels] }.
  if (id === "matches") return guard(async () => {
    const aliases = require("./aliases");
    const p = payload || {};
    await aliases.saveAliases([
      ...(p.add || []).map(a => a.skip ? { label: a.label, skip: a.skip, how: "admin" } : { label: a.label, ids: a.appIds, how: "admin" }),
      ...(p.forget || []).map(label => ({ label, skip: "forgotten", how: "admin" })),
      ...(p.forgetKeys || []).filter(k => /^(column|kind):/.test(k)).map(k => ({ forgetKey: k }))
    ], me.email);
    return ok({ matches: await aliases.listMatches(), formats: await aliases.listFormats() });
  });
  return guard(async () => ok({ contract: await saveVendorContract({ ...(payload || {}), id }, me) }));
}
async function handleDelete(me, id) {
  return adminOnly(me) || guard(async () => {
    const existing = (await listVendorContracts()).find(c => c.id === id);
    if (!existing) return fail(404, "That vendor contract no longer exists.");
    await query(`DELETE FROM ${TABLE} WHERE contract_id = @id`, { id: { type: "STRING", value: id } });
    await logActivity({ action: ACTIONS.APP_EDITED, area: AREAS.DIRECTORY, recordId: id, item: `${existing.name} vendor contract`,
      actorEmail: me.email, actorName: me.name, details: "Vendor contract removed" });
    return ok({ removed: id });
  });
}

module.exports = { listVendorContracts, saveVendorContract, listResellers, editResellers, handleList, handleCreate, handlePatch, handleDelete };
