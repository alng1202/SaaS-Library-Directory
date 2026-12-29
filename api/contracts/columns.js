/**
 * Which column holds what, for every kind of contract file — kept as data, so a renamed or
 * reorganized export never needs a developer.
 *
 * Each field has built-in header names (today's exports). An admin's answer adds another: when an
 * upload is missing a required field, the import dialog asks which column holds it, and the
 * answer is remembered in contract_aliases as "column:<kind>:<field>" → the header text (Import
 * rules lists and forgets them). A file whose kind can't be told from its headers is asked about
 * once too, remembered as "kind:<header signature>".
 *
 *   resolve(kind, headers, learned)  → { map: { field: column index }, missing: [fields], optional: [fields] }
 *   detect(headers, learned)         → "saas-manager" | "gl" | "" (portfolio PDFs are detected by type)
 *   guess(kind, field, headers, rows) → the likeliest column for a missing field, offered, never applied
 */
const crypto = require("crypto");
const { COLUMNS, key } = require("./contracts-core");

// field: { label, names (built-in headers), required: true | group name, type }
const SPECS = {
  "saas-manager": {
    application: { label: "Application (the app)", names: COLUMNS.application, required: "app" },
    name: { label: "Contract title", names: COLUMNS.name, required: "app" },
    vendor: { label: "Vendor", names: COLUMNS.vendor },
    reference: { label: "PO number / reference", names: COLUMNS.reference },
    start: { label: "Start date", names: COLUMNS.start, type: "date" },
    end: { label: "End date", names: COLUMNS.end, required: true, type: "date" },
    total: { label: "Total contract value", names: COLUMNS.total, required: true, type: "money" },
    yearly: { label: "Annual contract value", names: COLUMNS.yearly, type: "money" },
    entity: { label: "Entity", names: COLUMNS.entity },
    status: { label: "Status (Accepted / Review)", names: COLUMNS.status },
    active: { label: "Active contract (Yes / No)", names: COLUMNS.active },
    autoRenew: { label: "Automatic renewal (Yes / No)", names: COLUMNS.autoRenew }
  },
  gl: {
    subsidiary: { label: "Subsidiary (the entity paying)", names: ["Subsidiary (no hierarchy)", "Subsidiary"], required: true },
    amount: { label: "Amount", names: ["Amount"], required: true, type: "money" },
    date: { label: "Date", names: ["Date"], type: "date" },
    payee: { label: "Payee (Name)", names: ["Name"] },
    memo: { label: "Memo", names: ["Memo"] },
    description: { label: "Description", names: ["Description"] },
    type: { label: "Transaction type", names: ["Type"] }
  },
  portfolio: {
    vendor: { label: "Vendor", names: ["Vendor"], required: true },
    reference: { label: "Reference", names: ["Reference"] },
    start: { label: "Start date", names: ["Start date"], type: "date" },
    renewal: { label: "Renewal / end date", names: ["Renewal date"], required: "end", type: "date" },
    lineEnd: { label: "Latest line-item end", names: ["Latest line-item end"], required: "end", type: "date" },
    auto: { label: "Auto-renews (Yes / No)", names: ["Auto"] },
    value: { label: "Contract value", names: ["Listed contract value"], required: true, type: "money" },
    coverage: { label: "Line-item coverage (priced / unpriced)", names: ["Line-item coverage"] }
  }
};
const KINDS = { "saas-manager": "SaaS Manager contract export", portfolio: "Contract portfolio (PDF)", gl: "GL detail (NetSuite)" };

/** A file's header set, as a short stable id (remembers what kind of file it is). */
const signature = headers => crypto.createHash("sha1").update(headers.map(key).filter(Boolean).sort().join("|")).digest("hex").slice(0, 16);

/** learned: the remembered answers (aliases.loadAliases()), plus this upload's own picks as { kind: { field: header } }. */
function namesFor(kind, field, learned = {}, picks = {}) {
  const spec = SPECS[kind][field];
  const extra = [(picks[kind] || {})[field], (learned[`column:${kind}:${field}`] || {}).header].filter(Boolean);
  return [...extra, ...spec.names];
}

