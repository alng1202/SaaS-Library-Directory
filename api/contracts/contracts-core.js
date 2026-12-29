/**
 * Cloud App Directory — Northwind contract prices
 * -----------------------------------------------
 * What Northwind actually pays for an app, kept in the apps table's Contract Pricing column
 * (JSON text). It sits beside Pricing rather than inside it: Pricing is the vendor's public list,
 * re-scraped by the Re-check button and the backfill, and neither may ever erase a contract.
 *
 *   {
 *     v: 1,
 *     application: "Okta"                            the Application value it was imported under;
 *                                                    the next import matches on it, so a contract
 *                                                    mapped to an app by hand stays mapped
 *     vendor:      as in the contract file ("" when blank)
 *     reseller:    who Northwind buys it through, when not the vendor ("Clovity"); omitted otherwise
 *     start, end:  "YYYY-MM-DD" — the newest contract's start, and the last end of the lines below
 *     total:       contract value over the whole term (number) — every line added up
 *     yearly:      annual contract value (number | null) — every line added up
 *     lines:       only when more than one contract is running at once (Cobalt's two credit packs,
 *                  Jira's Clovity bundle plus a Product Discovery add-on): [{ start, end, total,
 *                  yearly, label, from }], `from` being where the line came from (see TRUST)
 *     bundle:      the directory apps one contract covers, when it covers several (["1Password", "Trelica"])
 *     billedTo:    with a bundle, the vendor billed ("Atlassian"): the price is the vendor's bill, not
 *                  the app's. An app with its own running contract keeps that instead (JPD's $487.50)
 *     currency:    "USD"
 *     source:      "import" | "renewal" | "manual"
 *     updatedAt:   ISO timestamp, updatedBy: admin email
 *     history:     earlier terms, newest first, same shape without `history` (at most 10)
 *   }
 *
 * Nothing that points back at the contract document is kept: no contract title, PO / reference
 * number, SaaS Manager status or file name. Uploaded contracts are deleted once their prices are
 * read, so a reference to one would point at nothing. CONTRACT_REFERENCE_FIELDS lists them, and
 * every write and read strips them, including from history and from rows saved before this rule.
 * A contract title is still read while importing (it names the product a reseller sold), but
 * only the product name it yields is stored, as a line's label.
 *
 * The term ending is the trigger for an audit: once `end` is in the past, the directory tags the
 * app "Contract expired" until someone renews it or imports a newer contract.
 *
 * IMPORT RULES (sources.js reads the files → planImport). Three kinds of file are read:
 *   SaaS Manager contract export (.xlsx / .csv)  per contract, with values Northwind agreed to
 *   the finance team's "Executed Contract Portfolio" (.pdf)  per vendor; values are line items summed WITHOUT
 *                                                quantities, so they can be far below the real total
 *   NetSuite GL detail (.xlsx)                   what was actually paid; checks prices, never sets them
 *   1. Rows for other entities are skipped. A row with a blank Entity counts as the import's entity.
 *   2. Rows with no contract value (NDAs, MNDAs) are skipped — they carry no price.
 *   3. Each row is matched to directory apps by, in order: the admin's pick in this import; a
 *      remembered pick or learned vendor (contract_aliases); a contract title naming several
 *      directory apps (a bundle, "1Password/Trelica"); the Application an app's contract was
 *      imported under; the app's name; the products a reseller's contract title names ("Clovity
 *      (JSM, Jira, Confluence)", "Cyderes (Splunk)"); then the vendor, when it sells exactly one
 *      directory app. A reseller's own name never matches an app. Anything else is left for the
 *      admin to pick, and the pick is remembered.
 *   4. Per app, every contract found (this import's rows and the app's stored one) is collected.
 *      Contracts with the same dates are one: the highest dollar value wins, and a row whose Entity
 *      says Northwind beats a blank one. Of contracts whose dates overlap, the most recent wins.
 *      Nothing is added together. Everything else is older and only listed.
 *   5. Warnings untick an app when its price looks wrong: a value that came only from the
 *      portfolio PDF and falls far below the previous term or the GL, a value over $2M a year, a
 *      contract not yet accepted, or one that already ended. A blank Entity, or a bigger
 *      overlapping contract set aside for a newer one, is warned about but left ticked.
 */
const { readXlsxRows } = require("./xlsx-read");

const CONTRACT_VERSION = 1;
const CONTRACT_REFERENCE_FIELDS = ["name", "reference", "status", "file"];
const HISTORY_LIMIT = 10;
const DAY = 86400000;

// How much a value from each place can be trusted when two places describe the same term.
// "current" is an app's stored line whose origin wasn't recorded (imported before lines existed).
const TRUST = { "saas-manager": 3, manual: 3, renewal: 3, current: 2, import: 2, portfolio: 1 };
// Two rows are the same contract when both ends are within this many days of each other.
const SAME_TERM_DAYS = 7;

// Companies Northwind buys other vendors' software through. Their own name never matches an app;
// the product is read from the contract title or the GL memo instead. Admin picks extend this.
const RESELLERS = ["Clovity", "Myriad360", "Bridge IT Consulting", "Cyderes", "ITsavvy", "Wursta", "Computer Technologies",
  "Kloud Stax", "Paragon Micro", "SHI International", "General Datatech", "Alchemy Technology Group", "CDW", "Carahsoft",
  "Insight Enterprises", "Softchoice", "Presidio", "Optiv", "GuidePoint Security", "Trace3", "Praecipio Consulting"];
// Short product names contract titles use.
const PRODUCT_NAMES = { jsm: "Jira Service Management", jpd: "Jira Product Discovery", fleetdm: "Fleet", m365: "Microsoft 365",
  o365: "Microsoft 365", gws: "Google Workspace", sfdc: "Salesforce" };

// Header aliases, matched case- and punctuation-insensitively. The first list entry is the
// SaaS Manager export's own header.
const COLUMNS = {
  application: ["Application", "App", "App Name"],
  vendor: ["Vendor"],
  name: ["Contract", "Contract name"],
  reference: ["PO number / ID", "Reference", "PO number", "Quote"],
  start: ["Start date", "Start"],
  end: ["End date", "End", "Renewal date"],
  total: ["Total contract value", "Total", "Contract total", "Contract value"],
  yearly: ["Annual contract value", "Annual", "Per year", "Yearly"],
  entity: ["Entity"],
  status: ["Status"],
  active: ["Active contract", "Active"],
  autoRenew: ["Automatic renewal", "Auto renew", "Auto-renew", "Auto"]
};
const key = s => String(s == null ? "" : s).toLowerCase().replace(/[^a-z0-9]/g, "");
// A company name without its legal suffix: "Okta, Inc." and "Okta" are the same vendor.
const CORP_SUFFIX = /\b(?:inc|incorporated|llc|l\.l\.c|ltd|limited|corp|corporation|co|company|plc|pbc|lp|llp|sa|ag|gmbh|pty|pvt|private|bv|nv)\b\.?/gi;
const vendorKey = s => key(String(s || "").replace(/\(.*?\)/g, " ").replace(/\bd\/b\/a\b.*$/i, "").replace(CORP_SUFFIX, " "));
// The live list: the seed above, replaced by vendor-contracts.js listResellers() (the seed plus
// admins' additions, minus their removals) before each import plans. A new reseller is data.
let resellerNames = [...RESELLERS], RESELLER_KEYS = RESELLERS.map(vendorKey);
function setResellers(names) { resellerNames = [...names]; RESELLER_KEYS = names.map(vendorKey).filter(Boolean); }
const isReseller = s => { const k = vendorKey(s); return !!k && RESELLER_KEYS.some(r => k === r || k.startsWith(r)); };

