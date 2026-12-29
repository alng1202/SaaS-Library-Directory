/**
 * Contract import sources: works out what kind of file was uploaded and reads it into the rows
 * planImport (contracts-core.js) understands.
 *
 *   saas-manager  SaaS Manager contract export (.xlsx / .csv): one row per contract, with
 *                 Application, Vendor, Contract title, dates and values. Values are trusted.
 *   portfolio     the finance team's "Executed Contract Portfolio" (.pdf): one row per contract, but only the
 *                 vendor, reference, dates and a "Listed contract value" that sums line items
 *                 WITHOUT their quantities (Cobalt's 33-credit contract lists $2,085, not
 *                 $68,805). Dates are trusted; values are the least trusted of any source.
 *   gl            NetSuite GL detail (.xlsx, "Software Subscription" account): what each
 *                 subsidiary actually paid, line by line. Never sets a price; it is summed per
 *                 app to check contract prices and to list apps paid for with no contract on file.
 */
const { readXlsxRows } = require("./xlsx-read");
const { readPdfText } = require("./pdf-read");
const core = require("./contracts-core");

const { key, toDate, toMoney, vendorKey, isReseller, byName, byVendor } = core;

const columns = require("./columns");

/** A spreadsheet or CSV as rows of cells (blank rows dropped). */
function tableRows(buffer, filename) {
  const rows = /\.csv$/i.test(filename || "") ? core.parseCsv(buffer.toString("utf8").replace(/^﻿/, "")) : readXlsxRows(buffer);
  return rows.filter(r => r.some(v => String(v ?? "").trim()));
}

/** What the dialog needs to ask about a file: its kind, or which columns hold the missing fields. */
function mappingNeed(file, kind, headers, body, resolved, learned, picks) {
  const field = (f, required) => ({ field: f, label: columns.SPECS[kind][f].label, required,
    guess: columns.guess(kind, f, headers, body) });
  return { file, kind, ask: "columns", signature: columns.signature(headers),
    missing: resolved.missing.map(f => field(f, true)),
    optional: resolved.optional.map(f => field(f, false)),
    headers: headers.map((h, i) => ({ name: String(h), sample: String(columns.sample(body, i)) })).filter(h => h.name.trim()) };
}

/** "saas-manager" | "portfolio" | "gl" | "" (ask the admin) for a file's bytes. */
function detectKind(buffer, filename, { learned = {} } = {}) {
  if (/\.pdf$/i.test(filename) || buffer.toString("latin1", 0, 5) === "%PDF-") return "portfolio";
  const rows = tableRows(buffer, filename);
  return columns.detect(rows[columns.headerRow(rows, learned)] || [], learned);
}

/**
 * the finance team's portfolio table → rows. The header row is the line naming the most known columns (built-in
 * or learned names); each page repeats it. Every table row has a value in the Line-item coverage
 * column ("2 priced / 1 unpriced") — or, without that column, the value column — so those anchor
 * the rows, and wrapped cell text ("Information Transport Solutions," / "Inc") joins the nearest one.
 * Returns { need } instead of rows when a required column can't be found.
 */
