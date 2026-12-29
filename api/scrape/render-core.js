/**
 * Cloud App Directory — optional JavaScript rendering for pricing pages
 * ---------------------------------------------------------------------
 * Many pricing pages arrive as a near-empty shell and fill their prices in with JavaScript
 * (Typeform, HubSpot, Adobe). Plain fetch() never runs that script, so pricing-core.js asks this
 * module to load the page in a real browser and hand back the finished HTML.
 *
 * Uses `playwright-core` (a devDependency) driving the Google Chrome already installed on the
 * machine — no bundled Chromium download. The web service's image installs with --omit=dev, so
 * there getRenderer() returns null and a click reads static HTML only. Rendering happens in the
 * background pricing job (api/scrape/refresh-job.js, in a Playwright image with Chromium), in the
 * local backfill (scripts/backfill-pricing.js) and in local dev.
 *
 * Only pages that already answered our plain request are rendered: this reads JavaScript-built
 * pages, it is not a way around a site that refused the scraper.
 */

let browserPromise = null;
let unavailable = false;

async function launch() {
  let chromium;
  try { ({ chromium } = require("playwright-core")); }
  catch (e) { unavailable = true; return null; }
  try {
    // "chrome" drives the Google Chrome installed on a Mac; "bundled" the Chromium that ships in the
    // Playwright image the background pricing job runs in (jobs/pricing-refresh.Dockerfile).
    const channel = process.env.PRICING_RENDER_CHANNEL || "chrome";
    return await chromium.launch({ ...(channel === "bundled" ? {} : { channel }), headless: true });
  } catch (e) {
    unavailable = true;
    console.warn(`[pricing] JavaScript rendering unavailable: ${String(e.message || e).split("\n")[0]}`);
    return null;
  }
}

/** Returns render(url) → { html, url }, or null when no browser is available. */
async function getRenderer() {
  if (unavailable || process.env.PRICING_RENDER === "off") return null;
  if (!browserPromise) browserPromise = launch();
  const browser = await browserPromise;
  if (!browser) return null;
  return async function render(url) {
    const context = await browser.newContext({ viewport: { width: 1366, height: 900 }, locale: "en-US" });
    try {
      const page = await context.newPage();
      const response = await page.goto(url, { waitUntil: "load", timeout: 30000 });
      if (response && !response.ok()) throw new Error(`site returned ${response.status()}`);
      // Prices usually arrive within a second or two of load; settle on network quiet if it
      // comes sooner, but never wait on a page that keeps polling forever.
      await page.waitForLoadState("networkidle", { timeout: 6000 }).catch(() => {});
      await page.waitForTimeout(1500);
      const html = await page.content();
      // Before the switchers are worked: choosing an option can move the page (1Password's
      // Business is /pricing/business), and the page to cite is the one the plans start from.
      const pageUrl = page.url();
      const variants = await readPlanLineVariants(page).catch(() => []);
      const monthlyHtml = variants.length ? null : await readMonthlyBilling(page).catch(() => null);
      return { html, url: pageUrl, variants, monthlyHtml };
    } finally {
      await context.close().catch(() => {});
    }
  };
}

// Toggles that change how a price is shown, not which product it is for. Billing is already
// captured per plan (monthly vs billed annually); currency, language and audience size are not
// product lines.
const NOT_A_PLAN_LINE = /^(?:monthly|annual(?:ly)?|yearly|billed (?:monthly|annually|yearly)|pay (?:monthly|annually|yearly)|month|year|usd|eur|gbp|cad|aud|english)\b|\bsave\b|%|[$€£]/i;

/**
 * The page's HTML minus everything not currently shown. Switchers often keep every option's
 * cards in the DOM and merely hide the unselected ones, so the raw HTML would mix all product
 * lines together; only what is visible belongs to the selected option.
 */
async function visibleHtml(page) {
  return page.evaluate(() => {
    const marked = [];
    for (const e of document.body.querySelectorAll("*")) {
      const cs = getComputedStyle(e);
      if (cs.display === "none" || cs.visibility === "hidden" || e.hidden || e.getAttribute("aria-hidden") === "true") {
        e.setAttribute("data-pc-hidden", "");
        marked.push(e);
      }
    }
    const clone = document.documentElement.cloneNode(true);
    clone.querySelectorAll("[data-pc-hidden]").forEach(e => e.remove());
    marked.forEach(e => e.removeAttribute("data-pc-hidden"));
    return clone.outerHTML;
  });
}