function parseCsv(text) {
  const rows = []; let row = [], field = "", quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c === '"' && text[i + 1] === '"') { field += '"'; i++; }
      else if (c === '"') quoted = false;
      else field += c;
    } else if (c === '"') quoted = true;
    else if (c === ",") { row.push(field); field = ""; }
    else if (c === "\n" || c === "\r") {
      if (c === "\r" && text[i + 1] === "\n") i++;
      row.push(field); rows.push(row); row = []; field = "";
    } else field += c;
  }
  if (field || row.length) { row.push(field); rows.push(row); }
  return rows.filter(r => r.some(v => String(v).trim()));
}

/** File bytes → array of raw row objects keyed by the file's own headers. */
async function readTable(buffer, filename) {
  if (/\.csv$/i.test(filename || "")) {
    const [head, ...rest] = parseCsv(buffer.toString("utf8").replace(/^﻿/, ""));
    return (rest || []).map(r => Object.fromEntries((head || []).map((h, i) => [h, r[i] == null ? "" : r[i]])));
  }
  const [head = [], ...rest] = readXlsxRows(buffer).filter(r => r.some(v => String(v).trim()));
  const names = head.map(h => String(h).trim());
  if (!names.some(h => COLUMNS.application.concat(COLUMNS.name).some(a => key(a) === key(h)))) {
    throw Object.assign(new Error("The first sheet has no Application or Contract column."), { status: 400 });
  }
  return rest.map(r => Object.fromEntries(names.map((h, i) => [h, r[i] == null ? "" : r[i]]).filter(([h]) => h)));
}

function toDate(v) {
  if (v instanceof Date) return isNaN(v) ? "" : v.toISOString().slice(0, 10);
  if (typeof v === "number" && v > 20000 && v < 80000) {   // Excel serial date in a CSV
    return new Date(Date.UTC(1899, 11, 30) + v * 86400000).toISOString().slice(0, 10);
  }
  const s = String(v || "").trim();
  let m = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/);
  if (m) return `${m[1]}-${m[2].padStart(2, "0")}-${m[3].padStart(2, "0")}`;
  m = s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);                 // US 9/30/2026
  if (m) return `${m[3]}-${m[1].padStart(2, "0")}-${m[2].padStart(2, "0")}`;
  return "";
}
function toMoney(v) {
  if (typeof v === "number") return isFinite(v) ? Math.round(v * 100) / 100 : null;
  const s = String(v || "").replace(/[$,\s]|USD/gi, "");
  if (!s) return null;
  const n = Number(s);
  return isFinite(n) ? Math.round(n * 100) / 100 : null;
}
const days = (a, b) => Math.round((Date.parse(b) - Date.parse(a)) / DAY);
const addDays = (iso, n) => new Date(Date.parse(iso) + n * DAY).toISOString().slice(0, 10);
/**
 * An auto-renewing contract keeps renewing on the same terms after the end SaaS Manager shows
 * (SimpleLegal renews yearly on its old terms; re-signing would reopen negotiations). Rolls
 * { start, end } forward a term at a time until it covers `today`. Unchanged when not ended.
 */
function rollAutoRenew(start, end, today) {
  if (!end || end >= today) return { start, end, rolled: false };
  const len = start ? Math.max(28, days(start, end)) : 365;
  let s = start || addDays(end, -len), e = end;
  while (e < today) { s = e; e = addDays(e, len); }
  return { start: s, end: e, rolled: true };
}
const round2 = n => Math.round(n * 100) / 100;
/** Per-year value of a term: the total for a year or less, otherwise spread over the years. */
function yearlyOf(total, start, end) {
  if (total == null) return null;
  const len = start && end ? days(start, end) + 1 : 0;
  return len > 400 ? round2(total / (len / 365.25)) : total;
}

/**
 * What a contract title says about the product. "Clovity (JSM, Jira, Confluence, JPD, Importer):
 * Northwind (2026-2027)" → head "Clovity", products [Jira Service Management, Jira, Confluence,
 * Jira Product Discovery, Importer]; "1Password/Trelica: Northwind" → head "1Password/Trelica",
 * products [1Password, Trelica]. Years, "(NDA)", "(For-profit_…)" and "Northwind" are not products.
 */
const NOT_PRODUCT = /^(?:m?nda|msa|sow|for-?profit.*|non-?profit.*|\d{4}(?:\s*-\s*\d{4})?|.*northwind.*|\d+[- ]?months?|\d+\s*credits?|cloud|renewal|phase\s*\d.*|fka\b.*|d\/b\/a.*)$/i;
function productsFromTitle(title) {
  const t = String(title || "").replace(/\s+/g, " ").trim();
  if (!t) return { head: "", products: [] };
  // The head is what comes before ":" or " - " (whichever first), keeping any (…) attached to it.
  const head = t.split(/:\s|\s[-–—]\s/)[0].trim();
  const parens = [...head.matchAll(/\(([^)]*)\)/g)].map(m => m[1]);
  const bare = head.replace(/\(.*?\)/g, " ").replace(/\s+/g, " ").trim();
  const split = s => s.split(/\s*(?:,|\/|&|\band\b|\+)\s*/i).map(x => x.trim()).filter(Boolean);
  const products = [];
  for (const p of parens.flatMap(split)) if (!NOT_PRODUCT.test(p)) products.push(PRODUCT_NAMES[key(p)] || p);
  // "1Password/Trelica" names two products in the head itself.
  if (/\//.test(bare) && !isReseller(bare)) for (const p of split(bare)) if (!NOT_PRODUCT.test(p)) products.push(PRODUCT_NAMES[key(p)] || p);
  return { head: bare, products: [...new Set(products)] };
}

