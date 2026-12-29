/**
 * Cloud App Directory — learned pricing reader (dependency-free)
 * --------------------------------------------------------------
 * A trained model for pricing pages the hand-written rules in pricing-core.js can't read. It looks
 * at a page as text lines (htmlToLines) and answers two questions with two small logistic-regression
 * classifiers:
 *
 *   name   is this line a plan's name?        scored on short lines with a price or a
 *                                             contact-sales button below them
 *   price  is the amount on this line a       scored on every line with an amount
 *          plan's price, rather than an
 *          add-on, a usage allowance, a
 *          footnote or a table repeat?
 *
 * readPricing() pairs each plan price with the nearest plan name above it and reads the amount's
 * period, billing and unit with the same helpers the rules use.
 *
 * No weight here is set by hand. scripts/train-pricing-model.js learns them from the recorded
 * pricing pages (training-core.js), labelled with what was right: hand-entered pricing, the
 * corrections in scrape_corrections, and the rules' own readings. Retraining after new corrections
 * is how the reader improves. The weights live in pricing-model.json; without that file the model
 * is unavailable and the rules work alone.
 *
 * Node 18+. No dependencies.
 */
const fs = require("fs");
const path = require("path");

const MODEL_FILE = path.join(__dirname, "pricing-model.json");

// pricing-core requires this module too, so its helpers are looked up when first used.
const H = () => require("./pricing-core").readingHelpers;

// ---- What the classifiers see -----------------------------------------------------------------

const DIST = [1, 2, 3, 4, 6, 9, 14, 25];
const bucket = (n, edges) => { for (const e of edges) if (n <= e) return String(e); return "more"; };
const tokens = s => String(s || "").toLowerCase().replace(/\d+/g, "0").match(/[a-z0]+|[$€£+&%]/g) || [];
const NAME_REACH = 25;          // a plan name sits at most this many lines above its price
const CONTACT_REACH = 6;

/** Per-page facts every feature draws on, computed once. */
function pageContext(lines, appName) {
  const h = H();
  const n = lines.length;
  const clean = lines.map(l => String(l).split(h.HEADING_MARK).join("").trim());
  const head = lines.map(l => String(l).startsWith(h.HEADING_MARK));
  const prices = clean.map(l => [...l.matchAll(h.PRICE_RE)]);
  const hasPrice = prices.map(m => m.length > 0);
  const contact = clean.map(l => l.length <= 60 && h.CONTACT_SALES_RE.test(l));
  const known = h.nameTokens(appName);
  const ruleName = clean.map(l => !!h.asTierName(l, known));
  const distances = (flags, dir) => {
    const out = new Array(n).fill(Infinity);
    let last = -1;
    for (let k = 0; k < n; k++) {
      const i = dir > 0 ? n - 1 - k : k;
      if (last >= 0) out[i] = Math.abs(last - i);
      if (flags[i]) last = i;
    }
    return out;
  };
  const counts = new Map();
  clean.forEach(l => counts.set(l.toLowerCase(), (counts.get(l.toLowerCase()) || 0) + 1));
  const amountCounts = new Map();
  prices.forEach(ms => { if (ms[0]) { const a = h.parseAmount(ms[0]); amountCounts.set(a, (amountCounts.get(a) || 0) + 1); } });
  const short = clean.map((l, i) => !hasPrice[i] && l.length > 0 && l.length <= 32);
  const ctx = {
    lines, clean, head, prices, hasPrice, contact, known, ruleName, n, counts, amountCounts,
    nextPrice: distances(hasPrice, 1), prevPrice: distances(hasPrice, -1),
    nextContact: distances(contact, 1), nextHead: distances(head, 1), prevHead: distances(head, -1),
    prevRuleName: distances(ruleName, -1), prevShort: distances(short, -1)
  };
  // Plan cards repeat one layout: a line shaped like several others ("heading, price two lines
  // down") is more likely a card's name than a one-off.
  ctx.peers = new Map();
  for (let i = 0; i < n; i++) if (isNameCandidate(ctx, i)) ctx.peers.set(peerKey(ctx, i), (ctx.peers.get(peerKey(ctx, i)) || 0) + 1);
  return ctx;
}

