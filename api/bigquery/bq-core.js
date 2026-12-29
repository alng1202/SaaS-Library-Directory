/**
 * SaaS Directory (demo) — local database
 * -------------------------------------------------------------------------------------------
 * Drop-in replacement for the BigQuery client: same exports (query, generateId, DATASET), but
 * every query runs against a SQLite file on this computer (data/demo.db) using Node's built-in
 * `node:sqlite`. No cloud account, no network, no npm packages.
 *
 * The rest of the app still writes BigQuery-flavoured SQL; translate() below rewrites the few
 * BigQuery-only bits it uses into SQLite:
 *   `saas_directory.apps`        → apps
 *   @param                       → bound by name (SQLite supports @name natively)
 *   "string literal"             → 'string literal'
 *   ARRAY<STRING> columns        → JSON text, parsed back to arrays on read
 *   IN UNNEST(@ids)              → IN (SELECT value FROM json_each(@ids))
 *   QUALIFY ROW_NUMBER() ... = 1 → a wrapping sub-select
 *   CURRENT_TIMESTAMP(), IF(), STARTS_WITH(), STRING_AGG(), ADD COLUMN IF NOT EXISTS
 *
 * Node 22.13+ (node:sqlite). Run `npm run reset` to rebuild the database from the seed data.
 */
const crypto = require("crypto");
const fs = require("fs");
const path = require("path");
const { DatabaseSync } = require("node:sqlite");

const DATASET = "saas_directory";
const DB_PATH = process.env.DEMO_DB || path.join(__dirname, "..", "..", "data", "demo.db");

let _db = null;
function db() {
  if (_db) return _db;
  const fresh = !fs.existsSync(DB_PATH);
  fs.mkdirSync(path.dirname(DB_PATH), { recursive: true });
  _db = new DatabaseSync(DB_PATH);
  _db.exec("PRAGMA journal_mode = WAL");
  _db.function("STARTS_WITH", { deterministic: true }, (s, p) => (s != null && p != null && String(s).startsWith(String(p))) ? 1 : 0);
  _db.function("IF", { deterministic: true }, (c, a, b) => (c ? a : b));
  if (fresh) require("./seed").seed(module.exports);
  return _db;
}

// ---------------------------------------------------------------------------------------------
// SQL translation
// ---------------------------------------------------------------------------------------------

// Rewrite string literals and backticked names; leave everything else alone.
function lexRewrite(sql) {
  let out = "";
  for (let i = 0; i < sql.length; i++) {
    const c = sql[i];
    if (c === "'" || c === '"') {
      let j = i + 1, s = "";
      while (j < sql.length && sql[j] !== c) { if (sql[j] === "\\") { s += sql[j + 1]; j += 2; continue; } s += sql[j++]; }
      out += "'" + s.replace(/'/g, "''") + "'";
      i = j;
    } else if (c === "`") {
      const j = sql.indexOf("`", i + 1);
      const name = sql.slice(i + 1, j).split(".").pop();
      out += '"' + name + '"';
      i = j;
    } else if (c === "-" && sql[i + 1] === "-") {
      const j = sql.indexOf("\n", i);
      i = j < 0 ? sql.length : j - 1;
    } else out += c;
  }
  return out;
}

// Column types SQLite will remember, so reads know which columns are arrays / booleans.
const typeFor = t => {
  t = t.toUpperCase();
  if (t.startsWith("ARRAY")) return "BQARRAY";
  if (t === "BOOL" || t === "BOOLEAN") return "BOOL";
  if (/^(INT64|INTEGER)$/.test(t)) return "INTEGER";
  if (/^(NUMERIC|FLOAT64|BIGNUMERIC)$/.test(t)) return "REAL";
  return t; // STRING, DATE, TIMESTAMP — stored as text
};

function translateDdl(sql) {
  return sql
    .replace(/ARRAY<[^>]+>/gi, "BQARRAY")
    .replace(/\b(STRING|INT64|FLOAT64|NUMERIC|BOOL)\b/g, m => typeFor(m))
    .replace(/,\s*PRIMARY KEY\s*\([^)]*\)\s*NOT ENFORCED/gi, "")
    .replace(/,\s*FOREIGN KEY[^,)]*\([^)]*\)\s*REFERENCES\s*\S+\s*\([^)]*\)\s*NOT ENFORCED/gi, "");
}