function readPortfolio(buffer, file, { learned = {}, picks = {} } = {}) {
  const runs = readPdfText(buffer);
  const fields = Object.keys(columns.SPECS.portfolio);
  const nameKeys = new Set(fields.flatMap(f => columns.namesFor("portfolio", f, learned, picks)).map(key));
  // The header line on each page: the y with the most runs naming a known column.
  const headerOf = onPage => {
    const byY = new Map();
    for (const r of onPage) { const y = Math.round(r.y); (byY.get(y) || byY.set(y, []).get(y)).push(r); }
    let best = null;
    for (const [, line] of byY) { const n = line.filter(r => nameKeys.has(key(r.str))).length; if (n >= 2 && (!best || n > best.n)) best = { n, line }; }
    return best ? best.line.sort((a, b) => a.x - b.x) : null;
  };
  const pages = [...new Set(runs.map(r => r.page))];
  const firstHeader = pages.map(p => headerOf(runs.filter(r => r.page === p))).find(Boolean);
  if (!firstHeader) throw Object.assign(new Error("Couldn't find a contract table in this PDF (a scanned PDF needs OCR, which the import doesn't do)."), { status: 400 });
  const headerTexts = firstHeader.map(r => r.str.trim());
  const resolved = columns.resolve("portfolio", headerTexts, learned, picks);
  if (resolved.missing.length) {
    const sampleRow = runs.filter(r => r.page === firstHeader[0].page && r.y < firstHeader[0].y - 2).sort((a, b) => b.y - a.y);
    const firstY = sampleRow.length ? Math.round(sampleRow[0].y) : null;
    const samples = headerTexts.map(h => { const hx = firstHeader[headerTexts.indexOf(h)].x; return (sampleRow.find(r => Math.round(r.y) === firstY && Math.abs(r.x - hx) < 60) || {}).str || ""; });
    return { need: mappingNeed(file, "portfolio", headerTexts, [samples], resolved, learned, picks) };
  }
  const rows = [], skipped = { noValue: 0, noDates: 0, duplicate: 0 };
  const seen = new Set();
  for (const page of pages) {
    const onPage = runs.filter(r => r.page === page);
    const header = headerOf(onPage);
    if (!header) continue;
    const texts = header.map(r => key(r.str));
    const cols = Object.entries(resolved.map).map(([field]) => {
      const names = columns.namesFor("portfolio", field, learned, picks).map(key);
      const run = header[texts.findIndex(t => names.includes(t))];
      return run ? { name: field, x: run.x } : null;
    }).filter(Boolean).sort((a, b) => a.x - b.x);
    const colOf = x => cols.reduce((best, c) => (x >= c.x - 2 ? c : best), cols[0]).name;
    const hy = header[0].y;
    const body = onPage.filter(r => r.y < hy - 2 && r.y > 30);
    const anchorCol = cols.some(c => c.name === "coverage") ? "coverage" : "value";
    const anchors = body.filter(r => colOf(r.x) === anchorCol && (anchorCol !== "coverage" || /priced/i.test(r.str))).sort((a, b) => b.y - a.y);
    const cells = anchors.map(() => ({}));
    for (const r of body) {
      let best = -1, dist = Infinity;
      anchors.forEach((a, i) => { const d = Math.abs(a.y - r.y); if (d < dist) { dist = d; best = i; } });
      if (best < 0 || dist > 14) continue;
      const c = colOf(r.x), cell = cells[best];
      (cell[c] = cell[c] || []).push(r);
    }
    for (const cell of cells) {
      const v = {};
      for (const [c, list] of Object.entries(cell)) v[c] = list.sort((a, b) => b.y - a.y || a.x - b.x).map(r => r.str.trim()).join(" ").replace(/\s+/g, " ").trim();
      const dash = s => !s || /^[-–]$/.test(s) ? "" : s;
      const vendor = dash(v.vendor), start = toDate(dash(v.start)), end = toDate(dash(v.renewal)) || toDate(dash(v.lineEnd));
      const total = /not priced/i.test(v.value || "") ? null : toMoney(String(v.value || "").replace(/^USD/i, ""));
      const cov = String(v.coverage || "").match(/(\d+)\s*priced\s*\/\s*(\d+)\s*unpriced/i);
      const sig = [vendor, dash(v.reference), start, end, total].join("|");
      if (seen.has(sig)) { skipped.duplicate++; continue; }
      seen.add(sig);
      if (!total) { skipped.noValue++; continue; }
      if (!end) { skipped.noDates++; continue; }
      rows.push({
        row: rows.length + skipped.noValue + skipped.noDates + skipped.duplicate + 1, kind: "portfolio", file,
        application: vendor, applicationFromName: false, vendor, name: "", reference: dash(v.reference),
        reseller: isReseller(vendor) ? vendor : "", products: [], titleHead: "",
        start, end, total, yearly: core.yearlyOf(total, start, end), active: null, status: "", autoRenew: /^yes$/i.test(dash(v.auto)),
        unpriced: cov ? Number(cov[2]) : 0
      });
    }
  }
  return { rows, skipped, total: rows.length + skipped.noValue + skipped.noDates + skipped.duplicate };
}

/**
 * NetSuite GL detail → spend lines for every subsidiary; glSpend picks one entity's (a subsidiary
 * belongs to an entity when it starts with the entity's name: "Northwind 1, LLC"). An expense
 * report's payee is the employee, so the merchant after the last " : " in the description stands
 * in for the vendor. Credit-card accruals with no product named ("HS_202509_CC ACC") can't be
 * placed and are counted apart. Returns { need } when a required column can't be found.
 */
