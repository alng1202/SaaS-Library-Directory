/**
 * Cloud App Directory — scraper corrections log (shared, dependency-free)
 * -------------------------------------------------------------------------
 * Training data for the scrapers: one row per field where what the scraper produced differs
 * from what was actually right. Two kinds of rows land here:
 *
 *   source = "admin_edit"   an admin saved an app with a value different from the one the
 *                           "Generate app description" button filled in (logged on save)
 *   source = "scraper_fix"  a scraper bug was fixed and the stored value it had produced was
 *                           wrong (seeded by scripts/seed-pricing-corrections.js)
 *   source = "chat_history" a correction or rule an admin gave in an earlier chat with the assistant
 *                           (loaded once on 2026-10-08 from the past session transcripts)
 *
 * Besides value rows, field = "rule" rows state a general lesson, and field = "method" rows (from
 * scripts/scraper-fix.js) say how prices are found on one site's page: the technique a fix taught
 * the scraper, kept next to the values it changed.
 *
 * Rows are long-format (field / item / generated_value / corrected_value) so a new tracked field
 * never needs a schema change, and "which fields get corrected most" is one GROUP BY.
 *
 * Like the activity log, writes are best-effort: the save being logged has already happened,
 * so a logging failure goes to stderr and never turns a completed save into an error.
 *
 * Node 18+. No dependencies.
 */
const { query, generateId, DATASET } = require("../bigquery/bq-core");

const TABLE = `\`${DATASET}.scrape_corrections\``;

// Fields the generator fills, by the scraper's key and the app record's field name.
const TRACKED_FIELDS = [
  ["appName", "App Name"], ["appUrl", "App URL"], ["vendor", "Vendor"], ["vendorUrl", "Vendor URL"],
  ["vendorContact", "Vendor Contact Info"], ["description", "App Description"],
  ["homepageDescription", "Homepage App Description"], ["subscriptionModel", "Subscription Model"],
  ["category", "Category"], ["iconUrl", "Icon URL"]
];

let ensured = null;
function ensureTable() {
  ensured = ensured || query(`CREATE TABLE IF NOT EXISTS ${TABLE} (
    correction_id   STRING NOT NULL,
    logged_at       TIMESTAMP,
    source          STRING,   -- admin_edit | scraper_fix | chat_history
    record_id       STRING,   -- apps.record_id ("" for an app that was never saved)
    app_name        STRING,
    domain          STRING,   -- vendor site host, e.g. augmentcode.com
    field           STRING,   -- "App Description", "pricing.yearly", "pricing.enterprise", "rule", "method", ...
    item            STRING,   -- the plan name for per-plan pricing fields, else ""
    generated_value STRING,   -- what the scraper produced (JSON for structured values)
    corrected_value STRING,   -- what was right
    reason          STRING,   -- why it was wrong, when known
    actor_email     STRING
  )`).catch(e => { ensured = null; throw e; });
  return ensured;
}

const asText = v => v == null ? null : typeof v === "string" ? v : JSON.stringify(v);
const norm = v => String(v == null ? "" : v).replace(/\s+/g, " ").trim();