function rewriteQualify(sql) {
  const m = /\bQUALIFY\b([\s\S]*?)=\s*1\b/i.exec(sql);
  if (!m) return sql;
  const before = sql.slice(0, m.index), after = sql.slice(m.index + m[0].length);
  const win = m[1].trim();
  const sel = /^\s*SELECT\s+([\s\S]*?)\s+FROM\s/i.exec(before);
  const inner = before.replace(/^\s*SELECT\s+([\s\S]*?)\s+FROM\s/i, `SELECT ${sel[1]}, ${win} AS __rn FROM `);
  return `SELECT * FROM (${inner}) WHERE __rn = 1 ${after}`;
}

function translate(sql) {
  let s = lexRewrite(sql);
  if (/^\s*CREATE\s+(TABLE|VIEW)/i.test(s)) return translateDdl(s);
  const alter = /^\s*ALTER TABLE\s+"?(\w+)"?\s+ADD COLUMN IF NOT EXISTS\s+(\w+)\s+([\w<>]+)/i.exec(s);
  if (alter) {
    const [, table, col, type] = alter;
    const has = db().prepare(`SELECT 1 FROM pragma_table_info('${table}') WHERE name = ?`).get(col);
    return has ? null : `ALTER TABLE "${table}" ADD COLUMN ${col} ${typeFor(type)}`;
  }
  if (/INFORMATION_SCHEMA/i.test(s)) {
    const t = /table_name\s*=\s*'(\w+)'/i.exec(s);
    return `SELECT name AS column_name, type AS data_type FROM pragma_table_info('${t ? t[1] : ""}')`;
  }
  s = s
    .replace(/CURRENT_TIMESTAMP\(\)/gi, "strftime('%Y-%m-%dT%H:%M:%fZ','now')")
    .replace(/CURRENT_DATE\(\)/gi, "date('now')")
    .replace(/\bIN\s+UNNEST\s*\(\s*@(\w+)\s*\)/gi, "IN (SELECT value FROM json_each(@$1))")
    .replace(/STRING_AGG\s*\(\s*DISTINCT\s+([^,()]+),\s*'[^']*'\s*\)/gi, "group_concat(DISTINCT $1)")
    .replace(/STRING_AGG\s*\(/gi, "group_concat(");
  return rewriteQualify(s);
}

// ---------------------------------------------------------------------------------------------
// Values in and out
// ---------------------------------------------------------------------------------------------

function toSqlite(type, value) {
  if (/^ARRAY/i.test(type || "")) return JSON.stringify((value || []).map(v => (v == null ? null : String(v))));
  if (value === null || value === undefined) return null;
  if (type === "BOOL") return value ? 1 : 0;
  if (/^(INT64|NUMERIC|FLOAT64)$/.test(type) && value !== "") return Number(value);
  if (typeof value === "boolean") return value ? 1 : 0;
  if (Array.isArray(value)) return JSON.stringify(value);
  if (typeof value === "object") return JSON.stringify(value);
  return value;
}

function fromSqlite(declType, v) {
  const t = (declType || "").toUpperCase();
  if (t === "BQARRAY") { if (v == null) return []; try { return JSON.parse(v); } catch (e) { return []; } }
  if (v == null) return null;
  if (t === "BOOL") return v === 1 || v === true || v === "true";
  return v;
}

/**
 * Same contract as the BigQuery version: query(sql, { name: { type, value } }) → { rows }.
 * Synchronous under the hood; kept async so callers don't change.
 */
async function query(sql, params = {}) {
  const translated = translate(sql);
  if (translated === null) return { rows: [] };
  const d = db();
  // Multi-statement DDL (the seed's schema) runs through exec.
  if (/^\s*CREATE\s+(TABLE|VIEW)/i.test(translated)) {
    d.exec(translated.replace(/CREATE TABLE (?!IF)/i, "CREATE TABLE IF NOT EXISTS ").replace(/CREATE VIEW (?!IF)/i, "CREATE VIEW IF NOT EXISTS "));
    return { rows: [] };
  }
  const stmt = d.prepare(translated);
  const bound = {};
  for (const [name, p] of Object.entries(params)) {
    if (new RegExp("@" + name + "\\b").test(translated)) bound[name] = toSqlite(p && p.type, p ? p.value : null);
  }
  if (!stmt.columns().length) { stmt.run(bound); return { rows: [] }; }
  const cols = stmt.columns();
  const rows = stmt.all(bound).map(r => {
    const o = {};
    for (const c of cols) { if (c.name !== "__rn") o[c.name] = fromSqlite(c.type, r[c.name]); }
    return o;
  });
  return { rows };
}

function generateId() {
  return "bq_" + crypto.randomBytes(12).toString("base64url");
}

module.exports = { query, generateId, DATASET, translate, db: () => db(), DB_PATH };