function readGl(buffer, file, { learned = {}, picks = {} } = {}) {
  const all = tableRows(buffer, file);
  const at = columns.headerRow(all, learned);
  const headers = (all[at] || []).map(h => String(h ?? ""));
  const body = all.slice(at + 1);
  const resolved = columns.resolve("gl", headers, learned, picks);
  if (resolved.missing.length) return { need: mappingNeed(file, "gl", headers, body, resolved, learned, picks) };
  const c = resolved.map, cell = (r, f) => c[f] === undefined ? "" : r[c[f]];
  const lines = [], skipped = { noValue: 0 };
  let from = "", to = "";
  for (const r of body) {
    const sub = String(cell(r, "subsidiary") || "");
    if (!sub) continue;
    const amount = toMoney(cell(r, "amount"));
    if (!amount) { skipped.noValue++; continue; }
    const date = toDate(cell(r, "date"));
    if (date && (!from || date < from)) from = date;
    if (date && date > to) to = date;
    const type = String(cell(r, "type") || ""), payee = String(cell(r, "payee") || "").trim();
    const text = String(cell(r, "description") || cell(r, "memo") || "").trim();
    const parts = text.split(" : ");
    const expense = /expense report/i.test(type);
    lines.push({ subsidiary: sub, date, amount, type, payee: expense && parts.length > 1 ? parts[parts.length - 1].trim() : payee,
      employee: expense ? payee : "", text: expense && parts.length > 1 ? parts.slice(0, -1).join(" : ").replace(/^[^:]*:\s*/, "") : text });
  }
  return { lines, skipped, from, to, total: lines.length + skipped.noValue };
}

/** A SaaS Manager export (or any contract sheet) → normalised rows. Returns { need } when a required column can't be found. */
function readContractSheet(buffer, file, { learned = {}, picks = {} } = {}) {
  const all = tableRows(buffer, file);
  const at = columns.headerRow(all, learned);
  const headers = (all[at] || []).map(h => String(h ?? ""));
  const body = all.slice(at + 1);
  const resolved = columns.resolve("saas-manager", headers, learned, picks);
  if (resolved.missing.length) return { need: mappingNeed(file, "saas-manager", headers, body, resolved, learned, picks) };
  // Rows keyed by each field's built-in header, the names normaliseRows reads.
  const raw = body.map(r => Object.fromEntries(Object.entries(resolved.map).map(([f, i]) => [core.COLUMNS[f][0], r[i] == null ? "" : r[i]])));
  const { rows, skipped } = core.normaliseRows(raw, { file });
  return { rows, skipped, total: raw.length };
}

/**
 * GL lines → { byApp: { appId: { amount, months, lines } }, unplaced: [{ payee, amount }] }.
 * A line belongs to the app its text names (the first directory app name in it), else the app its
 * payee sells (a remembered vendor, or an app whose vendor or name is the payee). Resellers and
 * unattributable lines (card accruals) stay unplaced.
 */