function domainOf(url) {
  try { return new URL(/^https?:\/\//i.test(String(url || "")) ? url : "https://" + url).hostname.replace(/^www\./, ""); }
  catch (e) { return ""; }
}

/** Insert correction rows. Each row: { source, recordId, appName, domain, field, item,
 *  generated, corrected, reason, actorEmail }. Batches so one call can carry hundreds of rows. */
async function insertCorrections(rows) {
  if (!rows.length) return 0;
  await ensureTable();
  const now = new Date().toISOString();
  for (let start = 0; start < rows.length; start += 100) {
    const batch = rows.slice(start, start + 100);
    const params = {};
    const values = batch.map((r, i) => {
      const cols = {
        id: generateId(), at: r.loggedAt || now, src: r.source, rid: r.recordId || "", app: r.appName || "", dom: r.domain || "",
        fld: r.field, itm: r.item || "", gen: asText(r.generated), cor: asText(r.corrected), why: r.reason || "", who: r.actorEmail || ""
      };
      for (const [k, v] of Object.entries(cols)) params[`${k}${i}`] = { type: k === "at" ? "TIMESTAMP" : "STRING", value: v };
      return `(${Object.keys(cols).map(k => `@${k}${i}`).join(", ")})`;
    });
    await query(`INSERT INTO ${TABLE} (correction_id, logged_at, source, record_id, app_name, domain, field, item,
      generated_value, corrected_value, reason, actor_email) VALUES ${values.join(", ")}`, params);
  }
  return rows.length;
}

/**
 * Compare what the generator produced with what the admin saved, and log every difference.
 * `generated` is the /api/scrape response the form was filled from; `fields` is the saved record.
 * A field the admin left exactly as generated is agreement, not a correction, and isn't logged.
 */
function diffGenerated(generated, fields) {
  const rows = [];
  if (!generated || !fields) return rows;
  for (const [key, field] of TRACKED_FIELDS) {
    if (!(field in fields) || generated[key] == null || generated[key] === "") continue;
    if (norm(generated[key]) === norm(fields[field])) continue;
    rows.push({ field, generated: generated[key], corrected: fields[field] || "" });
  }
  // Pricing is compared plan by plan, so a fixed Enterprise price is one row, not a whole JSON blob.
  if (generated.pricing && fields.Pricing) {
    let saved;
    try { saved = typeof fields.Pricing === "string" ? JSON.parse(fields.Pricing) : fields.Pricing; } catch (e) { saved = null; }
    if (saved) rows.push(...diffPricing(generated.pricing, saved));
  }
  return rows;
}

const PLAN_KEYS = ["monthly", "annualMonthly", "yearly", "unit", "custom", "startsAt", "oneTime"];
function diffPricing(before, after) {
  const rows = [];
  const byName = p => new Map(((p && p.tiers) || []).map(t => [String(t.name || "").toLowerCase(), t]));
  const a = byName(before), b = byName(after);
  for (const [key, t] of a) {
    const fixed = b.get(key);
    if (!fixed) { rows.push({ field: "pricing.plan", item: t.name, generated: t, corrected: null, reason: "plan removed" }); continue; }
    for (const k of PLAN_KEYS) {
      if ((t[k] ?? null) !== (fixed[k] ?? null)) rows.push({ field: `pricing.${k}`, item: t.name, generated: t[k] ?? null, corrected: fixed[k] ?? null });
    }
  }
  for (const [key, t] of b) if (!a.has(key)) rows.push({ field: "pricing.plan", item: t.name, generated: null, corrected: t, reason: "plan added" });
  const ent = p => p && p.enterprise ? { price: p.enterprise.price ?? null, note: p.enterprise.note || "" } : null;
  if (JSON.stringify(ent(before)) !== JSON.stringify(ent(after))) rows.push({ field: "pricing.enterprise", generated: ent(before), corrected: ent(after) });
  rows.push(...diffUsage(before && before.usage, after && after.usage));
  return rows;
}

// API usage rates (AI apps), compared model by model: item is "Haiku 5.5 · Prompts ≤ 100K tokens".
const RATE_KEYS = ["input", "output", "cacheRead", "cacheWrite"];
function diffUsage(before, after) {
  const rows = [];
  const keyOf = m => [m.name, m.kind, m.condition].filter(Boolean).join(" · ");
  const byKey = u => new Map(((u && u.models) || []).map(m => [keyOf(m).toLowerCase(), m]));
  const a = byKey(before), b = byKey(after);
  for (const [k, m] of a) {
    const fixed = b.get(k);
    if (!fixed) { rows.push({ field: "pricing.usage.model", item: keyOf(m), generated: m, corrected: null, reason: "model removed" }); continue; }
    for (const r of RATE_KEYS) {
      if ((m[r] ?? null) !== (fixed[r] ?? null)) rows.push({ field: `pricing.usage.${r}`, item: keyOf(m), generated: m[r] ?? null, corrected: fixed[r] ?? null });
    }
  }
  for (const [k, m] of b) if (!a.has(k)) rows.push({ field: "pricing.usage.model", item: keyOf(m), generated: null, corrected: m, reason: "model added" });
  const others = u => JSON.stringify(((u && u.other) || []).map(o => [o.name, o.price, o.per]));
  if (others(before) !== others(after)) rows.push({ field: "pricing.usage.other", generated: (before && before.other) || null, corrected: (after && after.other) || null });
  return rows;
}

/** Best-effort logging for an app save. Never throws. */
// `saved` is the record as it stood before this save: an edit's patch carries only the fields that
// changed, so the app's name and site usually come from there (Edit pricing sends just Pricing).
async function logGeneratedCorrections({ generated, fields, recordId, actorEmail, saved = {} }) {
  try {
    const rows = diffGenerated(generated, fields).map(r => ({
      ...r, source: "admin_edit", recordId, actorEmail,
      appName: fields["App Name"] || generated.appName || saved["App Name"] || "",
      domain: domainOf(fields["Vendor URL"] || fields["App URL"] || generated.vendorUrl || generated.appUrl || saved["Vendor URL"] || saved["App URL"])
    }));
    await insertCorrections(rows);
  } catch (e) {
    console.error("[corrections] could not log scraper corrections:", e.message || e);
  }
}

// ---- Using the corrections: per-site memory --------------------------------------------------
// When the scraper produces, for a site, a value that was already corrected for that site, swap in
// the correction. It only fires on a repeat of the same mistake: if the vendor changes their page
// and the scraper reads something new, that new reading is kept, so an old correction can never
// pin a stale price or description in place.
// scraper_fix rows are not replayed: the bug behind them is fixed in the scraper's code, and the
// same number can come back legitimately (an old 12 × monthly estimate that a vendor now publishes
// as its real yearly price). They stay in the table as training records.

const CACHE_MS = 5 * 60 * 1000;
let cache = { at: 0, byDomain: null };

// "app.augmentcode.com" and "augmentcode.com" are the same vendor for this purpose.
function domainKeys(url) {
  const host = domainOf(url);
  if (!host) return [];
  const parts = host.split(".");
  return parts.length > 2 ? [host, parts.slice(-2).join(".")] : [host];
}

async function correctionsFor(urls) {
  if (!cache.byDomain || Date.now() - cache.at > CACHE_MS) {
    await ensureTable();
    const { rows } = await query(`SELECT domain, field, item, generated_value, corrected_value FROM ${TABLE}
      WHERE domain != "" AND field != "rule" AND generated_value IS NOT NULL AND source != "scraper_fix"
      ORDER BY logged_at DESC`);
    const byDomain = new Map();
    for (const r of rows) for (const key of domainKeys(r.domain)) {
      if (!byDomain.has(key)) byDomain.set(key, []);
      byDomain.get(key).push(r);
    }
    cache = { at: Date.now(), byDomain };
  }
  const seen = new Set(), out = [];
  for (const key of urls.flatMap(domainKeys)) for (const r of cache.byDomain.get(key) || []) {
    if (!seen.has(r)) { seen.add(r); out.push(r); }
  }
  return out;
}

const parseValue = v => { if (v == null) return null; try { return JSON.parse(v); } catch (e) { return v; } };
const sameValue = (current, stored) => norm(asText(current)) === norm(stored);

/**
 * Apply known corrections to a scrape result in place. `result` is the /api/scrape shape (fields by
 * scraper key, plus `pricing`), or a bare pricing object with `pricingOnly`. Returns the list of
 * fields changed, for logging. Never throws: without BigQuery the scrape result is returned as is.
 */
async function applyKnownCorrections(result, urls, { pricingOnly = false } = {}) {
  const applied = [];
  if (!result) return applied;
  let rows;
  try { rows = await correctionsFor(urls.filter(Boolean)); }
  catch (e) { console.error("[corrections] could not read corrections:", e.message || e); return applied; }
  const keyOf = Object.fromEntries(TRACKED_FIELDS.map(([key, field]) => [field, key]));
  const pricing = pricingOnly ? result : result.pricing;
  const done = new Set();   // newest correction wins; older rows for the same slot are skipped
  for (const r of rows) {
    const slot = `${r.field}|${(r.item || "").toLowerCase()}`;
    if (done.has(slot)) continue;
    if (!pricingOnly && keyOf[r.field]) {
      const key = keyOf[r.field];
      if (result[key] != null && sameValue(result[key], r.generated_value)) {
        result[key] = parseValue(r.corrected_value) ?? "";
        done.add(slot); applied.push(r.field);
      }
      continue;
    }
    if (!pricing || !Array.isArray(pricing.tiers) || !r.field.startsWith("pricing.")) continue;
    const prop = r.field.slice("pricing.".length);
    if (prop === "enterprise") {
      const current = pricing.enterprise ? { price: pricing.enterprise.price ?? null, note: pricing.enterprise.note || "" } : null;
      if (sameValue(current, r.generated_value)) {
        const fixed = parseValue(r.corrected_value);
        pricing.enterprise = fixed ? { available: true, ...fixed } : null;
        done.add(slot); applied.push(r.field);
      }
      continue;
    }
    const tier = pricing.tiers.find(t => String(t.name || "").toLowerCase() === String(r.item || "").toLowerCase());
    if (!tier) continue;
    if (prop === "plan") {
      // A plan an admin removed: drop it again if the scraper reads it back.
      if (r.corrected_value == null) { pricing.tiers = pricing.tiers.filter(t => t !== tier); done.add(slot); applied.push(`${r.field}:${tier.name}`); }
      continue;
    }
    if (!(prop in tier) || !sameValue(tier[prop] ?? null, r.generated_value)) continue;
    tier[prop] = parseValue(r.corrected_value);
    if (prop === "yearly") tier.yearlyEstimated = false;
    done.add(slot); applied.push(`${r.field}:${tier.name}`);
  }
  return applied;
}

module.exports = { insertCorrections, logGeneratedCorrections, applyKnownCorrections, diffGenerated, diffPricing, diffUsage, domainOf, ensureTable };