/** Raw SaaS Manager rows → normalised contract rows (every entity), plus counts of what was skipped. */
function normaliseRows(raw, { file = "" } = {}) {
  const pick = (r, field) => {
    for (const alias of COLUMNS[field]) {
      const k = Object.keys(r).find(h => key(h) === key(alias));
      if (k !== undefined) return r[k];
    }
    return "";
  };
  const skipped = { noValue: 0, noDates: 0 };
  const rows = [];
  raw.forEach((r, i) => {
    // Every entity's rows are read; assignEntities() settles the blank ones and planSources keeps
    // the import's own entity. (Skipping blanks dropped real Northwind contracts: GitHub, Slack.)
    const rowEntity = String(pick(r, "entity") || "").trim();
    const total = toMoney(pick(r, "total"));
    if (!total) { skipped.noValue++; return; }
    const start = toDate(pick(r, "start")), end = toDate(pick(r, "end"));
    if (!end) { skipped.noDates++; return; }
    const name = String(pick(r, "name") || "").trim();
    const vendor = String(pick(r, "vendor") || "").trim();
    const application = String(pick(r, "application") || "").trim() || vendor;
    const activeRaw = String(pick(r, "active") || "").trim().toLowerCase();
    // Auto-renewing: SaaS Manager's flag, or Jennifer's convention of "auto-renew" in the title.
    const autoRenew = /^yes$/i.test(String(pick(r, "autoRenew") || "").trim()) || /auto[- ]?renew/i.test(name);
    const title = productsFromTitle(name);
    // Bought through a reseller when the title starts with one ("Clovity (…)", "Cyderes (Splunk)")
    // or the vendor or Application is one.
    const reseller = [title.head, vendor, application].find(isReseller) || "";
    rows.push({
      row: i + 2, kind: "saas-manager", file, entity: rowEntity,
      // Some contracts have no Application (a Boomi renewal still in Review); fall back to what
      // the row does say, so it can still be matched or mapped. A contract title is only borrowed
      // for matching: applicationFromName tells the writers not to store it.
      application: application || name,
      applicationFromName: !application && !!name,
      vendor, name, reference: String(pick(r, "reference") || "").trim(),
      reseller: reseller ? resellerNames.find(x => vendorKey(reseller).startsWith(vendorKey(x))) || reseller : "",
      products: title.products, titleHead: title.head,
      start, end, total, yearly: toMoney(pick(r, "yearly")) ?? yearlyOf(total, start, end),
      active: activeRaw === "yes" ? true : activeRaw === "no" ? false : null, autoRenew,
      status: String(pick(r, "status") || "").trim()
    });
  });
  return { rows, skipped };
}

/**
 * Which entity each contract row belongs to. A SaaS Manager row that names its Entity is taken as
 * written, and teaches its Application and vendor that entity. A row without one (a blank Entity,
 * or any of the finance team's rows, which never say) gets, in order: a remembered answer (contract_aliases
 * "entity:<label>"); the entity of the SaaS Manager contract with the same dates and vendor; the
 * one entity its Application or vendor has on every other row; else `fallback`, marked "assumed".
 * Sets row.entity and row.entitySource ("file" | "remembered" | "same contract" | "learned" |
 * "assumed"). Returns { learn: [{ label, entity }] } — labels whose stated rows all agree.
 */
function assignEntities(rows, { aliases = {}, fallback = "Northwind" } = {}) {
  const seen = {};   // label key → Set of entities stated on its rows
  const note = (label, entity) => { const k = key(label); if (k) (seen[k] = seen[k] || new Set()).add(entity); };
  const stated = rows.filter(r => r.entity);
  for (const r of stated) { r.entitySource = "file"; note(r.application, r.entity); if (r.vendor) note("v:" + vendorKey(r.vendor), r.entity); }
  const only = k => seen[k] && seen[k].size === 1 ? [...seen[k]][0] : "";
  for (const r of rows.filter(x => !x.entity)) {
    const remembered = (aliases["entity:" + key(r.application)] || aliases["entity:" + vendorKey(r.vendor)] || {}).entity;
    const twins = [...new Set(stated.filter(x => sameTerm(x, r) && vendorKey(x.vendor) === vendorKey(r.vendor)).map(x => x.entity))];
    const learned = only(key(r.application)) || (r.vendor ? only(key("v:" + vendorKey(r.vendor))) : "");
    [r.entity, r.entitySource] = remembered ? [remembered, "remembered"] : twins.length === 1 ? [twins[0], "same contract"]
      : learned ? [learned, "learned"] : [fallback, "assumed"];
  }
  const learn = [];
  for (const r of stated) {
    if (r.applicationFromName) continue;   // a borrowed contract title is never stored
    const e = only(key(r.application));
    if (e && !learn.some(l => key(l.label) === key(r.application)) && !aliases["entity:" + key(r.application)]) learn.push({ label: r.application, entity: e });
  }
  return { learn };
}

const words = s => String(s || "").toLowerCase().replace(/\(.*?\)/g, " ").split(/[^a-z0-9]+/).filter(Boolean);
const containsRun = (hay, needle) => {
  if (!needle.length || needle.length > hay.length) return false;
  for (let i = 0; i + needle.length <= hay.length; i++) if (needle.every((w, j) => hay[i + j] === w)) return true;
  return false;
};

/** Name rules for one label: exact name, name with "(…)" / " - …" removed, then whole-word containment. */
function byName(label, apps) {
  const k = key(label);
  if (!k) return { ids: [], candidates: [] };
  const exact = apps.filter(a => key(a.name) === k);
  if (exact.length === 1) return { ids: [exact[0].id], candidates: [], how: "name" };
  const trimmed = key(String(label).replace(/\(.*?\)/g, "").replace(/\s[-–—:]\s.*$/, ""));
  const near = apps.filter(a => trimmed && key(a.name) === trimmed);
  if (near.length === 1) return { ids: [near[0].id], candidates: [], how: "name" };
  const rw = words(label);
  const loose = apps.filter(a => {
    const aw = words(a.name);
    const run = aw.length <= rw.length ? containsRun(rw, aw) && aw : containsRun(aw, rw) && rw;
    return run && run.join("").length >= 4;
  });
  if (loose.length === 1) return { ids: [loose[0].id], candidates: [], how: "partial name" };
  return { ids: [], candidates: loose.map(a => a.id) };
}

/** Directory apps whose Vendor field names this company, when it's a single app. */
function byVendor(vendor, apps, vendorApps = {}) {
  const vk = vendorKey(vendor);
  if (!vk || isReseller(vendor)) return { ids: [], candidates: [] };
  const learned = vendorApps[vk];
  if (learned && learned.length === 1) return { ids: learned, candidates: [], how: "vendor" };
  const own = apps.filter(a => a.vendor && vendorKey(a.vendor) === vk);
  if (own.length === 1) return { ids: [own[0].id], candidates: [], how: "vendor" };
  const named = byName(vk, apps.filter(a => vendorKey(a.name) === vk));
  if (named.ids.length) return { ...named, how: "vendor" };
  return { ids: [], candidates: [...new Set([...(learned || []), ...own.map(a => a.id)])] };
}