function shape(ctx, j) {
  if (j < 0 || j >= ctx.n) return "edge";
  if (ctx.hasPrice[j]) return ctx.prices[j][0].index === 0 ? "pricestart" : "price";
  if (ctx.contact[j]) return "contact";
  if (ctx.head[j]) return "head";
  const len = ctx.clean[j].length;
  return len <= 24 ? "short" : len <= 80 ? "mid" : "long";
}
const peerKey = (ctx, i) => `${ctx.head[i] ? 1 : 0}|${bucket(ctx.nextPrice[i], DIST)}|${shape(ctx, i + 1)}`;

function isNameCandidate(ctx, i) {
  if (ctx.hasPrice[i]) return false;
  const c = H().cleanTierName(ctx.clean[i]);
  if (!c || c.length > 48 || c.split(/\s+/).length > 7 || /[.?!]$/.test(c)) return false;
  return ctx.nextPrice[i] <= NAME_REACH || ctx.nextContact[i] <= CONTACT_REACH;
}

function nameFeatures(ctx, i) {
  const h = H();
  const raw = ctx.clean[i], c = h.cleanTierName(raw);
  const words = c.split(/\s+/);
  const np = bucket(ctx.nextPrice[i], DIST);
  const f = ["bias", "nw:" + Math.min(words.length, 6), "len:" + bucket(c.length, [4, 8, 12, 16, 24, 32, 48])];
  for (const t of tokens(c)) f.push("w:" + t);
  if (ctx.head[i]) f.push("head", "head&np:" + np);
  if (words.every(w => /^[A-Z0-9&+]/.test(w))) f.push("title");
  if (c === c.toUpperCase() && /[A-Z]/.test(c)) f.push("upper");
  if (/^[a-z]/.test(c)) f.push("lowerstart");
  if (/\d/.test(c)) f.push("digit");
  if (/[:,]\s*$/.test(raw)) f.push("endpunct");
  if (ctx.ruleName[i]) f.push("rulename", "rulename&np:" + np);
  if (h.asHeadingTier(ctx.lines[i], ctx.known, "any")) f.push("ruleheading");
  if (h.NOT_A_TIER_RE.test(c)) f.push("notatier");
  if ([...ctx.known].some(k => c.toLowerCase().includes(k))) f.push("appname");
  f.push("np:" + np, "pp:" + bucket(ctx.prevPrice[i], DIST), "nc:" + bucket(ctx.nextContact[i], DIST), "nh:" + bucket(ctx.nextHead[i], DIST));
  f.push("n1:" + shape(ctx, i + 1), "n2:" + shape(ctx, i + 2), "p1:" + shape(ctx, i - 1));
  for (const t of tokens(ctx.clean[i + 1]).slice(0, 4)) f.push("n1w:" + t);
  for (const t of tokens(ctx.clean[i - 1]).slice(0, 4)) f.push("p1w:" + t);
  f.push("rep:" + bucket(ctx.counts.get(raw.toLowerCase()) || 1, [1, 2, 3, 5]));
  f.push("peer:" + bucket((ctx.peers.get(peerKey(ctx, i)) || 1) - 1, [0, 1, 2, 3, 5, 8]));
  f.push("pos:" + Math.min(9, Math.floor(10 * i / Math.max(1, ctx.n))));
  return f;
}

// The amount a price line is about: the first one that isn't an add-on, usage meter or saving.
function lineAmount(ctx, j) {
  const h = H();
  const line = ctx.clean[j];
  for (const m of ctx.prices[j]) {
    const after = line.slice(m.index + m[0].length), before = line.slice(0, m.index);
    if (h.NOISE_AFTER_RE.test(after) || h.USAGE_AFTER_RE.test(after) || h.NOISE_BEFORE_RE.test(before.trimEnd())) continue;
    return m;
  }
  return ctx.prices[j][0];
}

