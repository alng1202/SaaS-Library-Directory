/**
 * Cloud App Directory — BigQuery table client factory (shared, dependency-free)
 * -------------------------------------------------------------------------------------------
 * A generic tableClient(): same {list(), get(id), create(fields), update(id, fields)}
 * interface, same {id, fields}-shaped records with the app's original legacy field-name
 * keys (e.g. "App Name") — so entities-core.js / licenses-core.js / requests-core.js /
 * activity-core.js need only import this factory, not change how they call it.
 * (api/apps/apps-core.js has its own bespoke
 * client on top of bq-core.js directly, since Apps needs the v_apps view and in-memory name
 * matching instead of this generic shape.)
 *
 * create()/update() both write via bq-core.js's parameterized DML, then immediately read the
 * row back (get(id)) so the returned object reflects true DB state — defaults, NULLs, a
 * just-stamped "last updated" column — rather than echoing the input.
 *
 * Node 18+. No dependencies.
 */
const { query, generateId } = require("./bq-core");
const { TABLES, LAST_UPDATED_COLUMN } = require("./field-maps");

function fieldsToRow(fields, cfg) {
  const row = {};
  for (const key of Object.keys(fields || {})) {
    if (!(key in cfg.fields)) {
      console.warn(`[bigquery-table] "${key}" is not a mapped field for ${cfg.bqTable} — dropped. Add it to field-maps.js if this is intentional.`);
    }
  }
  for (const [legacyField, bqCol] of Object.entries(cfg.fields)) {
    if (!(legacyField in (fields || {}))) continue;
    const raw = fields[legacyField];
    if (cfg.arrayCols.includes(bqCol)) row[bqCol] = Array.isArray(raw) ? raw : (raw == null ? [] : [raw]);
    else if (cfg.boolCols.includes(bqCol)) row[bqCol] = raw === true;
    else row[bqCol] = raw === undefined ? null : raw;
  }
  return row;
}

// The old data source omitted a field entirely when it has no value — an unchecked checkbox, an
// empty multi-select/link, a blank text cell — rather than sending false/[]/null. Reproduce that
// so downstream code (which was written against that original shape) sees the same "absent means
// blank" convention.
function rowToFields(row, cfg) {
  const out = {};
  for (const [legacyField, bqCol] of Object.entries(cfg.fields)) {
    const v = row[bqCol];
    if (cfg.arrayCols.includes(bqCol)) {
      if (Array.isArray(v) && v.length) out[legacyField] = v;
    } else if (cfg.boolCols.includes(bqCol)) {
      if (v === true) out[legacyField] = true;
    } else if (v !== null && v !== undefined && v !== "") {
      out[legacyField] = v;
    }
  }
  return out;
}

/**
 * @param computedFields  legacy field names to silently drop from writes — defense-in-depth for
 *   callers (licenses-core.js, requests-core.js) that still list a field as computed even though
 *   nothing currently sends it.
 */
function bigqueryTableClient(bqTableKey, computedFields = []) {
  const cfg = TABLES[bqTableKey];
  if (!cfg) throw new Error(`No BigQuery field-map for table "${bqTableKey}"`);
  const table = `\`${require("./bq-core").DATASET}.${cfg.bqTable}\``;
  const lastUpdatedCol = LAST_UPDATED_COLUMN[bqTableKey];
  const writable = fields => {
    const out = { ...(fields || {}) };
    for (const f of computedFields) delete out[f];
    return out;
  };

  async function get(id) {
    const { rows } = await query(`SELECT * FROM ${table} WHERE record_id = @id`, {
      id: { type: "STRING", value: id }
    });
    if (!rows.length) throw new Error(`BigQuery: record "${id}" not found in ${cfg.bqTable}`);
    return { id: rows[0].record_id, fields: rowToFields(rows[0], cfg) };
  }

  return {
    async list() {
      const { rows } = await query(`SELECT * FROM ${table}`);
      return rows.map(r => ({ id: r.record_id, fields: rowToFields(r, cfg) }));
    },

    get,

    // { readBack: false } returns just { id } — for append-only rows (the activity log) whose
    // caller never looks at what was written.
    async create(fields, { readBack = true } = {}) {
      const row = fieldsToRow(writable(fields), cfg);
      if (lastUpdatedCol) row[lastUpdatedCol] = new Date().toISOString();
      const id = generateId();

      const cols = ["record_id", ...Object.keys(row)];
      const params = { record_id: { type: "STRING", value: id } };
      for (const col of Object.keys(row)) params[col] = { type: cfg.columnTypes[col], value: row[col] };

      const sql = `INSERT INTO ${table} (${cols.join(", ")}) VALUES (${cols.map(c => "@" + c).join(", ")})`;
      await query(sql, params);
      return readBack ? get(id) : { id };
    },

    async update(id, fields) {
      const row = fieldsToRow(writable(fields), cfg);
      if (lastUpdatedCol) row[lastUpdatedCol] = new Date().toISOString();

      const cols = Object.keys(row);
      if (!cols.length) return get(id);

      const params = { id: { type: "STRING", value: id } };
      for (const col of cols) params[col] = { type: cfg.columnTypes[col], value: row[col] };

      const sql = `UPDATE ${table} SET ${cols.map(c => `${c} = @${c}`).join(", ")} WHERE record_id = @id`;
      await query(sql, params);
      return get(id);
    }
  };
}

module.exports = { bigqueryTableClient };