/**
 * Which directory apps a contract row belongs to (rule 3). Returns { ids, candidates, how, skip }:
 * `ids` the apps it was matched to (several for a bundle, or when they share an imported
 * Application), `candidates` near misses to offer when it matched nothing for certain, `skip` a
 * remembered "not in the directory" / "not software" answer. `map` is { label: appId | [appIds] |
 * "skip" } for this import's own picks; `aliases` the remembered ones, keyed by key(label):
 * { ids: [...] } or { skip: "reason" }. `vendorApps` { vendorKey: [appIds] } learned this import.
 */
function matchRow(row, apps, map = {}, aliases = {}, vendorApps = {}) {
  const k = key(row.application);
  // The vendor stands in for the app only when the row names nothing more specific: the finance team's
  // vendor-only rows, a reseller's Application, or an Application sharing a word with the vendor
  // ("Lucid Suite" by Lucid Software). "Tableau Cloud" by Salesforce is not Salesforce Enterprise.
  const vw = new Set(words(vendorKey(row.vendor) ? String(row.vendor).replace(CORP_SUFFIX, " ") : ""));
  const vendorStandsIn = row.kind === "portfolio" || !row.application || key(row.application) === key(row.vendor)
    || isReseller(row.application) || words(row.application).some(w => w.length >= 4 && vw.has(w));
  const labels = [row.application, vendorStandsIn ? row.vendor : ""].filter(Boolean);
  // An explicit mapping (the admin's pick, or the script's --map) beats every name rule.
  const mapped = Object.entries(map).find(([from]) => key(from) === k);
  if (k && mapped) return mapped[1] === "skip" ? { ids: [], candidates: [], how: "", skip: "picked" } : { ids: [].concat(mapped[1]), candidates: [], how: "mapped" };
  const remembered = aliases[k];
  if (k && remembered) {
    if (remembered.skip) {
      // "Not in the directory yet" stops counting once an app by that name exists.
      const now = remembered.skip === "not in directory" ? byName(row.application, apps) : { ids: [] };
      if (!now.ids.length) return { ids: [], candidates: [], how: "", skip: remembered.skip };
    } else {
      const ids = remembered.ids.filter(id => apps.some(a => a.id === id));
      if (ids.length) return { ids, candidates: [], how: "remembered" };
    }
  }
  // the finance team's rows name only a company: "Adobe Inc." is not the app called Adobe. Vendor rules only
  // (planImport tries the same-term match with this import's contracts first).
  if (row.kind === "portfolio") {
    const v = byVendor(row.vendor, apps, vendorApps);
    return v.ids.length ? { ...v, candidates: [] } : { ids: [], candidates: v.candidates, how: "" };
  }
  // A title naming two or more directory apps is a bundle: one contract covering them all.
  // Each product named in the title: a remembered match first ("JSM" → Jira Service Management, set
  // in Import rules), then the name rules.
  const productIds = p => { const r = aliases[key(p)]; const ids = r && r.ids ? r.ids.filter(id => apps.some(a => a.id === id)) : [];
    return ids.length ? ids : byName(p, apps).ids; };
  const productHits = [...new Set((row.products || []).flatMap(productIds))];
  if (productHits.length > 1 && !(row.products || []).some(p => isReseller(p))) return { ids: productHits, candidates: [], how: "bundle" };
  // An app with exactly this name beats an earlier import's mapping: that mapping was made when no
  // such app existed (Jira Product Discovery's add-on sat on Jira until the JPD app was added).
  const exact = apps.filter(a => key(a.name) === k);
  if (k && exact.length === 1) return { ids: [exact[0].id], candidates: [], how: "name" };
  const byContract = apps.filter(a => a.contract && key(a.contract.application) === k);
  if (k && byContract.length) return { ids: byContract.map(a => a.id), candidates: [], how: "earlier import" };
  // A reseller's name ("Myriad360, LLC", "Clovity") says nothing about the app.
  const own = isReseller(row.application) ? { ids: [], candidates: [] } : byName(row.application, apps);
  if (own.ids.length) return { ...own, candidates: [] };
  if (productHits.length === 1) return { ids: productHits, candidates: [], how: row.reseller ? "reseller product" : "product" };
  // The title's own head ("Boomi" in "Boomi - Northwind (2026-2027)", a row with no Application).
  if (row.titleHead && key(row.titleHead) !== k && !isReseller(row.titleHead)) {
    const head = byName(row.titleHead, apps);
    if (head.ids.length) return { ...head, candidates: [], how: "contract title" };
  }
  for (const label of labels.slice(1)) {
    const v = byVendor(label, apps, vendorApps);
    if (v.ids.length) return { ...v, candidates: [] };
  }
  const candidates = [...new Set([...own.candidates, ...(row.products || []).flatMap(p => byName(p, apps).candidates),
    ...labels.flatMap(l => byVendor(l, apps, vendorApps).candidates)])];
  return { ids: [], candidates, how: "" };
}

/** A contract row → the stored Contract Pricing object (without history). */
function contractFromRow(row, { source = "import", by = "" } = {}) {
  return {
    v: CONTRACT_VERSION, application: row.applicationFromName ? "" : row.application || "", vendor: row.vendor || "",
    start: row.start || "", end: row.end || "",
    total: row.total, yearly: row.yearly == null ? null : row.yearly, currency: "USD",
    source, updatedAt: new Date().toISOString(), updatedBy: by
  };
}

/** Drop every field that points back at the contract document, history included. */
function withoutReferences(c) {
  if (!c || typeof c !== "object") return c;
  const out = { ...c };
  for (const f of CONTRACT_REFERENCE_FIELDS) delete out[f];
  if (Array.isArray(out.history)) out.history = out.history.map(withoutReferences);
  if (Array.isArray(out.lines)) out.lines = out.lines.map(withoutReferences);
  return out;
}

function parseContract(raw) {
  if (!raw) return null;
  try { const c = typeof raw === "string" ? JSON.parse(raw) : raw; return c && typeof c === "object" ? withoutReferences(c) : null; }
  catch (e) { return null; }
}

/** Replace an app's contract, pushing the one it supersedes onto history. */
function withHistory(next, prev) {
  next = withoutReferences(next);
  if (!prev) return { ...next, history: [] };
  const { history = [], ...prevTerm } = withoutReferences(prev);
  const same = prevTerm.start === next.start && prevTerm.end === next.end && prevTerm.total === next.total;
  return { ...next, history: same ? history : [prevTerm, ...history].slice(0, HISTORY_LIMIT) };
}

/** An app's stored contract as plan lines: its own lines, or the contract itself as one line. */
function currentLines(c) {
  if (!c || !c.end) return [];
  const own = Array.isArray(c.lines) && c.lines.length ? c.lines : [{ start: c.start, end: c.end, total: c.total, yearly: c.yearly, label: c.application || "" }];
  return own.map(l => {
    const from = l.from || (c.source === "import" ? "current" : c.source || "current");
    return { start: l.start || "", end: l.end, total: l.total, yearly: l.yearly ?? yearlyOf(l.total, l.start, l.end), label: l.label || "",
      from, trust: TRUST[from] || 2, current: true, active: null, autoRenew: !!c.autoRenew, shared: !!(l.shared || (c.bundle && !c.lines)) };
  });
}