function priceFeatures(ctx, j) {
  const h = H();
  const line = ctx.clean[j], m = lineAmount(ctx, j);
  const before = line.slice(0, m.index), after = line.slice(m.index + m[0].length);
  const below = [after, ctx.clean[j + 1] || "", ctx.clean[j + 2] || ""].join("\n");
  const amount = h.parseAmount(m);
  const f = ["bias", "nprice:" + Math.min(3, ctx.prices[j].length), "len:" + bucket(line.length, [8, 16, 24, 40, 60, 90, 140, 200])];
  for (const t of tokens(before).slice(-4)) f.push("bw:" + t);
  for (const t of tokens(after).slice(0, 6)) f.push("aw:" + t);
  f.push("per:" + (h.detectPeriod(below) || "none"), "bill:" + (h.detectBilling(below) || "none"), "unit:" + (h.detectUnit(below) || "none"));
  if (h.NOISE_AFTER_RE.test(after)) f.push("noiseafter");
  if (h.USAGE_AFTER_RE.test(after)) f.push("usage");
  if (h.NOISE_BEFORE_RE.test(before.trimEnd())) f.push("noisebefore");
  if (!before.trim()) f.push("start");
  if (ctx.head[j]) f.push("head");
  f.push("amt:" + (amount === 0 ? "0" : bucket(amount, [1, 10, 100, 1000, 10000])));
  if (m[3]) f.push("cents");
  f.push("ph:" + bucket(ctx.prevHead[j], DIST), "pn:" + bucket(ctx.prevRuleName[j], DIST), "pt:" + bucket(ctx.prevShort[j], DIST));
  f.push("same:" + bucket(ctx.amountCounts.get(amount) || 1, [1, 2, 3, 5]));
  f.push("rep:" + bucket(ctx.counts.get(line.toLowerCase()) || 1, [1, 2, 3, 5]));
  f.push("p1:" + shape(ctx, j - 1), "n1:" + shape(ctx, j + 1));
  for (const t of tokens(ctx.clean[j - 1]).slice(0, 4)) f.push("p1w:" + t);
  for (const t of tokens(ctx.clean[j + 1]).slice(0, 4)) f.push("n1w:" + t);
  f.push("pos:" + Math.min(9, Math.floor(10 * j / Math.max(1, ctx.n))));
  return f;
}

// ---- Logistic regression ----------------------------------------------------------------------

const sigmoid = z => 1 / (1 + Math.exp(-Math.max(-30, Math.min(30, z))));
const score = (weights, feats) => sigmoid(feats.reduce((s, f) => s + (weights[f] || 0), 0));

/**
 * Train one classifier. `examples` is [{ f: [feature, ...], y: 0 | 1, w?: weight }]. AdaGrad with L2,
 * positives up-weighted to balance the classes. Deterministic for a given `seed`.
 */
function trainClassifier(examples, { epochs = 15, rate = 0.3, l2 = 1e-4, seed = 1 } = {}) {
  const weights = Object.create(null), g2 = Object.create(null);
  const pos = examples.filter(e => e.y).length;
  const posWeight = pos ? Math.min(10, (examples.length - pos) / pos) : 1;
  let s = seed;
  const rand = () => (s = (s * 1103515245 + 12345) % 2147483648) / 2147483648;
  const order = examples.map((_, i) => i);
  for (let epoch = 0; epoch < epochs; epoch++) {
    for (let i = order.length - 1; i > 0; i--) { const k = Math.floor(rand() * (i + 1)); [order[i], order[k]] = [order[k], order[i]]; }
    for (const idx of order) {
      const e = examples[idx];
      const err = (score(weights, e.f) - e.y) * (e.y ? posWeight : 1) * (e.w || 1);
      for (const f of e.f) {
        const g = err + l2 * (weights[f] || 0);
        g2[f] = (g2[f] || 0) + g * g;
        weights[f] = (weights[f] || 0) - rate * g / Math.sqrt(g2[f] + 1e-8);
      }
    }
  }
  // Tiny weights change no decision; leaving them out keeps the model file small.
  const out = {};
  for (const [f, w] of Object.entries(weights)) if (Math.abs(w) >= 0.005) out[f] = Math.round(w * 1e4) / 1e4;
  return out;
}

// ---- Labels: which lines held what was right --------------------------------------------------

