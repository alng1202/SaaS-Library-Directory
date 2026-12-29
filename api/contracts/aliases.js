/**
 * What contract imports have learned about names, so the next import needs no picking:
 *   "Formagrid, Inc." → Airtable       a vendor seen on SaaS Manager rows (places the finance team's and GL rows)
 *   "Lucid Suite"     → Lucidchart     an admin's pick for a row the name rules couldn't place
 *   "Konica Minolta"  → skip           "not in directory" (copiers) or "not software" (a hotel)
 *   "Wursta"          → Swift Beat     the entity a label's contracts belong to (alias_key "entity:<key>"),
 *                                      learned from SaaS Manager rows that state it; places the finance team's rows
 *   column:gl:amount  → "Net Amount"   which column holds a field, for a renamed export (columns.js)
 *   kind:<signature>  → gl             what kind of file a header layout is, when its headers don't say
 *
 * Rows live in saas_directory.contract_aliases, append-only; the newest row per alias wins, so a
 * changed pick is just a new row and the old ones stay as the record of what was decided. Admin
 * data only: nothing here reaches end users. Node 18+, no dependencies.
 */
const { query, generateId, DATASET } = require("../bigquery/bq-core");
const { key } = require("./contracts-core");

const TABLE = `\`${DATASET}.contract_aliases\``;
const SKIPS = ["not in directory", "not software", "forgotten"];

let ensured = null;
function ensureTable() {
  ensured = ensured || query(`CREATE TABLE IF NOT EXISTS ${TABLE} (
    alias_id    STRING NOT NULL,
    alias_key   STRING,      -- the label lowercased, letters and digits only (contracts-core key())
    label       STRING,      -- the label as the file wrote it
    app_ids     STRING,      -- JSON array of record ids; empty when skipped
    skip        STRING,      -- "" | not in directory | not software
    entity      STRING,      -- entity facts only: the entity this label's contracts belong to
    how         STRING,      -- admin | vendor | entity
    learned_by  STRING,
    learned_at  TIMESTAMP
  )`).then(() => query(`ALTER TABLE ${TABLE} ADD COLUMN IF NOT EXISTS entity STRING`)).catch(e => { ensured = null; throw e; });
  return ensured;
}

/** { aliasKey: { ids: [...] } | { skip: "reason" }, "entity:<key>": { entity } } — the newest answer per key. */
async function loadAliases() {
  await ensureTable();
  const { rows } = await query(`SELECT alias_key, app_ids, skip, entity FROM ${TABLE}
    QUALIFY ROW_NUMBER() OVER (PARTITION BY alias_key ORDER BY learned_at DESC) = 1`);
  const out = {};
  for (const r of rows) {
    if (r.skip === "forgotten") continue;
    if (r.alias_key.startsWith("entity:")) { if (r.entity) out[r.alias_key] = { entity: r.entity }; }
    else if (r.alias_key.startsWith("column:")) out[r.alias_key] = { header: r.label };
    else if (r.alias_key.startsWith("kind:")) out[r.alias_key] = { kind: r.entity };
    else if (r.alias_key.startsWith("reseller:") || r.skip === "forgotten") continue;   // resellers: vendor-contracts.js; forgotten: no answer
    else if (r.skip) out[r.alias_key] = { skip: r.skip };
    else {
      let ids = [];
      try { ids = JSON.parse(r.app_ids || "[]"); } catch (e) { ids = []; }
      if (ids.length) out[r.alias_key] = { ids };
    }
  }
  return out;
}

/**
 * Save answers: [{ label, ids?: [...] | skip?: reason | entity?: name, how }], plus file-format
 * answers { how: "column", kind, field, header } and { how: "kind", signature, kind }, and
 * { forgetKey } to forget any stored answer by its key. Returns how many were written.
 */