const sameTerm = (a, b) => a.start && b.start && Math.abs(days(a.start, b.start)) <= SAME_TERM_DAYS && Math.abs(days(a.end, b.end)) <= SAME_TERM_DAYS;
/** A contract line's identity across re-plans, for the admin's Compare pick: source, term and value. */
const lineKey = l => [l.from, l.start || "", l.end || "", l.total ?? ""].join("|");

/**
 * One app's lines → its current contract (rule 4). Returns { lines (the running set, newest
 * first), older (everything else), merged } where `merged` lists lower-trust lines folded into a
 * line with the same term. `chosen` is a lineKey the admin picked in Compare: that line is the
 * contract, whatever the rules would pick, and every other line is kept as older.
 */
function currentSet(lines, chosen = "") {
  // Import rules, kept simple while contracts are Northwind-only:
  //   Same dates → one contract: the highest dollar value wins. A row whose Entity says Northwind
  //     beats a blank one at the same value. (Cobalt's 33- and 5-credit packs share dates: $68,805.)
  //   Overlapping dates → the most recent contract wins; nothing is added together.
  const kept = [], merged = [];
  const sorted = [...lines].sort((a, b) => (b.total || 0) - (a.total || 0) || entityRank(b) - entityRank(a) || b.trust - a.trust);
  for (const l of sorted) {
    const twin = kept.find(k => sameTerm(k, l));
    if (twin) { merged.push({ line: l, into: twin }); continue; }
    kept.push(l);
  }
  kept.sort((a, b) => (b.start || "").localeCompare(a.start || "") || (b.total || 0) - (a.total || 0));
  const pick = chosen && lines.find(l => lineKey(l) === chosen);
  if (pick) return { lines: [pick], older: [...kept, ...merged.map(m => m.line)].filter(l => l !== pick), merged: [] };
  const [anchor, ...older] = kept;
  return { lines: anchor ? [anchor] : [], older, merged };
}
// Explicit Northwind entity 2, blank or unknown 1 (stored lines: they passed an earlier import).
const entityRank = l => l.row && l.row.entitySource === "file" ? 2 : 1;
const isTyped = l => l.current && (l.from === "manual" || l.from === "renewal");

/** Who a multi-app contract bills: the vendor its apps share in the directory, else the row's vendor. */
function billedVendor(ids, row, apps) {
  const vendors = [...new Set(apps.filter(a => ids.includes(a.id)).map(a => a.vendor).filter(Boolean))];
  return vendors.length === 1 ? vendors[0] : String(row.vendor || "").replace(CORP_SUFFIX, "").replace(/[\s,.]+$/, "").trim() || "Vendor";
}
const money = n => n == null ? "" : "$" + Number(n).toLocaleString("en-US", { minimumFractionDigits: 0, maximumFractionDigits: 2 });
const SOURCE_NAMES = { "saas-manager": "SaaS Manager", portfolio: "the finance team's portfolio", current: "an earlier import", manual: "a hand-entered term", renewal: "a renewal" };

/**
 * Plan an import. `rows` are normalised rows from any number of files; `apps` is
 * [{ id, name, vendor, contract }]. Returns { items, learn, unmatched }:
 *   items: one per app the import touches —
 *     { appId, appName, action: "new" | "update" | "unchanged", how, contract (proposed, no
 *       history), current, lines, older, merged, flags: [{ level: "warn"|"info", text }], tick, paid }
 *   unmatched: rows matched to no app — { row, candidates, skip } (skip: a remembered answer)
 *   learn: aliases worth remembering if the admin applies — [{ label, ids, how }]
 * `opts.spend` is GL spend per app ({ appId: { amount, lines } }) from sources.glSpend.
 * `opts.choose` is the admin's Compare picks, { appId: lineKey }: that contract replaces the rules' pick.
 */