const norm = s => String(s || "").toLowerCase().replace(/[®™]/g, "").replace(/\s+/g, " ").trim();
const amountsOf = t => [t.monthly, t.annualMonthly, t.yearlyEstimated ? null : t.yearly].filter(v => v != null);
const nameKeyOf = t => norm(String(t.name || "").split(" · ").pop());

/**
 * Find the lines a correct reading came from. `tiers` are the right plans for this page (or for this
 * product-line option). Returns { names: Set(line), prices: Set(line), aligned, total }: a plan
 * counts as aligned when its name line and (unless it is contact-sales) a line with one of its
 * amounts were found within reach below it.
 */
function labelLines(lines, tiers, appName) {
  const h = H();
  const ctx = pageContext(lines, appName);
  const names = new Set(), prices = new Set();
  const lineName = i => norm(h.cleanTierName(ctx.clean[i]).replace(/\s+plans?$/i, ""));
  let aligned = 0;
  for (const t of tiers) {
    const key = nameKeyOf(t);
    if (!key) continue;
    const nameLines = [];
    for (let i = 0; i < ctx.n; i++) {
      if (!isNameCandidate(ctx, i)) continue;
      const ln = lineName(i);
      if (ln === key || (ln.startsWith(key + " ") && ln.length <= key.length + 12)) nameLines.push(i);
    }
    const amounts = amountsOf(t);
    let best = null;
    for (const i of nameLines) {
      if (t.custom && !amounts.length) { if (ctx.nextContact[i] <= CONTACT_REACH) { best = { i, js: [] }; break; } continue; }
      const js = [];
      for (let j = i + 1; j < Math.min(ctx.n, i + NAME_REACH + 1); j++) {
        if (j > i + 1 && nameLines.includes(j)) break;
        if (ctx.hasPrice[j] && amounts.some(a => Math.abs(h.parseAmount(lineAmount(ctx, j)) - a) < 0.006)) js.push(j);
      }
      if (js.length && (!best || js[0] - i < best.js[0] - best.i)) best = { i, js };
    }
    if (!best) continue;
    aligned++;
    names.add(best.i);
    best.js.forEach(j => prices.add(j));
  }
  return { names, prices, aligned, total: tiers.length, ctx };
}

/** Training examples for one page: every name candidate and every price line, labelled. */
function examplesFor(lines, tiers, appName, weight = 1) {
  const { names, prices, aligned, total, ctx } = labelLines(lines, tiers, appName);
  const nameEx = [], priceEx = [];
  for (let i = 0; i < ctx.n; i++) {
    if (isNameCandidate(ctx, i)) nameEx.push({ f: nameFeatures(ctx, i), y: names.has(i) ? 1 : 0, w: weight });
    if (ctx.hasPrice[i]) priceEx.push({ f: priceFeatures(ctx, i), y: prices.has(i) ? 1 : 0, w: weight });
  }
  return { nameEx, priceEx, aligned, total };
}

// ---- Reading a page ---------------------------------------------------------------------------

let cached;
/** The trained model, or null when there is none (or PRICING_MODEL=off). */
function loadModel() {
  if (process.env.PRICING_MODEL === "off") return null;
  if (cached === undefined) {
    try { cached = JSON.parse(fs.readFileSync(MODEL_FILE, "utf8")); }
    catch (e) { cached = null; }
  }
  return cached;
}

const titleCase = s => s.replace(/\b[A-Z]{4,}\b/g, w => w.charAt(0) + w.slice(1).toLowerCase());

/**
 * Read plans from a page's lines with the model. Returns the same shape as extractPricing's tiers
 * part ({ tiers, enterprise, freePlan, currency }), plus `confidence` (the mean price probability
 * of the plans read), or null without a model.
 */