/**
 * Pricing pages for multi-product vendors (ActiveCampaign: Email / WhatsApp / Email + WhatsApp;
 * HubSpot: Marketing / Sales / Service Hub) show one product line at a time behind a switcher.
 * Find the first such switcher above the prices, click each option, and return the page as it
 * reads under each one. Returns [] when the page has no switcher.
 */
async function readPlanLineVariants(page) {
  const options = await page.evaluate(([notLine]) => {
    const NOT = new RegExp(notLine.source, notLine.flags);
    const visible = e => { const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0; };
    const label = e => (e.getAttribute("aria-label") || e.innerText || e.textContent || "").replace(/\s+/g, " ").trim();
    const top = e => e.getBoundingClientRect().top + window.scrollY;
    // Where the first price sits; the switcher for those prices is above it.
    let firstPrice = Infinity;
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    while (walker.nextNode()) {
      const n = walker.currentNode;
      if (/[$€£]\s?\d|\d\s?(?:USD|EUR|GBP)\b/.test(n.textContent) && n.parentElement && visible(n.parentElement)) { firstPrice = top(n.parentElement); break; }
    }
    const candidates = [...document.querySelectorAll('[role=tab],[aria-pressed],[aria-selected],[role=radio],[role=tablist] button,[role=radiogroup] button')]
      // Site navigation menus use the same ARIA roles but are not product lines. Nor are a
      // dropdown's options (they carry aria-selected too); readComboboxVariants opens those.
      .filter(e => visible(e) && !e.closest("nav,header,footer,[role=navigation],[role=menu],[role=menubar],[role=dialog],[role=listbox],[role=combobox]"));
    const groups = new Map();
    for (const e of candidates) {
      const parent = e.closest("[role=tablist],[role=radiogroup]") || e.parentElement;
      if (!groups.has(parent)) groups.set(parent, []);
      if (!groups.get(parent).includes(e)) groups.get(parent).push(e);
    }
    for (const [, els] of [...groups].sort((a, b) => top(a[1][0]) - top(b[1][0]))) {
      const labels = els.map(label);
      if (els.length < 2 || els.length > 6) continue;
      if (top(els[0]) > firstPrice + 40) continue;
      if (labels.some(l => !l || l.length > 40 || l.split(" ").length > 5 || NOT.test(l))) continue;
      if (new Set(labels).size !== labels.length) continue;
      els.forEach((e, i) => e.setAttribute("data-plan-line", String(i)));
      return labels;
    }
    return [];
  }, [{ source: NOT_A_PLAN_LINE.source, flags: NOT_A_PLAN_LINE.flags }]);

  const variants = [];
  for (let i = 0; i < options.length; i++) {
    await page.click(`[data-plan-line="${i}"]`, { timeout: 3000 }).catch(() => {});
    await page.waitForTimeout(1200);
    variants.push({ label: options[i], html: await visibleHtml(page), monthlyHtml: await readMonthlyBilling(page).catch(() => null) });
  }
  return variants.length ? variants : readComboboxVariants(page);
}

