/**
 * Cloud App Directory — what the pricing scraper has learned (shared, dependency-free)
 * ------------------------------------------------------------------------------------
 * Every verified reading — a scraper fix saved with scripts/scraper-fix.js, or pricing an admin
 * saves (Edit pricing, Save new pricing) — teaches the scraper facts it then uses on every app's
 * next scrape, the live site's included, with no code change:
 *
 *   plan_word    a word a verified plan was named with ("foundations", "pack"): a card heading
 *                made of such words reads as a plan name on any page
 *   billing      a caption under a price that the built-in wording misread, and what it meant
 *                ("paid upfront for 12 months" = billed annually)
 *   line_page    a product line kept on its own page under the pricing page ("business" from
 *                1Password's /pricing/business): tried on other vendors whose pricing page has
 *                no prices and links no such pages itself
 *   price_key    a page-data key that holds a plan's month-to-month price ("priceMonthly")
 *   pricing_path where a vendor's verified pricing page lives ("/pricing-plans"): tried when a site
 *                links none; used once two vendors share it
 *
 * Rows live in saas_directory.scraper_knowledge, one per fact per app that taught it. Setting
 * active = false on a row (BigQuery console) makes the scraper forget it. Learning is best-effort:
 * a failure goes to stderr and never fails the save that triggered it.
 *
 * Requiring this module registers loadKnowledge() with pricing-core.js, so the server and the
 * scripts read with what was learned; the unit tests, which don't require it, read with the rules.
 *
 * Node 18+. No dependencies.
 */
const { query, generateId, DATASET } = require("../bigquery/bq-core");
const pricingCore = require("./pricing-core");
const { readingHelpers: h, setKnowledgeLoader } = pricingCore;

const TABLE = `\`${DATASET}.scraper_knowledge\``;

let ensured = null;
function ensureTable() {
  ensured = ensured || query(`CREATE TABLE IF NOT EXISTS ${TABLE} (
    knowledge_id STRING NOT NULL,
    learned_at   TIMESTAMP,
    kind         STRING,   -- plan_word | billing | line_page | price_key | pricing_path
    value        STRING,   -- the word, caption, page segment, key or path
    meaning      STRING,   -- billing: annual | monthly; price_key: monthly | annual; else ""
    app_name     STRING,   -- the app whose verified reading taught it
    domain       STRING,
    evidence     STRING,   -- where it was seen: the plan name, caption line or page URL
    source       STRING,   -- scraper_fix | admin_save | backfill
    active       BOOL      -- false = forgotten
  )`).catch(e => { ensured = null; throw e; });
  return ensured;
}