/** Map each field to a column index. A field is missing when no header matches any of its names. */
function resolve(kind, headers, learned = {}, picks = {}) {
  const keys = headers.map(key);
  const map = {}, missing = [], optional = [];
  for (const [field, spec] of Object.entries(SPECS[kind])) {
    const i = namesFor(kind, field, learned, picks).map(n => keys.indexOf(key(n))).find(x => x >= 0);
    if (i !== undefined) map[field] = i;
  }
  const groups = {};
  for (const [field, spec] of Object.entries(SPECS[kind])) {
    if (spec.required === true && map[field] === undefined) missing.push(field);
    else if (typeof spec.required === "string") (groups[spec.required] = groups[spec.required] || []).push(field);
    else if (!spec.required && map[field] === undefined) optional.push(field);
  }
  // A group (app name or contract title; renewal or line-item end) needs any one of its fields.
  for (const fields of Object.values(groups)) {
    if (!fields.some(f => map[f] !== undefined)) missing.push(fields[0]);
    else optional.push(...fields.filter(f => map[f] === undefined));
  }
  return { map, missing, optional };
}

/** How many of a kind's columns these headers name (by built-in or learned names), required or not. */
function score(kind, headers, learned) {
  return Object.keys(resolve(kind, headers, learned).map).length;
}

/** "saas-manager" | "gl" | "" — a remembered answer first, then whichever kind the headers fit. */
function detect(headers, learned = {}) {
  const remembered = (learned[`kind:${signature(headers)}`] || {}).kind;
  if (remembered && SPECS[remembered]) return remembered;
  // Whichever kind the headers name more of, when it names at least three of its columns: a
  // renamed export still has most of its other columns (Application, Vendor, Status…).
  const gl = score("gl", headers, learned), sm = score("saas-manager", headers, learned);
  if (gl >= 3 && gl > sm) return "gl";
  if (sm >= 3 && sm > gl) return "saas-manager";
  return "";
}

/** Which row of a sheet holds the headers: the one (of the first 15) naming the most known columns. */
function headerRow(rows, learned = {}) {
  const known = new Set(Object.entries(SPECS).flatMap(([kind, fields]) => Object.keys(fields).flatMap(f => namesFor(kind, f, learned))).map(key));
  let best = 0, bestScore = -1;
  rows.slice(0, 15).forEach((r, i) => {
    const filled = r.filter(v => String(v).trim()).length;
    const s = r.filter(v => known.has(key(v))).length * 10 + (filled >= 2 ? 1 : 0);
    if (s > bestScore) { best = i; bestScore = s; }
  });
  return best;
}

const MONEY_HINT = /amount|value|total|cost|price|spend|paid|fee/i, DATE_HINT = { start: /start|begin|effective|from/i, end: /end|renew|expir|through|until|term/i };
/** The likeliest column for a missing field: by header words, then by what the column holds. Offered, never applied. */
function guess(kind, field, headers, rows) {
  const spec = SPECS[kind][field];
  const samples = i => rows.slice(0, 30).map(r => r[i]).filter(v => String(v ?? "").trim() !== "");
  const isMoney = v => typeof v === "number" || /^\$?\s?-?[\d,]+(\.\d+)?$/.test(String(v).trim());
  const isDate = v => (typeof v === "number" && v > 20000 && v < 80000) || /^\d{4}-\d{1,2}-\d{1,2}|^\d{1,2}\/\d{1,2}\/\d{4}$/.test(String(v).trim());
  const words = key(spec.label).slice(0, 6);
  const scored = headers.map((h, i) => {
    const s = samples(i);
    let points = 0;
    if (key(h).includes(words)) points += 3;
    if (spec.type === "money" && MONEY_HINT.test(h)) points += 2;
    if (spec.type === "money" && s.length && s.filter(isMoney).length / s.length > 0.8) points += 2;
    if (spec.type === "date" && s.length && s.filter(isDate).length / s.length > 0.8) points += 2;
    if (spec.type === "date" && (DATE_HINT[field === "renewal" || field === "lineEnd" ? "end" : field] || /$^/).test(h)) points += 2;
    return { i, points };
  }).filter(x => x.points >= 3).sort((a, b) => b.points - a.points);
  return scored.length ? headers[scored[0].i] : "";
}

/** One column's first few values, for the dropdown ("Contract Amount — $68,805.00"). */
function sample(rows, i) {
  return rows.slice(0, 30).map(r => r[i]).find(v => String(v ?? "").trim() !== "") ?? "";
}

module.exports = { SPECS, KINDS, signature, resolve, detect, headerRow, guess, sample, namesFor };