function planImport(rows, apps, { map = {}, aliases = {}, spend = null, vendorContracts = [], choose = {}, today = new Date().toISOString().slice(0, 10) } = {}) {
  const byId = new Map(apps.map(a => [a.id, a]));
  const matched = new Map();   // appId → rows priced for that app alone (product prices)
  const bundles = [];          // rows billed to a vendor for several apps (vendor prices): { row, ids, how }
  const unmatched = [], learn = [];
  const vendorApps = {};
  const add = (row, ids, how) => {
    if (ids.length > 1 && how === "bundle") { bundles.push({ row, ids, how }); return; }
    for (const id of ids) (matched.get(id) || matched.set(id, []).get(id)).push({ row, how });
  };
  // Contract rows first, so the vendors they teach can place the portfolio's vendor-only rows.
  const ordered = [...rows].sort((a, b) => (TRUST[b.kind] || 0) - (TRUST[a.kind] || 0));
  const later = [];
  for (const row of ordered) {
    if (row.kind === "portfolio") { later.push({ row }); continue; }
    const m = matchRow(row, apps, map, aliases, vendorApps);
    if (m.ids.length) {
      add(row, m.ids, m.how);
      // A one-app, non-reseller vendor teaches vendor → app (Formagrid, Inc. → Airtable).
      if (row.kind === "saas-manager" && m.ids.length === 1 && row.vendor && !isReseller(row.vendor)) {
        const vk = vendorKey(row.vendor), list = vendorApps[vk] || (vendorApps[vk] = []);
        if (!list.includes(m.ids[0])) list.push(m.ids[0]);
      }
    } else if (m.skip) unmatched.push({ row, candidates: [], skip: m.skip });
    else later.push({ row, m });
  }
  // A vendor-only row whose term is exactly one already-matched contract's (same vendor) is that
  // app's; then the admin's picks, remembered answers and vendor rules.
  for (const { row } of later) {
    const vk = vendorKey(row.vendor || row.application);
    // the finance team's row echoing a vendor contract's dates belongs to that vendor contract (AgileBits' quotes
    // under 1Password/Trelica, Atlassian's under Clovity's contract), from this import or stored.
    const bundleTwins = bundles.filter(b => b.row.kind !== "portfolio" && sameTerm(b.row, row) && vendorKey(b.row.vendor) === vk);
    // Stored ones by dates: the one whose vendor matches, else the only one with those dates
    // (a vendor contract is named for the billed vendor, "1Password", while Finance says "AgileBits Inc.").
    const sameDates = vendorContracts.filter(v => v.contract && sameTerm(v.contract, row));
    const byName = sameDates.filter(v => [v.vendor, v.name].some(n => vendorKey(n) && vk.startsWith(vendorKey(n))));
    const storedVc = byName.length ? byName : sameDates;
    if (bundleTwins.length === 1) { bundles.push({ row, ids: bundleTwins[0].ids, how: "same term" }); continue; }
    if (!bundleTwins.length && storedVc.length === 1) { bundles.push({ row, ids: storedVc[0].appIds, how: "same term", vc: storedVc[0] }); continue; }
    const twins = [...new Set([...matched.values()].flat().filter(x => x.row.kind !== "portfolio" && sameTerm(x.row, row) && vendorKey(x.row.vendor) === vk).map(x => x.row))];
    const sameApps = twins.length === 1 ? [...matched.entries()].filter(([, list]) => list.some(x => x.row === twins[0])).map(([id]) => id) : [];
    const stored = apps.filter(a => currentLines(a.contract).some(l => sameTerm(l, row)) && vendorKey(a.contract.vendor || a.vendor) === vk).map(a => a.id);
    const ids = [...new Set(sameApps.length ? sameApps : stored)];
    const m = matchRow(row, apps, map, aliases, vendorApps);
    if (m.how === "mapped" || m.skip) { if (m.ids.length) add(row, m.ids, m.how); else unmatched.push({ row, candidates: [], skip: m.skip }); }
    else if (ids.length === 1 || (sameApps.length > 1 && ids.length === sameApps.length)) add(row, ids, "same term");
    else if (m.ids.length) add(row, m.ids, m.how);
    else unmatched.push({ row, candidates: [...new Set([...ids, ...m.candidates])], skip: "" });
  }
  // Vendors learned this import, for the admin to keep (they place next year's portfolio rows).
  for (const [vk, ids] of Object.entries(vendorApps)) {
    // Not a vendor with several directory apps (Adobe, Salesforce, Atlassian): its next row could be any of them.
    if (ids.length !== 1 || aliases[vk] || apps.filter(a => a.vendor && vendorKey(a.vendor) === vk).length > 1) continue;
    const vendor = rows.find(r => vendorKey(r.vendor) === vk && r.kind === "saas-manager").vendor;
    learn.push({ label: vendor, ids, how: "vendor" });
  }

  const items = [];
  for (const [appId, hits] of matched) {
    const app = byId.get(appId);
    if (!app) continue;
    const fresh = hits.map(({ row, how }) => ({
      start: row.start, end: row.end, total: row.total, yearly: row.yearly ?? yearlyOf(row.total, row.start, row.end),
      label: row.applicationFromName ? "" : (row.products && row.products.length === 1 && row.reseller ? row.products[0] : row.application) || "",
      from: row.kind, trust: TRUST[row.kind] || 1, kind: row.kind, file: row.file, active: row.active, status: row.status || "", entity: row.entity || "", autoRenew: !!row.autoRenew,
      reseller: row.reseller || "", vendor: row.vendor || "", application: row.applicationFromName ? "" : row.application,
      how, row
    }));
    const current = app.contract || null;
    const chosen = typeof choose[appId] === "string" ? choose[appId] : "";
    const { lines, older, merged } = currentSet([...fresh, ...currentLines(current)], chosen);
    const picked = !!chosen && lineKey(lines[0] || {}) === chosen;
    if (!lines.length) continue;
    const newest = lines[0];
    const total = round2(lines.reduce((s, l) => s + (l.total || 0), 0));
    const yearly = round2(lines.reduce((s, l) => s + (l.yearly ?? yearlyOf(l.total, l.start, l.end) ?? 0), 0));
    const roll = newest.autoRenew ? rollAutoRenew(newest.start, newest.end, today) : { start: newest.start, end: newest.end, rolled: false };
    const end = roll.end;
    const contract = {
      v: CONTRACT_VERSION,
      // The newest fresh line names the contract; a stored-only set keeps the stored name.
      application: (lines.find(l => !l.current) || {}).application || (current && current.application) || "",
      vendor: (lines.find(l => !l.current && l.vendor) || {}).vendor || (current && current.vendor) || "",
      ...(lines.some(l => l.reseller) ? { reseller: lines.find(l => l.reseller).reseller } : current && current.reseller ? { reseller: current.reseller } : {}),
      start: roll.start || "", end, total, yearly, currency: "USD",
      ...(newest.autoRenew ? { autoRenew: true } : {}),
      // `shared` marks a bundle's line, so totals across apps count it once.
      ...(lines.length > 1 ? { lines: lines.map(l => ({ start: l.start, end: l.end, total: l.total, yearly: l.yearly, label: l.label, from: l.from, ...(l.bundle || l.shared ? { shared: true } : {}) })) } : {}),
      source: "import"
    };
    const touched = lines.some(l => !l.current);
    const same = current && current.start === contract.start && current.end === contract.end && Math.abs((current.total || 0) - total) < 0.01
      && (current.lines || []).length === (contract.lines || []).length && !!current.autoRenew === !!contract.autoRenew;
    const action = !current ? "new" : !touched || same ? "unchanged" : "update";

    const flags = [];
    const warn = text => flags.push({ level: "warn", text }), info = text => flags.push({ level: "info", text });
    if (picked) info(`You picked this contract in Compare (${SOURCE_NAMES[newest.from] || newest.from}); the import rules would pick another`);
    if (current && contract.autoRenew && !current.autoRenew && current.start === contract.start && current.end === contract.end) info("Same term; marks it as auto-renewing");
    if (roll.rolled) info(`Auto-renews on the same terms: the contract shows it ending ${newest.end}, so it's carried to ${roll.start} → ${roll.end} at the same price`);
    else if (newest.autoRenew) info("Auto-renews");
    if (contract.reseller) info(`Bought through ${contract.reseller}`);

    if (lines.some(l => !l.current && l.status && !/^accepted$/i.test(l.status))) warn(`Not accepted yet in SaaS Manager (${lines.find(l => l.status && !/^accepted$/i.test(l.status)).status})`);
    const lowTrust = lines.filter(l => l.from === "portfolio");
    if (lowTrust.length) warn(`${lowTrust.length === lines.length ? "Price" : "Part of the price"} comes only from the finance team's portfolio, which sums line items without quantities`);
    const unpriced = lowTrust.reduce((n, l) => n + ((l.row && l.row.unpriced) || 0), 0);
    if (unpriced) warn(`${unpriced} line item${unpriced === 1 ? " has" : "s have"} no price in the finance team's portfolio, so the total is incomplete`);
    const prevYearly = current && current.end < (newest.start || "9999") ? current.yearly ?? current.total : null;
    const lastTerm = older.find(l => l.end <= (newest.start || l.end) && l.from !== "portfolio");
    const before = prevYearly ?? (lastTerm ? lastTerm.yearly : null);
    if (before && yearly < before * 0.4) warn(`Big drop from the previous term (${money(before)}/yr → ${money(yearly)}/yr): check the newest contract isn't an add-on`);
    if (yearly > 2e6) warn(`Over $2M a year: check the value`);
    // A bigger contract that ended recently with nothing replacing it is a renewal the files don't have.
    const lapsed = older.filter(l => l.end < today && l.end >= (roll.start || newest.start) && (l.yearly || 0) > yearly * 2);
    if (lapsed.length) warn(`A larger contract (${money(lapsed[0].yearly)}/yr) ended ${lapsed[0].end} with no renewal in these files`);
    if (end < today) warn(`Ended ${end}: no newer contract in these files`);
    // A stored value for the same term that this import would change. Splunk's $108,323 (worked
    // out from the GL) against SaaS Manager's $20,000 needs a person to choose, not a rule.
    for (const m of merged) {
      const [stored, other] = m.line.current ? [m.line, m.into] : m.into.current ? [m.into, m.line] : [null, null];
      if (!stored || Math.abs((stored.total || 0) - (other.total || 0)) <= Math.max(1, 0.01 * (stored.total || 0))) continue;
      if (other === m.into) info(`Same dates, higher value: ${money(stored.total)} stored → ${money(other.total)} (${SOURCE_NAMES[other.from] || other.from})`);
      else info(`${SOURCE_NAMES[other.from] || other.from} lists ${money(other.total)} for the same dates; kept the higher stored ${money(stored.total)}`);
    }
    // A stored line no file confirms, kept beside fresh ones (often the finance team's numbers from an earlier import).
    const unconfirmed = lines.filter(l => l.current && l.from === "current" && !merged.some(m => m.into === l || m.line === l));
    if (unconfirmed.length && lines.some(l => !l.current)) info(`Keeps ${unconfirmed.map(l => `${money(l.total)} (${l.start} → ${l.end})`).join(", ")} from an earlier import that isn't in these files`);
    // An admin's typed term beside an imported contract still running: say what the files say.
    const typed = lines.find(isTyped);
    const running = typed && older.find(l => !l.current && l.end >= today && l.from !== "portfolio");
    if (running) info(`Kept the price entered by hand (${money(typed.yearly)}/yr). ${SOURCE_NAMES[running.from]} has ${money(running.yearly)}/yr running to ${running.end}`);
    if (action === "new" && end < today) info("Already ended: adding it tags the app Contract expired");
    // Entity check: only Northwind's contracts are imported for now.
    const es = !newest.current && newest.row ? newest.row.entitySource : "";
    if (es === "assumed") warn(`No entity on this contract and nothing to learn it from; counted as ${newest.row.entity}. Check it`);
    else if (es && es !== "file") info(`Entity ${newest.row.entity}: ${es === "remembered" ? "remembered from an earlier import" : es === "same contract" ? "from the SaaS Manager contract with the same dates" : "learned from this app's other contracts"}`);
    // The most recent contract wins over an overlapping one, even a bigger one: say so.
    const bigger = older.find(l => l.end >= (newest.start || "") && (l.yearly || 0) > yearly * 1.5 && l.from !== "portfolio");
    if (bigger) warn(`A larger overlapping contract (${money(bigger.yearly)}/yr, ${bigger.start} → ${bigger.end}) was set aside for ${picked ? "your pick" : "this newer one"}`);
    const paid = spend && spend[appId] ? spend[appId] : null;
    // GL spend per year next to the contract's: far apart is worth a look, and when the price came
    // from the finance team's portfolio and the GL paid much more, the portfolio value is the suspect one.
    const paidYear = paid && paid.amount > 0 ? paid.amount * 12 / (paid.months || 12) : 0;
    const paidHigh = paidYear && yearly && paidYear > yearly * 1.6;
    if (paidYear && (paidHigh || paidYear < yearly * 0.4)) (paidHigh && lowTrust.length ? warn : info)(`GL shows ${money(Math.round(paid.amount))} paid in ${paid.months} months vs ${money(yearly)}/yr in the contract`);
    const doubtful = (lowTrust.length && (unpriced || paidHigh || flags.some(f => /Big drop/.test(f.text))))
      || flags.some(f => /Over \$2M|Not accepted/.test(f.text))
      || (action === "new" && end < today);
    items.push({
      appId, appName: app.name, action, how: (hits.find(h => h.row === newest.row) || hits[0]).how,
      contract, current, flags, paid,
      // An admin's Compare pick is their decision, so it's ticked even when a rule doubts it.
      tick: (action === "new" || action === "update") && (picked || !doubtful), picked,
      lines: lines.map(stripRow), older: older.map(stripRow), merged: merged.map(m => ({ line: stripRow(m.line), into: stripRow(m.into) }))
    });
  }
  items.sort((a, b) => a.appName.localeCompare(b.appName));

  // Vendor prices: rows covering several apps, grouped into one vendor contract each — the stored
  // one covering most of the same apps, else a new one. Same rules as product prices.
  const vendorItems = [], groups = [];
  for (const b of bundles) {
    const ids = [...b.ids].sort();
    const overlap = v => v.appIds.filter(id => ids.includes(id)).length;
    const vc = b.vc || vendorContracts.filter(v => overlap(v) * 2 >= Math.min(ids.length, v.appIds.length) && overlap(v) > 0).sort((x, y) => overlap(y) - overlap(x))[0] || null;
    let g = groups.find(x => (vc && x.vc === vc) || (!vc && !x.vc && x.ids.join() === ids.join()));
    if (!g) groups.push(g = { ids, vc, hits: [] });
    g.hits.push(b);
  }
  for (const g of groups) {
    const lead = (g.hits.find(h => h.row.kind !== "portfolio") || g.hits[0]).row;
    const fresh = g.hits.map(({ row, how }) => ({
      start: row.start, end: row.end, total: row.total, yearly: row.yearly ?? yearlyOf(row.total, row.start, row.end),
      label: row.application || "", from: row.kind, trust: TRUST[row.kind] || 1, kind: row.kind, active: row.active, autoRenew: !!row.autoRenew,
      status: row.status || "", reseller: row.reseller || "", vendor: row.vendor || "", how, row
    }));
    const current = g.vc && g.vc.contract;
    const { lines, older, merged } = currentSet([...fresh, ...currentLines(current)]);
    if (!lines.length) continue;
    const newest = lines[0];
    const vroll = newest.autoRenew ? rollAutoRenew(newest.start, newest.end, today) : { start: newest.start, end: newest.end, rolled: false };
    const vyearly = newest.yearly ?? yearlyOf(newest.total, newest.start, newest.end);
    const contract = { v: CONTRACT_VERSION, start: vroll.start || "", end: vroll.end, total: newest.total, yearly: vyearly,
      currency: "USD", source: "import", ...(newest.autoRenew ? { autoRenew: true } : {}) };
    const appIds = [...new Set([...(g.vc ? g.vc.appIds : []), ...g.ids])];
    const action = !g.vc ? "new" : newest.current || (current && current.start === contract.start && current.end === contract.end && Math.abs((current.total || 0) - contract.total) < 0.01 && !!current.autoRenew === !!contract.autoRenew) ? "unchanged" : "update";
    const flags = [];
    const warn = text => flags.push({ level: "warn", text }), info = text => flags.push({ level: "info", text });
    if (vroll.rolled) info(`Auto-renews on the same terms: the contract shows it ending ${newest.end}, so it's carried to ${vroll.start} → ${vroll.end} at the same price`);
    if (newest.from === "portfolio") warn("Price comes only from the finance team's portfolio, which sums line items without quantities");
    if (!newest.current && newest.status && !/^accepted$/i.test(newest.status)) warn(`Not accepted yet in SaaS Manager (${newest.status})`);
    if (contract.end < today) warn(`Ended ${contract.end}: no newer contract in these files`);
    for (const m of merged) if (m.into.current && !m.line.current && Math.abs(m.line.total - m.into.total) > 1) info(`${SOURCE_NAMES[m.line.from] || m.line.from} lists ${money(m.line.total)} for the same dates; kept the higher ${money(m.into.total)}`);
    const reseller = (lines.find(l => l.reseller) || {}).reseller || (g.vc && g.vc.reseller) || lead.reseller || "";
    vendorItems.push({
      kind: "vendor", id: g.vc ? g.vc.id : "", name: g.vc ? g.vc.name : billedVendor(g.ids, lead, apps),
      vendor: g.vc ? g.vc.vendor : billedVendor(g.ids, lead, apps), reseller, entity: lead.entity || (g.vc && g.vc.entity) || "",
      appIds, appNames: appIds.map(id => (byId.get(id) || {}).name).filter(Boolean),
      action, contract, current: current || null, flags,
      tick: (action === "new" || action === "update") && newest.from !== "portfolio" && !flags.some(f => /Not accepted|Ended/.test(f.text)),
      lines: lines.map(stripRow), older: older.map(stripRow), merged: merged.map(m => ({ line: stripRow(m.line), into: stripRow(m.into) }))
    });
  }
  // A product price that ended as a vendor contract covering the app began was renewed into it
  // (Jira Service Management's own 2025 term → Clovity's Atlassian contract): list it, unticked.
  for (const it of items) {
    const v = [...vendorItems.map(x => ({ name: x.name, appIds: x.appIds, contract: x.contract })), ...vendorContracts]
      .find(x => x.appIds.includes(it.appId) && x.contract && it.contract.start < x.contract.start && Math.abs(days(x.contract.start, it.contract.end)) <= 60);
    // An admin's Compare pick stays ticked: the note says why the rules doubt it.
    if (v && it.action !== "unchanged") { if (!it.picked) it.tick = false; it.flags.push({ level: "info", text: `Replaced by the ${v.name} vendor contract from ${v.contract.start}` }); continue; }
    // A Finance-only price on an app a running vendor contract covers is most likely part of that contract.
    const cover = [...vendorItems.map(x => ({ name: x.name, appIds: x.appIds, contract: x.contract })), ...vendorContracts]
      .find(x => x.appIds.includes(it.appId) && x.contract && x.contract.end >= it.contract.start && x.contract.start <= it.contract.end);
    if (cover && it.lines.every(l => l.kind === "portfolio") && it.action !== "unchanged") { if (!it.picked) it.tick = false; it.flags.push({ level: "info", text: `Covered by the ${cover.name} vendor contract; the finance team's row may be part of it` }); }
  }
  return { items, vendorItems, unmatched, learn, vendorApps };
}
// `file` names the upload a line came from, so Compare can show it; stored lines have none.
const stripRow = ({ row, trust, ...l }) => ({ ...l, key: lineKey(l), rowNo: row ? row.row : null, kind: l.kind || (l.current ? "current" : l.from) });

