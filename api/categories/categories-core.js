/**
 * Cloud App Directory — app categories (shared, dependency-free)
 * --------------------------------------------------------------
 * The canonical category taxonomy, in its own BigQuery table (see field-maps.js's `categories`
 * table config). It drives the Category dropdown on Add/Edit App and the directory's category
 * filter, so an admin can add or remove a category without a code change.
 *
 * Unlike entities, apps store the category NAME as plain text (apps.category), not a link id.
 * That is why there is no rename here — a rename would mean rewriting every app — and why a
 * category can only be deleted once no app uses it: deleting one that is still in use would
 * leave those apps pointing at a category the dropdown no longer offers.
 *
 * The table is created and seeded by scripts/create-categories-table.js.
 *
 * Node 18+ (global fetch). No dependencies.
 */
const { bigqueryTableClient } = require("../bigquery/bigquery-table");
const { query, DATASET } = require("../bigquery/bq-core");
const { TABLES } = require("../bigquery/field-maps");

const NAME_LIMIT = 100;

const table = bigqueryTableClient("categories");

class ValidationError extends Error {
  constructor(message) { super(message); this.name = "ValidationError"; }
}

const nameOf = rec => String((rec.fields || {})["Name"] || "").trim();

const listCategories = () => table.list();

/** Wire shape for the browser. */
const toSafe = records => records
  .map(rec => ({ id: rec.id, name: nameOf(rec) }))
  .filter(c => c.name)
  .sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: "base" }));

/** How many apps currently carry this category name. */
async function appsUsing(name) {
  const { rows } = await query(
    `SELECT COUNT(*) AS n FROM \`${DATASET}.${TABLES.apps.bqTable}\` WHERE LOWER(TRIM(category)) = LOWER(@name)`,
    { name: { type: "STRING", value: name } }
  );
  return Number((rows[0] || {}).n || 0);
}

// ── Writes ───────────────────────────────────────────────────────────────────
async function createCategory(payload) {
  const name = String((payload || {}).name == null ? "" : payload.name).trim().slice(0, NAME_LIMIT);
  if (!name) throw new ValidationError("Category name is required");
  const existing = await listCategories();
  if (existing.some(r => nameOf(r).toLowerCase() === name.toLowerCase())) {
    throw new ValidationError(`"${name}" already exists`);
  }
  return table.create({ Name: name, "Created At": new Date().toISOString() });
}

/** Hard delete — refused while any app still uses the category. Returns the deleted name. */
async function deleteCategory(id) {
  const rec = await table.get(id);
  const name = nameOf(rec);
  const used = await appsUsing(name);
  if (used) {
    throw new ValidationError(`"${name}" is used by ${used} app${used === 1 ? "" : "s"}. Move ${used === 1 ? "it" : "them"} to another category first.`);
  }
  await query(`DELETE FROM \`${DATASET}.${TABLES.categories.bqTable}\` WHERE record_id = @id`, {
    id: { type: "STRING", value: id }
  });
  return name;
}

module.exports = { ValidationError, listCategories, toSafe, createCategory, deleteCategory, nameOf, appsUsing };