const ofEntity = (subsidiary, entity) => key(subsidiary).startsWith(key(entity));
function glSpend(gl, apps, { aliases = {}, vendorApps = {}, entity = "Northwind" } = {}) {
  const months = gl.from && gl.to ? Math.max(1, Math.round((Date.parse(gl.to) - Date.parse(gl.from)) / (30.44 * 86400000))) : 12;
  const words = s => String(s || "").toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
  // Where a run of words first appears in a word list (-1 when it doesn't).
  const at = (hay, needle) => {
    for (let i = 0; i + needle.length <= hay.length; i++) if (needle.every((w, j) => hay[i + j] === w)) return i;
    return -1;
  };
  // Longest names first, so "Salesforce Backup & Recover" beats "Salesforce" at the same spot.
  const named = apps.map(a => ({ id: a.id, w: words(a.name) })).filter(n => n.w.join("").length >= 4).sort((x, y) => y.w.length - x.w.length);
  // Vendors that sell exactly one directory app ("Sophos" → Sophos Endpoint), for memos naming only the maker.
  const soleVendor = {};
  for (const a of apps) { const vk = vendorKey(a.vendor); if (vk.length >= 4) soleVendor[vk] = soleVendor[vk] === undefined ? a.id : ""; }
  const vendors = Object.entries(soleVendor).filter(([, id]) => id).map(([vk, id]) => ({ id, w: words(apps.find(a => a.id === id).vendor) }));
  const first = (list, hay) => {
    let best = null;
    for (const n of list) { const i = at(hay, n.w); if (i >= 0 && (!best || i < best.i)) best = { id: n.id, i }; }
    return best ? best.id : "";
  };
  const byApp = {}, unplacedBy = {};
  const cache = new Map();
  const place = l => {
    const remembered = aliases[key(l.payee)];
    if (remembered && remembered.ids) return remembered.ids[0];
    if (remembered && remembered.skip) return "";
    // The memo names the product (a reseller's "SOPHOS CENTRAL MANAGED…", Salesforce's "Slack Enterprise Grid").
    const text = words(l.text);
    // A maker's name alone in the memo counts only from a reseller, and not as "<maker> Cloud":
    // Kloud Stax's "Google Cloud Platform" is not Google Workspace.
    const maker = isReseller(l.payee) ? first(vendors.filter(n => { const i = at(text, n.w); return i >= 0 && text[i + n.w.length] !== "cloud"; }), text) : "";
    const inText = first(named, text) || maker;
    if (inText) return inText;
    const payee = words(l.payee);
    const byApp = first(named, payee);
    if (byApp) return byApp;
    if (!cache.has(l.payee)) {
      let id = "";
      if (!isReseller(l.payee)) {
        // The payee names the maker: "DEGREE, INC. (DBA LATTICE)", "JAMF Software, LLC".
        const learned = Object.entries(vendorApps).find(([vk, ids]) => ids.length === 1 && vk.length >= 4 && vendorKey(l.payee).startsWith(vk));
        const v = byVendor(l.payee, apps, vendorApps);
        id = (learned && learned[1][0]) || (v.ids.length === 1 ? v.ids[0] : "") || (vendors.find(n => n.w.length && at(payee, n.w) === 0) || {}).id || "";
      }
      cache.set(l.payee, id);
    }
    const id = cache.get(l.payee);
    // A maker's other product line is not its directory app: Google LLC's "Google Cloud - Fee" is not Workspace.
    const vw = id ? words(vendorKey((apps.find(a => a.id === id) || {}).vendor) ? (apps.find(a => a.id === id) || {}).vendor : "") : [];
    if (vw.length && [text, payee].some(h => at(h, [vw[0], "cloud"]) >= 0)) return "";
    return id;
  };
  for (const l of gl.lines) {
    if (entity && !ofEntity(l.subsidiary, entity)) continue;
    const id = place(l);
    if (id) {
      const b = byApp[id] || (byApp[id] = { amount: 0, months, lines: 0 });
      b.amount = Math.round((b.amount + l.amount) * 100) / 100; b.lines++;
    } else {
      const k = l.payee || "(no payee)";
      unplacedBy[k] = Math.round(((unplacedBy[k] || 0) + l.amount) * 100) / 100;
    }
  }
  const unplaced = Object.entries(unplacedBy).map(([payee, amount]) => ({ payee, amount })).sort((a, b) => b.amount - a.amount);
  return { byApp, unplaced, from: gl.from, to: gl.to, months };
}

/**
 * Every uploaded file → { files: [{ file, kind, total, skipped }], rows, gl, needs } where rows are
 * contract rows from every contract source, gl the merged GL lines (if any GL was uploaded), and
 * needs what the admin has to answer first: a file's kind, or the columns holding its missing
 * fields. `learned` is the remembered answers (aliases.loadAliases()); `picks` this upload's column
 * answers { kind: { field: header } }; `kinds` this upload's file-kind answers { filename: kind }.
 */
async function readSources(files, { learned = {}, picks = {}, kinds = {} } = {}) {
  const out = { files: [], rows: [], gl: null, needs: [] };
  for (const { filename, buffer } of files) {
    const kind = kinds[filename] || detectKind(buffer, filename, { learned });
    if (!kind) {
      const rows = tableRows(buffer, filename), at = columns.headerRow(rows, learned);
      const headers = (rows[at] || []).map(String);
      out.needs.push({ file: filename, ask: "kind", signature: columns.signature(headers), kinds: Object.entries(columns.KINDS).filter(([k]) => k !== "portfolio").map(([value, label]) => ({ value, label })),
        headers: headers.filter(h => h.trim()).slice(0, 12) });
      continue;
    }
    const opts = { learned, picks };
    const r = kind === "portfolio" ? readPortfolio(buffer, filename, opts) : kind === "gl" ? readGl(buffer, filename, opts) : readContractSheet(buffer, filename, opts);
    if (r.need) { out.needs.push(r.need); continue; }
    if (kind === "gl") {
      out.files.push({ file: filename, kind, total: r.total, rows: r.lines.length, skipped: r.skipped, from: r.from, to: r.to });
      out.gl = out.gl ? { lines: out.gl.lines.concat(r.lines), from: [out.gl.from, r.from].sort()[0], to: [out.gl.to, r.to].sort().pop() } : r;
    } else {
      out.files.push({ file: filename, kind, total: r.total, rows: r.rows.length, skipped: r.skipped });
      out.rows.push(...r.rows);
    }
  }
  return out;
}

