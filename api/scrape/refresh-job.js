/**
 * Cloud App Directory — background pricing job
 * --------------------------------------------
 * Reads every app's pricing page with a real browser and records each reading in
 * saas_directory.pricing_pages (training-core.js). No app's Pricing is changed: an admin's Update
 * pricing answers from the newest of these readings in about a second (server.js), then reviews
 * and saves as usual.
 *
 * Runs as the Cloud Run Job "pricing-refresh" (image: jobs/pricing-refresh.Dockerfile, Chromium
 * included), nightly from Cloud Scheduler, and for one app at a time when Update pricing finds a
 * page only a browser can read (refresh-core.js passes --only). Also runs on a Mac, where it drives
 * the installed Chrome (scripts/record-pricing-pages.js).
 *
 *   node api/scrape/refresh-job.js                   every app
 *   node api/scrape/refresh-job.js --only "Lattice"  one app (repeatable, exact name)
 *   node api/scrape/refresh-job.js --status unreadable,quote   apps whose saved pricing has these statuses
 *   --concurrency=4   pages read at a time (default 4)
 *
 * Uses what verified readings have taught the scraper (knowledge-core.js).
 */
require("../../load-env");
const { query, DATASET } = require("../bigquery/bq-core");
const { scrapePricing } = require("./pricing-core");
const { getRenderer, closeRenderer } = require("./render-core");
const { recordPages } = require("./training-core");
require("./knowledge-core");

async function run({ only = [], statuses = [], concurrency = 4, log = console.log } = {}) {
  const { rows } = await query(`SELECT record_id, app_name, app_url, vendor_url, pricing FROM \`${DATASET}.apps\` ORDER BY app_name`);
  const statusOf = r => { try { return JSON.parse(r.pricing || "null").status || ""; } catch (e) { return ""; } };
  const want = only.map(s => s.toLowerCase());
  const apps = rows.filter(r => (!want.length || want.includes(String(r.app_name).toLowerCase())) && (!statuses.length || statuses.includes(statusOf(r))));
  const render = await getRenderer();
  log(`Reading pricing pages for ${apps.length} app(s), ${concurrency} at a time${render ? ", with a browser" : ", without a browser"}…`);
  const counts = {};
  let next = 0, done = 0, recorded = 0;
  await Promise.all(Array.from({ length: Math.min(concurrency, apps.length) }, async () => {
    while (next < apps.length) {
      const a = apps[next++];
      const capture = {};
      const pricing = await scrapePricing({ appUrl: a.app_url, vendorUrl: a.vendor_url, name: a.app_name, render, capture })
        .catch(e => ({ v: 1, status: "error", error: e.message, tiers: [], checkedAt: new Date().toISOString() }));
      counts[pricing.status] = (counts[pricing.status] || 0) + 1;
      const n = await recordPages([{ capture, pricing, recordId: a.record_id, appName: a.app_name, appUrl: a.app_url, vendorUrl: a.vendor_url, scraper: render ? "browser" : "rules" }]);
      recorded += n;
      if (++done % 10 === 0 || done === apps.length) log(`  ${done}/${apps.length} read, ${recorded} recorded`);
    }
  }));
  await closeRenderer();
  log("Status:", JSON.stringify(counts));
  log(`Recorded ${recorded} reading(s) in saas_directory.pricing_pages.`);
  return { apps: apps.length, recorded, counts };
}

function argsOf(argv) {
  const only = argv.flatMap((a, i) => a === "--only" ? [argv[i + 1]] : []);
  const statuses = argv.includes("--status") ? (argv[argv.indexOf("--status") + 1] || "").split(",").filter(Boolean) : [];
  const concurrency = Number((argv.find(a => a.startsWith("--concurrency=")) || "").split("=")[1]) || 4;
  return { only, statuses, concurrency };
}

if (require.main === module) {
  run(argsOf(process.argv.slice(2))).then(() => process.exit(0))
    .catch(e => { console.error(e.message || e); closeRenderer().catch(() => {}); process.exit(1); });
}

module.exports = { run, argsOf };