function readPricing(lines, { name, annualToggle = false, model = loadModel() } = {}) {
  if (!model) return null;
  const h = H();
  const ctx = pageContext(lines, name);
  const T = model.thresholds || { name: 0.5, price: 0.5 };
  const nameP = new Map();
  for (let i = 0; i < ctx.n; i++) if (isNameCandidate(ctx, i)) nameP.set(i, score(model.name, nameFeatures(ctx, i)));
  const nameAt = [...nameP].filter(([, p]) => p >= T.name).map(([i]) => i);

  const tiers = new Map(), probs = [], currencies = {};
  const tierFor = (n, order) => {
    const key = n.toLowerCase();
    if (!tiers.has(key)) tiers.set(key, { name: n, monthly: null, annualMonthly: null, yearly: null, yearlyEstimated: false, unit: "", startsAt: false, oneTime: false, custom: false, _order: order });
    return tiers.get(key);
  };
  for (let j = 0; j < ctx.n; j++) {
    if (!ctx.hasPrice[j]) continue;
    const p = score(model.price, priceFeatures(ctx, j));
    if (p < T.price) continue;
    const i = nameAt.filter(k => k < j && j - k <= NAME_REACH).pop();
    if (i === undefined) continue;
    const m = lineAmount(ctx, j);
    const line = ctx.clean[j];
    const after = [line.slice(m.index + m[0].length), ctx.clean[j + 1] || "", ctx.clean[j + 2] || ""].join("\n");
    const above = ctx.clean.slice(i, j).join(" ") + " " + line.slice(0, m.index);
    const amount = h.parseAmount(m), period = h.detectPeriod(after);
    const billing = h.detectBilling(after) || h.detectBilling(above) || (annualToggle ? "annual" : "");
    const oneTime = !period && /\b(?:one[- ]time|lifetime|perpetual|pay once)\b/i.test(after);
    const t = tierFor(titleCase(h.cleanTierName(ctx.clean[i])), i);
    let wrote = false;
    if (amount === 0) { if (t.monthly == null && t.annualMonthly == null) { t.monthly = 0; t.annualMonthly = 0; t.yearly = 0; wrote = true; } }
    else if (oneTime) { if (t.yearly == null && t.monthly == null) { t.yearly = amount; t.oneTime = true; wrote = true; } }
    else if (period === "year") { if (t.yearly == null) { t.yearly = amount; wrote = true; } }
    else if (billing === "annual") { if (t.annualMonthly == null) { t.annualMonthly = amount; wrote = true; } }
    else if (billing === "monthly") { if (t.monthly == null) { t.monthly = amount; wrote = true; } }
    else if (t.monthly == null && t.annualMonthly == null) { t.monthly = amount; wrote = true; }
    if (!wrote) continue;
    probs.push(p);
    if (amount) { const code = h.currencyCodeOf(m); currencies[code] = (currencies[code] || 0) + 1; }
    const unit = h.detectUnit(after);
    if (unit && !t.unit) t.unit = unit;
    if (/\b(?:starts? at|starting (?:at|from)|from)\s*$/i.test(line.slice(0, m.index))) t.startsAt = true;
  }
  // A plan name with a contact-sales button under it and no price of its own.
  for (const i of nameAt) {
    const n = titleCase(h.cleanTierName(ctx.clean[i]));
    if (tiers.has(n.toLowerCase()) || ctx.nextContact[i] > 4 || ctx.nextPrice[i] < ctx.nextContact[i]) continue;
    tierFor(n, i).custom = true;
  }
  const list = [...tiers.values()].sort((a, b) => a._order - b._order).map(t => {
    delete t._order;
    if (t.yearly == null && !t.oneTime && t.annualMonthly != null) { t.yearly = h.round2(t.annualMonthly * 12); t.yearlyEstimated = true; }
    if (t.yearly != null && !t.yearlyEstimated && t.annualMonthly == null && t.monthly == null && !t.oneTime && t.yearly > 0) t.annualMonthly = h.round2(t.yearly / 12);
    return t;
  }).slice(0, 12);
  const custom = list.find(t => t.custom && /\b(?:enterprise|custom|corporate)\b/i.test(t.name));
  return {
    tiers: list,
    enterprise: custom ? { available: true, price: null, note: "Contact sales for pricing" } : null,
    freePlan: list.some(t => t.monthly === 0 || t.annualMonthly === 0),
    currency: h.currencyOf(currencies),
    confidence: probs.length ? Math.round(1000 * probs.reduce((a, b) => a + b, 0) / probs.length) / 1000 : 0
  };
}

module.exports = { readPricing, loadModel, trainClassifier, examplesFor, labelLines, pageContext, nameFeatures, priceFeatures, isNameCandidate, score, MODEL_FILE };