/** Is this contract's term over (as of `today`, "YYYY-MM-DD")? */
const isExpired = (c, today = new Date().toISOString().slice(0, 10)) => !!(c && c.end && c.end < today);

/** Validate a contract object coming from the browser (Renew / import apply). */
function cleanContract(c) {
  const start = toDate(c && c.start), end = toDate(c && c.end), total = toMoney(c && c.total);
  if (!end) throw Object.assign(new Error("An end date is required."), { status: 400 });
  if (start && end < start) throw Object.assign(new Error("The end date is before the start date."), { status: 400 });
  if (total == null || total < 0) throw Object.assign(new Error("A contract total is required."), { status: 400 });
  const yearly = toMoney(c.yearly);
  const text = v => String(v == null ? "" : v).trim().slice(0, 300);
  // Lines of an imported multi-contract term; each is validated like the term itself.
  const lines = Array.isArray(c.lines) ? c.lines.slice(0, 20).map(l => {
    const ls = toDate(l && l.start), le = toDate(l && l.end), lt = toMoney(l && l.total), ly = toMoney(l && l.yearly);
    if (!le || lt == null) throw Object.assign(new Error("Every contract line needs an end date and a total."), { status: 400 });
    return { start: ls, end: le, total: lt, yearly: ly, label: text(l.label).slice(0, 120), from: ["saas-manager", "portfolio", "current", "manual", "renewal"].includes(l.from) ? l.from : "current",
      ...(l.shared === true ? { shared: true } : {}) };
  }) : [];
  const bundle = Array.isArray(c.bundle) ? c.bundle.map(text).filter(Boolean).slice(0, 20) : [];
  return {
    v: CONTRACT_VERSION, application: c.applicationFromName ? "" : text(c.application), vendor: text(c.vendor),
    ...(text(c.reseller) ? { reseller: text(c.reseller) } : {}),
    ...(bundle.length > 1 ? { bundle, ...(text(c.billedTo) ? { billedTo: text(c.billedTo).slice(0, 120) } : {}) } : {}),
    start, end, total, yearly: yearly == null ? null : yearly, currency: "USD",
    ...(lines.length > 1 ? { lines } : {}),
    // Auto-renews on the same terms. Only stored when set.
    ...(c.autoRenew === true ? { autoRenew: true } : {}),
    // Billed monthly or yearly; only stored when monthly, so yearly records are unchanged.
    ...(c.billing === "monthly" ? { billing: "monthly" } : {}),
    // Free-text notes on the contract: for IT, and for what users should be told. Only stored when set.
    ...(text(c.adminNote).length ? { adminNote: String(c.adminNote).trim().slice(0, 1000) } : {}),
    ...(text(c.userNote).length ? { userNote: String(c.userNote).trim().slice(0, 1000) } : {}),
    source: ["import", "renewal", "manual"].includes(c.source) ? c.source : "manual"
  };
}

module.exports = { CONTRACT_REFERENCE_FIELDS, RESELLERS, TRUST, COLUMNS, readTable, normaliseRows, productsFromTitle, matchRow, byName, byVendor,
  planImport, currentSet, lineKey, assignEntities, setResellers, billedVendor, rollAutoRenew, currentLines, contractFromRow, parseContract, withoutReferences, withHistory, isExpired, cleanContract,
  toDate, toMoney, parseCsv, key, vendorKey, isReseller, yearlyOf };