/**
 * Plan an import from readSources' output. Every entity's rows are read and sorted by entity
 * (assignEntities); only `opts.entity`'s are planned — Northwind for now. Other entities' contracts
 * and GL spend come back in `otherEntities` for the dialog's WIP outline; nothing is written for them.
 * Contract rows are planned first, so the vendors they teach ("JAMF Software, LLC" → Jamf) can
 * place GL lines; then again with GL spend per app, which adds the paid-vs-contract checks.
 */
function planSources(src, apps, opts = {}) {
  const entity = opts.entity || "Northwind";
  const { learn: learnEntities } = core.assignEntities(src.rows, { aliases: opts.aliases || {}, fallback: entity });
  const mine = src.rows.filter(r => key(r.entity) === key(entity)), others = src.rows.filter(r => key(r.entity) !== key(entity));
  const first = core.planImport(mine, apps, opts);
  const picks = Object.fromEntries(Object.entries(opts.map || {}).map(([label, v]) => [key(label), v === "skip" ? { skip: "picked" } : { ids: [].concat(v) }]));
  const aliases = { ...(opts.aliases || {}), ...picks };
  const spend = src.gl ? glSpend(src.gl, apps, { aliases, vendorApps: first.vendorApps, entity }) : null;
  const plan = spend ? core.planImport(mine, apps, { ...opts, spend: spend.byApp }) : first;
  const learn = [...plan.learn, ...learnEntities.map(l => ({ ...l, how: "entity" }))];
  // Other entities, newest contract per app (or per name when it matches no app), for the WIP outline.
  const byEntity = {};
  for (const r of others) {
    const m = core.matchRow(r, apps, opts.map || {}, aliases, first.vendorApps);
    const app = m.ids.length ? m.ids.map(id => (apps.find(a => a.id === id) || {}).name).join(", ") : "";
    const k = app || r.application, list = byEntity[r.entity] || (byEntity[r.entity] = {});
    if (!list[k] || r.start > list[k].start) list[k] = { label: r.application, app, start: r.start, end: r.end, total: r.total, entitySource: r.entitySource };
  }
  const glByEntity = {};
  if (src.gl) for (const l of src.gl.lines) if (!ofEntity(l.subsidiary, entity)) glByEntity[l.subsidiary] = Math.round(((glByEntity[l.subsidiary] || 0) + l.amount) * 100) / 100;
  const otherEntities = {
    contracts: Object.entries(byEntity).map(([name, list]) => ({ entity: name, contracts: Object.values(list).sort((a, b) => b.start.localeCompare(a.start)) }))
      .sort((a, b) => b.contracts.length - a.contracts.length),
    gl: Object.entries(glByEntity).map(([subsidiary, amount]) => ({ subsidiary, amount })).sort((a, b) => b.amount - a.amount)
  };
  if (!spend) return { ...plan, learn, spend: null, otherEntities, entity };
  // A vendor contract's GL check is the spend on every app it covers, added up.
  for (const v of plan.vendorItems || []) {
    const paid = v.appIds.reduce((n, id) => n + ((spend.byApp[id] || {}).amount || 0), 0);
    const year = paid * 12 / (spend.months || 12);
    if (paid > 0 && v.contract.yearly && (year > v.contract.yearly * 1.6 || year < v.contract.yearly * 0.4)) v.flags.push({ level: "info", text: `GL shows $${Math.round(paid).toLocaleString("en-US")} paid for its apps in ${spend.months} months vs $${v.contract.yearly.toLocaleString("en-US")}/yr` });
    v.paid = paid ? { amount: paid, months: spend.months } : null;
  }
  const covered = new Set([...(opts.vendorContracts || []).flatMap(v => v.appIds), ...(plan.vendorItems || []).flatMap(v => v.appIds)]);
  const planned = new Set([...plan.items.map(i => i.appId), ...covered]);
  const paidNoContract = Object.entries(spend.byApp)
    .filter(([id, v]) => !planned.has(id) && v.amount >= 500 && !(apps.find(a => a.id === id) || {}).contract)
    .map(([appId, v]) => ({ appId, appName: (apps.find(a => a.id === appId) || {}).name || "", amount: v.amount, lines: v.lines }))
    .sort((a, b) => b.amount - a.amount);
  return { ...plan, learn, entity, otherEntities, spend: { from: spend.from, to: spend.to, months: spend.months, paidNoContract, unplaced: spend.unplaced.slice(0, 25) } };
}

module.exports = { detectKind, readPortfolio, readGl, readContractSheet, glSpend, readSources, planSources };