// A dropdown rather than tabs: 1Password's "Pricing and plans for [Enterprise ▾]" is a
// role="combobox" over a listbox of Enterprise / Business / Personal, each its own set of plans
// (choosing one moves to /pricing/business). Same rules for which options count as product lines.
const PLAN_COMBO_JS = () => {
  const visible = e => { const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0; };
  document.querySelectorAll("[data-plan-combo]").forEach(e => e.removeAttribute("data-plan-combo"));
  const combo = [...document.querySelectorAll('[role=combobox][aria-haspopup=listbox]')]
    .find(e => visible(e) && !e.closest("nav,header,footer,[role=navigation],[role=menu],[role=menubar],[role=dialog]"));
  if (!combo) return false;
  combo.setAttribute("data-plan-combo", "");
  return true;
};
async function openPlanCombo(page) {
  if (!(await page.evaluate(PLAN_COMBO_JS))) return false;
  await page.click("[data-plan-combo]", { timeout: 3000 });
  await page.waitForTimeout(600);
  return true;
}
async function readComboboxVariants(page) {
  if (!(await openPlanCombo(page))) return [];
  const labels = await page.evaluate(([notLine]) => {
    const NOT = new RegExp(notLine.source, notLine.flags);
    const visible = e => { const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0; };
    const combo = document.querySelector("[data-plan-combo]");
    const list = document.getElementById(combo.getAttribute("aria-controls") || "") || combo.querySelector("[role=listbox]")
      || combo.parentElement.querySelector("[role=listbox]");
    const opts = [...(list || combo).querySelectorAll("[role=option]")].filter(visible)
      .map(o => (o.innerText || o.textContent || "").replace(/\s+/g, " ").trim());
    if (opts.length < 2 || opts.length > 6 || new Set(opts).size !== opts.length) return [];
    if (opts.some(l => !l || l.length > 40 || l.split(" ").length > 5 || NOT.test(l))) return [];
    return opts;
  }, [{ source: NOT_A_PLAN_LINE.source, flags: NOT_A_PLAN_LINE.flags }]);
  await page.keyboard.press("Escape").catch(() => {});
  const variants = [];
  for (const label of labels) {
    // The page may have moved on (Business is its own URL), so find and open the dropdown afresh.
    if (!(await openPlanCombo(page).catch(() => false))) break;
    await page.locator("[role=option]").filter({ hasText: new RegExp(`^\\s*${label.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\s*$`) }).first().click({ timeout: 3000 });
    await page.waitForLoadState("load", { timeout: 15000 }).catch(() => {});
    await page.waitForTimeout(1800);
    variants.push({ label, html: await visibleHtml(page), monthlyHtml: await readMonthlyBilling(page).catch(() => null) });
  }
  return variants.length >= 2 ? variants : [];
}

/**
 * A billing switch that is on "Annual" (Google Workspace: role="switch" aria-checked="true"
 * aria-label="Annual (Save 16% with 1 year commitment)") hides the month-to-month prices. Flip it
 * off and return the page as it then reads, or null when the page has no such switch.
 */
// Also a Monthly / Yearly radio pair with Yearly chosen (1Password): choose Monthly, read the page,
// then choose Yearly again so the next product line reads as the page first showed it.
async function readMonthlyBilling(page) {
  const found = await page.evaluate(() => {
    const visible = e => { const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0; };
    const ANNUAL = /\b(?:annual(?:ly)?|yearly)\b/i, MONTHLY = /^\s*(?:monthly|month-to-month|billed monthly|pay monthly)\b/i;
    document.querySelectorAll("[data-billing-switch],[data-billing-back]").forEach(e => { e.removeAttribute("data-billing-switch"); e.removeAttribute("data-billing-back"); });
    const sw = [...document.querySelectorAll('[role=switch][aria-checked="true"]')]
      .find(e => visible(e) && ANNUAL.test(e.getAttribute("aria-label") || e.textContent || ""));
    if (sw) { sw.setAttribute("data-billing-switch", "switch"); return "switch"; }
    const labelOf = r => ((r.labels && r.labels[0] && r.labels[0].innerText) || r.getAttribute("aria-label") || r.value || "").trim();
    const radios = [...document.querySelectorAll('input[type=radio],[role=radio]')];
    const yearly = radios.find(r => (r.checked || r.getAttribute("aria-checked") === "true") && ANNUAL.test(labelOf(r)));
    if (!yearly) return false;
    const group = radios.filter(r => yearly.name ? r.name === yearly.name : r.parentElement === yearly.parentElement);
    const monthly = group.find(r => r !== yearly && MONTHLY.test(labelOf(r)));
    if (!monthly) return false;
    monthly.setAttribute("data-billing-switch", "radio");
    yearly.setAttribute("data-billing-back", "");
    return "radio";
  });
  if (!found) return null;
  if (found === "radio") await page.evaluate(() => document.querySelector("[data-billing-switch]").click());
  else await page.click("[data-billing-switch]", { timeout: 3000 });
  await page.waitForTimeout(1200);
  const flipped = await page.evaluate(kind => {
    const e = document.querySelector("[data-billing-switch]");
    return !!e && (kind === "radio" ? (e.checked || e.getAttribute("aria-checked") === "true") : e.getAttribute("aria-checked") === "false");
  }, found);
  const html = flipped ? await page.content() : null;
  if (found === "radio") { await page.evaluate(() => { const b = document.querySelector("[data-billing-back]"); if (b) b.click(); }); await page.waitForTimeout(800); }
  return html;
}

async function closeRenderer() {
  if (!browserPromise) return;
  const browser = await browserPromise;
  browserPromise = null;
  if (browser) await browser.close().catch(() => {});
}

module.exports = { getRenderer, closeRenderer };