const domainOf = url => {
  try { return new URL(/^https?:\/\//i.test(String(url || "")) ? url : "https://" + url).hostname.replace(/^www\./, ""); }
  catch (e) { return ""; }
};
const priced = t => !t.custom && [t.monthly, t.annualMonthly, t.yearly].some(v => v != null);
const same = (a, b) => a != null && b != null && Math.abs(a - b) < 0.006;
// Words that say something about a plan without naming one: never learned as plan words.
const COMMON_WORDS = new Set(["and", "the", "for", "with", "per", "your", "our", "new", "all", "after", "before", "only", "each", "add",
  "addon", "extra", "additional", "included", "includes", "subscription", "subscriptions", "minimum", "maximum", "monthly", "annual",
  "yearly", "month", "months", "year", "years", "billing", "billed", "trial", "users", "user", "seat", "seats", "license", "licenses",
  "price", "prices", "pricing", "plan", "plans", "access", "app", "apps", "product", "products", "bundle", "upgrade", "discount"]);
// A caption counts as billing wording only with a billing word in it: "Per month." alone says the
// period, not how the plan is billed, and learning it would override an annual toggle.
const BILLING_WORD_RE = /\b(?:bill|billed|billing|pay|paid|charged|commit|commitment|contract|term|annual|annually|yearly|subscription|upfront|up front|prepaid)\b/i;
// And it must state the billing cycle the verified price has, never the other one: Splunk's
// "per host/month billed anually" under a price saved as month-to-month teaches nothing.
const ANNUAL_CUE_RE = /\b(?:annual(?:ly)?|anual(?:ly)?|annaul(?:ly)?|year(?:ly)?|12[- ]months?|upfront|up front|prepaid)\b/i;
const MONTHLY_CUE_RE = /\b(?:month[- ]to[- ]month|monthly|each month|every month|no (?:annual )?commitment|cancel any ?time)\b/i;
const cycleAgrees = (caption, truth) => truth === "annual" ? ANNUAL_CUE_RE.test(caption) : MONTHLY_CUE_RE.test(caption) && !ANNUAL_CUE_RE.test(caption);

/**
 * Facts one verified reading teaches. Pure: `pricing` is the verified pricing, `page` the recorded
 * page it was read from (pricing_pages.page, optional), `rawPages` [{ url, html }] the page HTML
 * (optional, for page-data keys). Returns [{ kind, value, meaning, evidence }].
 */
function factsFrom({ appName, pricing, page, rawPages = [] }) {
  const facts = [];
  const add = (kind, value, meaning, evidence) => {
    if (value && !facts.some(f => f.kind === kind && f.value === value && f.meaning === meaning)) facts.push({ kind, value, meaning: meaning || "", evidence: String(evidence || "").slice(0, 300) });
  };
  const tiers = ((pricing && pricing.tiers) || []).filter(priced);
  const own = h.nameTokens(appName);

  // Plan names: words the built-in vocabulary doesn't know.
  for (const t of tiers) {
    for (const w of String(t.name || "").toLowerCase().split(/[^a-z0-9&+-]+/)) {
      if (!/^[a-z][a-z-]{2,}$/.test(w) || h.TIER_WORD_SET.has(w) || h.TIER_SUFFIXES.has(w) || h.FEATURE_WORDS.has(w)
        || h.GENERIC_NAME_WORDS.has(w) || own.has(w) || COMMON_WORDS.has(w)) continue;
      add("plan_word", w, "", t.name);
    }
  }

  // Billing captions the built-in wording misread: a verified billed-annually price whose caption
  // didn't read as annual (or the same for monthly).
  const blocks = page ? (page.variants && page.variants.length
    ? page.variants.map(v => ({ lines: v.lines, tiers: tiers.filter(t => (t.group || "") === v.label) }))
    : [{ lines: page.lines, tiers }]) : [];
  for (const { lines, tiers: ts } of blocks) {
    const annual = ts.map(t => t.annualMonthly).filter(v => v != null), monthly = ts.map(t => t.monthly).filter(v => v != null);
    for (let j = 0; j < (lines || []).length; j++) {
      const line = String(lines[j]).split(h.HEADING_MARK).join("");
      const m = [...line.matchAll(h.PRICE_RE)][0];
      if (!m) continue;
      const a = h.parseAmount(m);
      const truth = annual.some(x => same(x, a)) && !monthly.some(x => same(x, a)) ? "annual"
        : monthly.some(x => same(x, a)) && !annual.some(x => same(x, a)) ? "monthly" : "";
      if (!truth) continue;
      const rest = line.slice(m.index + m[0].length);
      const below = [rest, lines[j + 1] || "", lines[j + 2] || ""].map(l => String(l).split(h.HEADING_MARK).join("").trim());
      if (h.detectBilling(below.join("\n"), { learned: false }) === truth || h.detectPeriod(below.join("\n")) === "year") continue;
      const caption = below.find(l => l.length >= 6 && l.length <= 80 && l.split(/\s+/).length >= 2 && BILLING_WORD_RE.test(l) && cycleAgrees(l, truth) && !/[$€£]/.test(l));
      if (caption) add("billing", h.phraseKey(caption), truth, caption);
    }
  }

  // Product lines kept on their own pages under the pricing page.
  for (const v of (page && page.variants) || []) {
    if (!v.url || !tiers.some(t => t.group === v.label)) continue;
    let path;
    try { path = new URL(v.url).pathname.replace(/\/$/, ""); } catch (e) { continue; }
    const parent = path.slice(0, path.lastIndexOf("/"));
    const seg = path.split("/").pop().toLowerCase();
    if (h.PRICING_PATH_RE.test(parent + "/") && /^[a-z][a-z0-9-]{1,30}$/.test(seg)) add("line_page", seg, "", v.url);
  }

  // Page-data keys holding the verified prices: a key whose values match two or more different
  // month-to-month prices and never a billed-annually one is a monthly-price key, and the other way
  // round. Never-the-other matters: 1Password's "priceAnnual" also holds a Canadian price equal to a
  // US monthly one.
  // Entries for other currencies are skipped when their title names one ("… Teams CAD …"): a "$"
  // price there can equal a US price by chance.
  const currency = (pricing && pricing.currency) || "USD";
  const hits = new Map();
  for (const { html } of rawPages) {
    const text = String(html || "");
    for (const kv of text.matchAll(/"([A-Za-z_][\w]{2,40})"\s*:\s*"([^"]{1,60})"/g)) {
      const [, key, value] = kv;
      if (!/price|amount|cost|rate|fee/i.test(key)) continue;
      const title = ([...text.slice(Math.max(0, kv.index - 2500), kv.index).matchAll(/"(?:entryTitle|title|planName|name)"\s*:\s*"([^"]{1,120})"/g)].pop() || [])[1] || "";
      const code = (title.match(/\b(?:USD|CAD|EUR|GBP|AUD)\b/) || [])[0];
      if (code && code !== currency) continue;
      const m = [...value.matchAll(h.PRICE_RE)][0];
      if (!m) continue;
      const a = h.parseAmount(m);
      const k = hits.get(key) || { monthly: new Set(), annual: new Set() };
      if (tiers.some(t => same(t.monthly, a) && !same(t.annualMonthly, a))) k.monthly.add(a);
      if (tiers.some(t => same(t.annualMonthly, a) && !same(t.monthly, a))) k.annual.add(a);
      hits.set(key, k);
    }
  }
  for (const [key, k] of hits) {
    if (k.monthly.size >= 2 && !k.annual.size) add("price_key", key, "monthly", `month-to-month prices ${[...k.monthly].join(", ")}`);
    else if (k.annual.size >= 2 && !k.monthly.size) add("price_key", key, "annual", `billed-annually prices ${[...k.annual].join(", ")}`);
  }

  // Where the verified pricing page lives, when it isn't the /pricing or /plans every site is tried at.
  try {
    const path = new URL(pricing.sourceUrl).pathname.replace(/\/$/, "");
    if (path && !/^\/(?:pricing|plans)$/i.test(path) && h.PRICING_PATH_RE.test(path + "/") && path.split("/").length <= 4) add("pricing_path", path, "", pricing.sourceUrl);
  } catch (e) { /* no page */ }
  return facts;
}

async function fetchRaw(url) {
  try {
    const r = await fetch(url, { redirect: "follow", headers: { "User-Agent": "Mozilla/5.0 (compatible; SaaSDirectoryPricing/1.0)", Accept: "text/html" }, signal: AbortSignal.timeout(15000) });
    return r.ok ? { url, html: await r.text() } : null;
  } catch (e) { return null; }
}

/**
 * Learn from one app's verified pricing: what's saved for it, the page it was last read from, and
 * (with fetchPages) that page's HTML. Inserts the facts it didn't already have from this app and
 * returns them. Never throws.
 */
async function learnFromApp({ recordId = "", appName = "" }, { source = "admin_save", fetchPages = true } = {}) {
  try {
    await ensureTable();
    const { rows: [app] } = await query(`SELECT record_id, app_name, app_url, vendor_url, pricing FROM \`${DATASET}.apps\`
      WHERE ${recordId ? "record_id = @id" : "LOWER(app_name) = LOWER(@name)"} LIMIT 1`,
      recordId ? { id: { type: "STRING", value: recordId } } : { name: { type: "STRING", value: appName } });
    if (!app || !app.pricing) return [];
    const pricing = JSON.parse(app.pricing);
    if (!(pricing.tiers || []).some(priced)) return [];
    const { rows: [rec] } = await query(`SELECT page FROM \`${DATASET}.pricing_pages\` WHERE LOWER(app_name) = LOWER(@name)
      ORDER BY captured_at DESC LIMIT 1`, { name: { type: "STRING", value: app.app_name } }).catch(() => ({ rows: [] }));
    const page = rec ? JSON.parse(rec.page) : null;
    const urls = [...new Set([pricing.sourceUrl, ...((page && page.variants) || []).map(v => v.url)].filter(Boolean))].slice(0, 5);
    const rawPages = fetchPages ? (await Promise.all(urls.map(fetchRaw))).filter(Boolean) : [];
    const facts = factsFrom({ appName: app.app_name, pricing, page, rawPages });
    const { rows: known } = await query(`SELECT kind, value, meaning FROM ${TABLE} WHERE LOWER(app_name) = LOWER(@name)`, { name: { type: "STRING", value: app.app_name } });
    const fresh = facts.filter(f => !known.some(k => k.kind === f.kind && k.value === f.value && (k.meaning || "") === f.meaning));
    if (fresh.length) {
      const params = {}, now = new Date().toISOString();
      const values = fresh.map((f, i) => {
        const cols = { id: generateId(), at: now, kind: f.kind, value: f.value, meaning: f.meaning, app: app.app_name, dom: domainOf(app.vendor_url || app.app_url), ev: f.evidence, src: source };
        for (const [k, v] of Object.entries(cols)) params[`${k}${i}`] = { type: k === "at" ? "TIMESTAMP" : "STRING", value: v };
        return `(${Object.keys(cols).map(k => `@${k}${i}`).join(", ")}, TRUE)`;
      });
      await query(`INSERT INTO ${TABLE} (knowledge_id, learned_at, kind, value, meaning, app_name, domain, evidence, source, active) VALUES ${values.join(", ")}`, params);
      cache.at = 0;   // the next scrape uses it
    }
    return fresh;
  } catch (e) {
    console.error("[knowledge] could not learn from", recordId || appName, ":", e.message || e);
    return [];
  }
}

const CACHE_MS = 5 * 60 * 1000;
let cache = { at: 0, value: null };

/** Everything learned and still active, shaped for pricing-core's useKnowledge(). Cached 5 minutes. */
async function loadKnowledge() {
  if (cache.value && Date.now() - cache.at < CACHE_MS) return cache.value;
  await ensureTable();
  // Support counts vendor sites, not apps: 18 Adobe apps are one vendor.
  const { rows } = await query(`SELECT kind, value, meaning, COUNT(DISTINCT IF(domain != "", domain, LOWER(app_name))) support FROM ${TABLE}
    WHERE active GROUP BY kind, value, meaning ORDER BY support DESC, LENGTH(value) DESC`);
  const of = kind => rows.filter(r => r.kind === kind);
  // A caption or key taught both ways is unreliable; it's left out.
  const unambiguous = list => list.filter(r => !list.some(o => o !== r && o.value === r.value && o.meaning !== r.meaning));
  const value = {
    planWords: new Set(of("plan_word").map(r => r.value)),
    billing: unambiguous(of("billing")).map(r => ({ phrase: r.value, meaning: r.meaning })),
    linePages: of("line_page").map(r => r.value),
    priceKeys: {
      monthly: unambiguous(of("price_key")).filter(r => r.meaning === "monthly").map(r => r.value),
      annual: unambiguous(of("price_key")).filter(r => r.meaning === "annual").map(r => r.value)
    },
    paths: of("pricing_path").filter(r => r.support >= 2).map(r => r.value)   // two vendor sites or more
  };
  cache = { at: Date.now(), value };
  return value;
}

/** Every active fact with the apps that taught it, for scripts/scraper-knowledge.js. */
async function listKnowledge() {
  await ensureTable();
  const { rows } = await query(`SELECT kind, value, meaning, STRING_AGG(DISTINCT app_name, ", ") apps, COUNT(DISTINCT IF(domain != "", domain, LOWER(app_name))) support, MAX(learned_at) last
    FROM ${TABLE} WHERE active GROUP BY kind, value, meaning ORDER BY kind, support DESC, value`);
  return rows;
}

setKnowledgeLoader(loadKnowledge);

module.exports = { factsFrom, learnFromApp, loadKnowledge, listKnowledge, ensureTable };
