/**
 * Cloud App Directory — pricing pages kept as training data (shared, dependency-free)
 * -----------------------------------------------------------------------------------
 * One row per pricing page the scraper read: the page's text lines exactly as the reader saw them
 * (see capturePage in pricing-core.js) and what it read from them. scripts/train-pricing-model.js
 * trains the pricing model (pricing-model.js) on these rows, with labels from hand-entered pricing
 * and scrape_corrections, so every pull adds to what the model learns from.
 *
 * Like the corrections log, writes are best-effort: the scrape being recorded has already
 * happened, so a failed write goes to stderr and never turns it into an error.
 *
 * Node 18+. No dependencies.
 */
const { query, generateId, DATASET } = require("../bigquery/bq-core");

const TABLE = `\`${DATASET}.pricing_pages\``;

let ensured = null;
function ensureTable() {
  ensured = ensured || query(`CREATE TABLE IF NOT EXISTS ${TABLE} (
    page_id      STRING NOT NULL,
    captured_at  TIMESTAMP,
    record_id    STRING,   -- apps.record_id ("" for an app that was never saved)
    app_name     STRING,
    domain       STRING,   -- vendor site host, e.g. lattice.com
    source_url   STRING,   -- the pricing page that was read
    status       STRING,   -- what the scraper made of it: found | quote | unreadable
    rendered     BOOL,     -- read after its JavaScript ran (local Chrome), not from the raw HTML
    page         STRING,   -- JSON { lines, monthlyLines, annualToggle, variants: [{ label, lines, ... }] }; NULL when
                           -- no page was read (blocked, unreachable, no pricing page)
    reading      STRING,   -- JSON pricing the scraper returned, before known corrections
    scraper      STRING    -- "browser" (read with a browser: the background job, a local run) or "rules"
  )`).catch(e => { ensured = null; throw e; });
  return ensured;
}

const domainOf = url => {
  try { return new URL(/^https?:\/\//i.test(String(url || "")) ? url : "https://" + url).hostname.replace(/^www\./, ""); }
  catch (e) { return ""; }
};

// A query's parameters travel in one request; keep each INSERT well under BigQuery's limits.
const MAX_BATCH_CHARS = 900000;

/**
 * Record readings. Each item: { capture, pricing, recordId, appName, appUrl, vendorUrl, scraper }.
 * A reading with no captured page (blocked, unreachable, no pricing page) is recorded with page
 * NULL, so Update pricing knows what the background job found for every app.
 * Never throws; returns the number of rows written.
 */
async function recordPages(items) {
  const rows = items.filter(it => it && it.pricing && it.appName).map(it => {
    const hasPage = !!(it.capture && Array.isArray(it.capture.lines));
    const { url, rendered, ...page } = hasPage ? it.capture : {};
    return {
      page_id: generateId(), captured_at: new Date().toISOString(), record_id: it.recordId || "", app_name: it.appName || "",
      domain: domainOf(it.vendorUrl || it.appUrl || url), source_url: url || it.pricing.sourceUrl || "", status: it.pricing.status || "",
      rendered: !!rendered, page: hasPage ? JSON.stringify(page) : null, reading: JSON.stringify(it.pricing), scraper: it.scraper || "rules"
    };
  });
  if (!rows.length) return 0;
  try {
    await ensureTable();
    const TYPES = { captured_at: "TIMESTAMP", rendered: "BOOL" };
    let batch = [], size = 0, written = 0;
    const flush = async () => {
      if (!batch.length) return;
      const params = {};
      const values = batch.map((r, i) => {
        for (const [k, v] of Object.entries(r)) params[`${k}${i}`] = { type: TYPES[k] || "STRING", value: v };
        return `(${Object.keys(r).map(k => `@${k}${i}`).join(", ")})`;
      });
      await query(`INSERT INTO ${TABLE} (${Object.keys(batch[0]).join(", ")}) VALUES ${values.join(", ")}`, params);
      written += batch.length; batch = []; size = 0;
    };
    for (const r of rows) {
      const n = (r.page || "").length + r.reading.length;
      if (batch.length && size + n > MAX_BATCH_CHARS) await flush();
      batch.push(r); size += n;
    }
    await flush();
    return written;
  } catch (e) {
    console.error("[training] could not record pricing pages:", e.message || e);
    return 0;
  }
}

/** Best-effort recording of one scrape. Never throws. */
const recordPage = item => recordPages([item]);

/**
 * The latest recorded page for each app (by name: the Update pricing button records without a record
 * id), parsed. Read a slice at a time:
 * one query response is capped at about 10 MB and a page can be 100 KB.
 */
async function loadLatestPages({ only = [] } = {}) {
  await ensureTable();
  const out = [];
  const filter = "AND page IS NOT NULL" + (only.length ? " AND LOWER(app_name) IN UNNEST(@only)" : "");
  const params = only.length ? { only: { type: "ARRAY<STRING>", value: only.map(s => s.toLowerCase()) } } : {};
  for (let offset = 0; ; offset += 40) {
    const { rows } = await query(`SELECT * FROM ${TABLE} WHERE TRUE ${filter}
      QUALIFY ROW_NUMBER() OVER (PARTITION BY LOWER(app_name) ORDER BY captured_at DESC) = 1
      ORDER BY app_name, page_id LIMIT 40 OFFSET ${offset}`, params);
    for (const r of rows) {
      try { out.push({ ...r, page: JSON.parse(r.page), reading: JSON.parse(r.reading) }); } catch (e) { /* unreadable row: skip */ }
    }
    if (rows.length < 40) return out;
  }
}

/**
 * The newest reading made with a browser for an app (the background job's, or a local run's), or
 * null. Update pricing answers from it in about a second; the web service has no browser of its own.
 */
async function latestBrowserReading(appName) {
  if (!appName) return null;
  await ensureTable();
  const { rows: [row] } = await query(`SELECT captured_at, status, reading FROM ${TABLE}
    WHERE LOWER(app_name) = LOWER(@name) AND scraper = "browser" ORDER BY captured_at DESC LIMIT 1`, { name: { type: "STRING", value: appName } });
  if (!row) return null;
  try { return { readAt: row.captured_at, pricing: JSON.parse(row.reading) }; } catch (e) { return null; }
}

module.exports = { recordPages, recordPage, loadLatestPages, latestBrowserReading, ensureTable };