async function saveAliases(list, by) {
  const formats = (list || []).filter(a => a && (a.how === "column" || a.how === "kind" || a.forgetKey)).map(a =>
    a.forgetKey ? { aliasKey: String(a.forgetKey).slice(0, 200), label: "", skip: "forgotten", entity: "", how: "admin" }
    : a.how === "column" ? { aliasKey: `column:${["saas-manager", "gl", "portfolio"].includes(a.kind) ? a.kind : "unknown"}:${String(a.field).replace(/[^a-zA-Z]/g, "")}`, label: String(a.header || "").trim().slice(0, 200), skip: "", entity: "", how: "column" }
    : { aliasKey: `kind:${String(a.signature).replace(/[^a-f0-9]/g, "").slice(0, 32)}`, label: String(a.label || "").slice(0, 200), skip: "", entity: ["saas-manager", "gl"].includes(a.kind) ? a.kind : "", how: "kind" })
    .filter(a => a.skip || (a.how === "column" ? a.label : a.entity));
  list = (list || []).filter(a => a && !(a.how === "column" || a.how === "kind" || a.forgetKey));
  const clean = (list || []).map(a => ({
    label: String(a.label || "").trim().slice(0, 300),
    ids: Array.isArray(a.ids) ? a.ids.map(String).filter(Boolean).slice(0, 20) : [],
    skip: SKIPS.includes(a.skip) ? a.skip : "",
    entity: a.how === "entity" ? String(a.entity || "").trim().slice(0, 120) : "",
    how: ["vendor", "entity"].includes(a.how) ? a.how : "admin"
  })).filter(a => key(a.label) && (a.ids.length || a.skip || a.entity));
  if (!clean.length && !formats.length) return 0;
  await ensureTable();
  const params = {}, values = [];
  formats.slice(0, 50).forEach((a, i) => {
    values.push(`(@fid${i}, @fk${i}, @fl${i}, "", @fs${i}, @fe${i}, @fh${i}, @by, CURRENT_TIMESTAMP())`);
    Object.assign(params, { [`fid${i}`]: { type: "STRING", value: generateId() }, [`fk${i}`]: { type: "STRING", value: a.aliasKey },
      [`fl${i}`]: { type: "STRING", value: a.label }, [`fs${i}`]: { type: "STRING", value: a.skip }, [`fe${i}`]: { type: "STRING", value: a.entity },
      [`fh${i}`]: { type: "STRING", value: a.how } });
  });
  clean.slice(0, 200).forEach((a, i) => {
    values.push(`(@id${i}, @k${i}, @l${i}, @a${i}, @s${i}, @e${i}, @h${i}, @by, CURRENT_TIMESTAMP())`);
    Object.assign(params, {
      [`id${i}`]: { type: "STRING", value: generateId() }, [`k${i}`]: { type: "STRING", value: (a.entity ? "entity:" : "") + key(a.label) },
      [`e${i}`]: { type: "STRING", value: a.entity },
      [`l${i}`]: { type: "STRING", value: a.label }, [`a${i}`]: { type: "STRING", value: a.skip || a.entity ? "" : JSON.stringify(a.ids) },
      [`s${i}`]: { type: "STRING", value: a.skip }, [`h${i}`]: { type: "STRING", value: a.how }
    });
  });
  params.by = { type: "STRING", value: String(by || "") };
  await query(`INSERT INTO ${TABLE} (alias_id, alias_key, label, app_ids, skip, entity, how, learned_by, learned_at) VALUES ${values.join(", ")}`, params);
  return Math.min(clean.length, 200) + Math.min(formats.length, 50);
}

/** Every remembered name → app answer (not entities or resellers), newest first, for the Import rules list. */
async function listMatches() {
  await ensureTable();
  const { rows } = await query(`SELECT alias_key, label, app_ids, skip, how, learned_by, learned_at FROM ${TABLE}
    WHERE NOT STARTS_WITH(alias_key, "entity:") AND NOT STARTS_WITH(alias_key, "reseller:") AND NOT STARTS_WITH(alias_key, "column:") AND NOT STARTS_WITH(alias_key, "kind:")
    QUALIFY ROW_NUMBER() OVER (PARTITION BY alias_key ORDER BY learned_at DESC) = 1`);
  return rows.filter(r => r.skip !== "forgotten").map(r => {
    let ids = []; try { ids = JSON.parse(r.app_ids || "[]"); } catch (e) { ids = []; }
    return { label: r.label, appIds: ids, skip: r.skip || "", how: r.how || "", by: r.learned_by || "", at: r.learned_at ? String(r.learned_at.value || r.learned_at) : "" };
  }).sort((a, b) => a.label.localeCompare(b.label));
}

/** Remembered file-format answers, for Import rules: column mappings and file kinds. */
async function listFormats() {
  await ensureTable();
  const { rows } = await query(`SELECT alias_key, label, entity, skip, learned_by FROM ${TABLE}
    WHERE STARTS_WITH(alias_key, "column:") OR STARTS_WITH(alias_key, "kind:")
    QUALIFY ROW_NUMBER() OVER (PARTITION BY alias_key ORDER BY learned_at DESC) = 1`);
  return rows.filter(r => r.skip !== "forgotten").map(r => {
    const [what, kind, field] = r.alias_key.split(":");
    return what === "column" ? { key: r.alias_key, type: "column", kind, field, header: r.label, by: r.learned_by || "" }
      : { key: r.alias_key, type: "kind", kind: r.entity, headers: r.label, by: r.learned_by || "" };
  }).sort((a, b) => (a.kind + a.field).localeCompare(b.kind + b.field));
}

module.exports = { loadAliases, saveAliases, listMatches, listFormats, SKIPS };
