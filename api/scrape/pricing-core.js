/**
 * Cloud App Directory — pricing scraper (dependency-free)
 * -------------------------------------------------------
 * Finds an app's public pricing page and reads its plans: tier names, monthly and annual prices,
 * whether there is a free plan or trial, and whether an Enterprise / contact-sales option exists.
 *
 * scrapePricing({ appUrl, vendorUrl, name }) is the entry point. It ALWAYS resolves (never
 * throws) to a pricing object, because the backfill runs it over every app and one bad site must
 * not stop the rest:
 *
 *   {
 *     v: 1,
 *     status:     "found"      tiers were read from the page
 *               | "quote"      no published prices, but the vendor sells by quote / contact sales —
 *                              including a pricing page whose plans say "Pricing varies" /
 *                              "Request a quote" and carry no price at all (Workday)
 *               | "unreadable" a pricing page exists but its prices are loaded by JavaScript or
 *                              otherwise not in the HTML — the box links to it instead
 *               | "none"       no pricing page found
 *               | "blocked"    the vendor's site refuses automated checks (401 / 403 / 429 —
 *                              bot protection), so pricing has to be entered by hand
 *               | "error"      the vendor site could not be reached at all
 *     sourceUrl:  the pricing page that was read ("" when none),
 *     checkedAt:  ISO timestamp,
 *     currency:   "USD" | "EUR" | "GBP" | ...,
 *     freePlan:   true when a $0 / free-forever plan exists,
 *     tiers: [{
 *       name,                    // "Pro", "Business", ...
 *       monthly,                 // price per period when billed month-to-month (number | null)
 *       annualMonthly,           // per-month price when billed annually (number | null)
 *       yearly,                  // total per year (number | null) — published, or annualMonthly × 12; never monthly × 12
 *       yearlyEstimated,         // true when `yearly` was computed rather than published
 *       unit,                    // "user" | "device" | "" (flat price) — see priceUnit()
 *       startsAt,                // true for "Starts at $X" / "From $X"
 *       variants,                // on a "From $X" plan only: the versions the page names without
 *                                //   pricing them ("Max" → ["Max 5x", "Max 20x"]); see keepSavedVariants
 *       oneTime,                 // true for a perpetual licence rather than a subscription
 *       custom                   // true when the tier's price is "Contact sales"
 *     }],
 *     enterprise: { available, price, note } | null,
 *     manual:     true once an admin has edited it — the backfill leaves such records alone
 *     needsManual: true when an admin has to enter the pricing ("blocked"), with
 *     manualReason: why, in words the pricing card can show
 *   }
 *
 * Pricing pages are marketing pages, not data feeds, so this is deliberately conservative: a
 * price is only kept when a recognisable plan name sits just above it and a billing period sits
 * just after it. A missing tier is an honest gap; a wrong one is something staff would act on.
 * Nothing here invents an estimate — "Contact sales" is reported as exactly that.
 *
 * Free trials are never kept, neither as a note nor as a plan (see withoutFreeTrials).
 */

const { fetchWithTimeout, decodeEntities, tagAttribute, UA } = require("./scrape-core");
const pricingModel = require("./pricing-model");

const PRICING_VERSION = 1;

// Plan names vendors actually use. A tier line must contain one of these as a whole word,
// which is what separates "Business" (a plan) from "Get started" or "Most popular" (chrome).
const TIER_WORDS = [
  "free", "basic", "starter", "start", "essential", "essentials", "standard", "plus", "pro", "professional",
  "premium", "team", "teams", "business", "advanced", "growth", "scale", "scaleup", "enterprise",
  "ultimate", "individual", "personal", "organization", "organisation", "max", "hobby", "startup",
  "core", "lite", "light", "unlimited", "elite", "expert", "agency", "creator", "solo", "family",
  "premier", "launch", "foundation", "complete", "corporate", "small", "medium", "large", "power", "freelancer",
  "developer", "builder", "studio", "priority"
];
const TIER_RE = new RegExp(`\\b(?:${TIER_WORDS.join("|")})\\b`, "i");
// Badges that sit on the same line as a plan name and must not be read as part of it.
const BADGE_RE = /\b(?:most popular|recommended|best value|popular|new|save \d+%|limited time|current plan)\b|[★⭐]/gi;
// Short lines that look like plan names but are buttons, toggles or headings.
const NOT_A_TIER_RE = /^(?:get started|start(?: for)? free|start free trial|try (?:it )?(?:for )?free|buy now|sign up|contact (?:sales|us)|talk to sales|select plan|choose plan|learn more|compare plans|see all features|monthly|annual(?:ly)?|yearly|billed (?:annually|monthly|yearly)|free trial|upgrade|current plan|plans? (?:and|&) pricing|pricing|features|faq)$/i;

const CONTACT_SALES_RE = /\b(?:contact (?:sales|us)|talk to (?:sales|us|an expert|a specialist|our team)|custom pricing|custom quote|get a quote|request (?:a )?(?:quote|pricing)|let'?s talk|book a demo|request a demo|schedule a demo|get in touch|custom)\b/i;
// A pricing page that answers "ask us" instead of listing prices: Workday's plans each say
// "Pricing varies" over a "Request a Quote" button. Narrower than CONTACT_SALES_RE on purpose —
// "Contact us" and "Book a demo" sit on nearly every page, including ones whose prices load by
// JavaScript, so they say nothing about whether a price list exists.
// "Prices may vary slightly by region and currency" (App ahead) counts as well: with no amount on the
// page, the price is whatever the vendor says it is for you.
const QUOTE_ONLY_RE = /\b(?:pricing (?:may |can |will )?vary|pricing varies|prices? (?:may |can |will )?vary|request (?:a )?(?:quote|pricing)|get a (?:custom )?quote|custom (?:pricing|quote)|quote[- ]based|pricing (?:is )?(?:available )?(?:up)?on request|contact (?:sales|us) for (?:pricing|a quote))\b/i;
const MONEY_RE = /[$€£¥]\s?\d|\b\d[\d,.]*\s?(?:USD|EUR|GBP|CAD|AUD)\b/;
// Quote wording and not a single amount anywhere on the page.
const quoteOnlyPage = html => { const text = htmlToLines(html).join("\n"); return QUOTE_ONLY_RE.test(text) && !MONEY_RE.test(text); };
// A vendor with no pricing page at all, whose product page names no amount and only asks you to get
// in touch (Archon Secure: caci.com/archon, "Need more information? Contact Our Team"). Only for a
// page that isn't a pricing page: on one, missing amounts usually mean prices drawn by JavaScript.
const ASK_US_RE = /\b(?:contact (?:our|the) (?:sales )?team|contact (?:sales|us)|talk to (?:sales|us|our team|an expert|a specialist)|request (?:a )?(?:demo|quote|pricing)|get in touch|book a demo|schedule a demo)\b/i;
const askUsPage = html => { const text = htmlToLines(html).join("\n"); return ASK_US_RE.test(text) && !MONEY_RE.test(text); };
// Prices that belong to add-ons, usage meters or promotions rather than to a plan.
const NOISE_AFTER_RE = /^\s*(?:\/|per)?\s*(?:\d[\d,]*\s*)?(?:mtok\b|1\s?m\s+tokens?|million\b|k searches|credits?|requests?|calls?|gb|tb|mb|minutes?|mins?|hours?|hrs?|sms|messages?|emails?|contacts?|domains?|transactions?|events?|units?|api|tokens?|off\b|%|in credits|worth)/i;
// "$20/mo of usage included" is an allowance bundled into a plan, not the plan's price.
const USAGE_AFTER_RE = /^[^\n]{0,14}?\b(?:of|in) (?:usage|credits?|compute|spend)\b|^[^\n]{0,14}?\busage (?:included|credits?)\b/i;
const NOISE_BEFORE_RE = /\b(?:save|saving|up to|over|more than|worth|credits? of|discount|off|refund|raised|revenue|funding|valuation|million|billion|receive|get)\s*$/i;

// "Original price: $3.99 / Current price: $2.99": the label before a promotional price, and before
// the regular price it replaces.
const PROMO_GAP_RE = /^\s*(?:current|sale|now|discounted|promo(?:tional)?|special|intro(?:ductory)?) price\s*:?\s*$/i;
const ORIGINAL_PRICE_RE = /\b(?:original|regular|list|was|full) price\s*:?\s*$/i;

// ---- Learned knowledge (knowledge-core.js) ---------------------------------------------------
// What verified readings have taught the scraper, used on every app: words that name plans, billing
// captions the rules didn't know, product-line pages kept under a pricing page, page-data keys that
// hold prices, and pricing page paths. Empty until a loader is registered (knowledge-core.js does
// so when required), so the unit tests and anything without BigQuery read with the rules alone.
const NO_KNOWLEDGE = Object.freeze({ planWords: new Set(), billing: [], linePages: [], priceKeys: { monthly: [], annual: [] }, paths: [] });
let knowledge = NO_KNOWLEDGE, knowledgeLoader = null;
const setKnowledgeLoader = fn => { knowledgeLoader = fn; };
const useKnowledge = k => { knowledge = k ? { ...NO_KNOWLEDGE, ...k } : NO_KNOWLEDGE; };
// Captions compared as words: lower case, digits as "#", single spaces.
const phraseKey = s => String(s || "").toLowerCase().replace(/\d+/g, "#").replace(/\s+/g, " ").replace(/[\s.,;:!]+$/, "").trim();

// Private-use character prefixed to heading lines by htmlToLines(); never real page text.
const HEADING_MARK = "\uE000";
const CURRENCY = { "$": "USD", "US$": "USD", "€": "EUR", "£": "GBP", "CA$": "CAD", "A$": "AUD", "AU$": "AUD" };

/** Turn HTML into trimmed text lines, breaking at block-level tags so a plan card's name, price
 *  and caption land on separate lines while "$<span>16</span>" stays one token. */
// Hover tooltips are not part of the card they sit in. Google Workspace hangs a "Price details"
// tooltip (intro dates, "For all users", both prices) between each plan's name and its price,
// which pushed the price out of reach of the name. Only tooltips: other aria-hidden content
// stays, since some pages hide the visible price from screen readers and label it separately.
// Material tooltips only (data-mdc-tooltip-*): role="tooltip" is too loosely used — Issuu puts
// it on the wrapper around the visible "$5,000 Billed once every year".
const TOOLTIP_OPEN_RE = /<([a-z][a-z0-9-]*)\b(?=[^>]*\bdata-mdc-tooltip[\w-]*)[^>]*>/gi;
function dropTooltips(html) {
  let out = "", from = 0;
  for (const m of html.matchAll(TOOLTIP_OPEN_RE)) {
    if (m.index < from) continue;   // inside a tooltip already dropped
    const tag = m[1].toLowerCase(), tagRe = new RegExp(`<(/?)${tag}\\b[^>]*>`, "gi");
    tagRe.lastIndex = m.index + m[0].length;
    let depth = 1, end = -1, t;
    while (depth && (t = tagRe.exec(html))) { depth += t[1] ? -1 : t[0].endsWith("/>") ? 0 : 1; if (!depth) end = tagRe.lastIndex; }
    if (end < 0) continue;          // unbalanced markup: leave it
    out += html.slice(from, m.index) + " ";
    from = end;
  }
  return out + html.slice(from);
}

function htmlToLines(html) {
  const text = dropTooltips(String(html || "")
    // <template> content is NOT dropped: pages such as Jamf's keep their price cards in a
    // template that their script copies into view, so it is the real content, just inert.
    .replace(/<(script|style|noscript|svg|iframe)\b[^>]*>[\s\S]*?<\/\1>/gi, " "))
    .replace(/<!--([\s\S]*?)-->/g, " ")
    .replace(/<br\s*\/?>/gi, "\n")
    // Headings carry a marker so a card's own title can be recognised as its plan name.
    .replace(/<h[2-6]\b[^>]*>/gi, "\n" + HEADING_MARK)
    .replace(/<\/?(?:div|p|li|ul|ol|h[1-6]|section|article|header|footer|nav|main|aside|tr|td|th|table|thead|tbody|button|a|label|dt|dd|dl|figure|figcaption|summary|details)\b[^>]*>/gi, "\n")
    .replace(/<[^>]+>/g, " ");
  return decodeEntities(text).split(/\n/)
    .map(line => decodeEntities(line).replace(/\s+/g, " ").trim())
    .map(line => line === HEADING_MARK ? "" : line)
    // Inline web-component CSS (Linear ships :host{...} rules as text) is not page copy.
    .filter(line => line && !/[{};]\s*[a-z-]+\s*:/.test(line));
}

// "$12.50", "€9", "$15k", and the currency-code-after form some pages use ("28 USD /mo").
const PRICE_RE = /(US\$|CA\$|AU\$|A\$|[$€£])\s?(\d{1,3}(?:,\d{3})+|\d+)(?:\.(\d{1,5}))?\s?([kK])?(?![\d,])|(?<![\d.,$€£])(\d{1,3}(?:,\d{3})+|\d+)(?:\.(\d{1,5}))?\s?(USD|EUR|GBP|CAD|AUD)\b/g;

function parseAmount(match) {
  let n = match[1] !== undefined
    ? Number(match[2].replace(/,/g, "") + (match[3] ? "." + match[3] : ""))
    : Number(match[5].replace(/,/g, "") + (match[6] ? "." + match[6] : ""));
  if (match[4]) n *= 1000;
  return n;
}
const currencyCodeOf = match => match[1] !== undefined ? (CURRENCY[match[1]] || "USD") : match[7];

// A trailing comma too: Basecamp heads each card "Freelancer, $25/mo", so the text before the
// price is "Freelancer,".
function cleanTierName(line) {
  return String(line || "").replace(HEADING_MARK, "").replace(BADGE_RE, " ").replace(/\s+/g, " ").replace(/^[\s\-–—•|:]+|[\s\-–—•|:,]+$/g, "").trim();
}

// Words a plan name may carry besides plan vocabulary ("Enterprise Plan", "Business License").
const TIER_SUFFIXES = new Set(["plan", "plans", "seat", "license", "licence", "edition", "tier", "ai", "plus", "+", "annual", "monthly", "yearly"]);
// Words that mark a line as a feature, add-on or caption rather than a plan, even when it also
// contains a plan word: "Priority Support", "Standard Storage", "Enterprise Pricing Available".
const FEATURE_WORDS = new Set(["support", "storage", "placeholder", "pricing", "price", "prices", "available", "trial", "page",
  "sso", "integration", "integrations", "capabilities", "security", "companies", "include", "includes", "included", "sales",
  "pilot", "to", "devices", "monitored", "areas", "certificate", "manager", "management", "automatically", "block",
  "customized", "reporting", "api", "calendar", "tools", "size", "requests", "rates", "fields", "features", "add-on",
  "addon", "only", "in", "of", "for", "with", "the", "and", "all", "more", "contact", "demo", "quote", "credits", "users",
  "seats", "members", "options", "details", "services", "solutions", "program", "partner", "savings", "discount",
  "now", "here", "today", "access", "level", "grade", "ready", "data", "analytics", "onboarding", "migration"]);
const TIER_WORD_SET = new Set(TIER_WORDS);

function asTierName(line, known) {
  const name = cleanTierName(line).replace(/[®™]/g, "").trim();
  if (!name || name.length > 32 || /[$€£?:!,.()&/]|\d{3,}/.test(name)) return "";
  const words = name.split(/\s+/);
  // A card's heading made of words verified readings have used as plan names ("Foundations").
  const learned = w => String(line).includes(HEADING_MARK) && knowledge.planWords.has(w);
  const lower = name.toLowerCase().replace(/\+/g, " + ").split(/\s+/).filter(Boolean);
  if (words.length > 3 || NOT_A_TIER_RE.test(name) || (!TIER_RE.test(name) && !lower.some(learned))) return "";
  if (/^(?:why|how|what|which|compare|choose|all|our|for|with|get|see|view|the|your|and|need|is|are|best|more|upgrade|try)\b/i.test(name)) return "";
  // "Free trial", "free forever", "plan details" and similar are captions, not plan names.
  if (/^(?:free (?:trial|forever|for|to)|plan details|all plans|your plan|the plan|per plan|plan)$/i.test(name)) return "";
  // Every word must be plan vocabulary, a plan suffix, a number, or part of the app's own name
  // ("TeamGantt Enterprise") — with room for at most one unrecognised word ("Team Advantage").
  let unknown = 0;
  for (const raw of name.toLowerCase().replace(/\+/g, " + ").split(/\s+/).filter(Boolean)) {
    const w = raw.replace(/^[-–]+|[-–]+$/g, "");
    if (FEATURE_WORDS.has(w)) return "";
    if (TIER_WORD_SET.has(w) || TIER_SUFFIXES.has(w) || /^\d{1,2}$/.test(w) || (known && known.has(w)) || learned(w)) continue;
    if (++unknown > 1) return "";
  }
  return name.replace(/\s+plans?$/i, "")
    // "Otter Pro Annual" and "Otter Pro Monthly" are one plan billed two ways.
    .replace(/\s+(?:annual|monthly|yearly)$/i, "")
    // "ENTERPRISE" → "Enterprise"; short all-caps words such as "AI" or "CC" stay as written.
    .replace(/\b[A-Z]{4,}\b/g, w => w.charAt(0) + w.slice(1).toLowerCase())
    .replace(/\b\w/g, c => c.toUpperCase()).replace(/\bAi\b/g, "AI");
}

// A card's own heading names its plan even when the name is a product rather than plan
// vocabulary ("Jamf for Mac", "Jamf Now"). Only short headings qualify, and section headings
// ("Compare plans", "Add-ons", "Frequently asked questions") never do.
// `mode` "app": only headings that name the app itself ("Jamf for Mac", "TeamViewer Business").
// `mode` "any": any qualifying heading — used only when a page has no recognisable plans at all,
// because on a normal page a non-plan heading next to a price is usually an add-on or product
// ("Load Balancing", "Custom Domain") rather than a plan.
function asHeadingTier(line, known, mode) {
  if (!mode || !String(line || "").startsWith(HEADING_MARK)) return "";
  const name = cleanTierName(line).replace(/[®™]/g, "").trim();
  if (!name || name.length > 40 || name.split(/\s+/).length > 5 || /[$€£?!()]|\d{3,}/.test(name)) return "";
  if (/\b(?:preview|beta|hours?|consulting|services?|onboarding|training|platform)\b/i.test(name)) return "";
  if (/\b(?:compare|comparison|faq|frequently|questions?|add-?ons?|extras|features?|included|includes|everything|why|how|what|testimonials?|customers?|pricing|plans? (?:for|and)|calculator|resources|contact|support|get started|trusted|reviews?|specifications?|details|starting|only|perfectly|brand|overview|summary|table|minimum|discount|offer|promo)\b/i.test(name)) return "";
  if (mode === "app") {
    const words = name.toLowerCase().match(/[a-z0-9]+/g) || [];
    if (!words.some(w => known && known.has(w))) return "";
  }
  if (NOT_A_TIER_RE.test(name) || /^(?:for|the|our|your|all|a|an|get|see|try|start)\b/i.test(name)) return "";
  return name.replace(/\b[A-Z]{4,}\b/g, w => w.charAt(0) + w.slice(1).toLowerCase());
}

const isPureTierName = name => !!name && name.toLowerCase().replace(/\+/g, " plus ").split(/\s+/).filter(Boolean)
  .every(w => TIER_WORD_SET.has(w));

// Lower-cased distinctive words of an app's name, for recognising "Socure Launch" as a plan name
// and for checking that a pricing page is about this app at all.
const GENERIC_NAME_WORDS = new Set(["app", "apps", "the", "and", "for", "inc", "pro", "enterprise", "business", "cloud",
  "software", "suite", "platform", "online", "now", "group", "data", "desktop", "network", "studio", "code", "secure",
  "team", "teams", "plus", "free", "premium", "standard", "basic", "online", "services", "solutions", "system", "systems"]);
function nameTokens(name) {
  return new Set((String(name || "").toLowerCase().normalize("NFKD").replace(/[\u0300-\u036f]/g, "")
    .match(/[a-z0-9]+/g) || []).filter(w => w.length > 2 && !GENERIC_NAME_WORDS.has(w)));
}

function detectUnit(after) {
  // One optional qualifier word is allowed: "per macOS device", "per active user".
  const m = after.match(/(?:\/|\bper|\ba|\beach)\s*(?:(?:active|paid|full|billable|additional|managed|macos|mobile|ios|ipados|windows|android)\s+)?(user|seat|member|editor|host|agent|licen[cs]e|person|employee|admin|creator|collaborator|developer|learner|teammate|device|endpoint|mailbox)s?\b/i)
    // "$13 seat/month" (Lattice): the unit straight after the amount, then the period.
    || after.match(/^\s*(user|seat|member|licen[cs]e|person|employee|device)s?\s*\/\s*(?:mo|month|yr|year)\b/i);
  return m ? priceUnit(m[1]) : "";
}

// Pricing pages say "seat", "member", "license", "editor" and so on, but to someone reading the
// directory they all mean one person's access. Only three units are kept, matching PRICE_UNITS in
// index.html: "" (flat price), "user", and "device" for per-machine pricing (devices, endpoints, hosts).
function priceUnit(raw) {
  const u = String(raw || "").trim().toLowerCase();
  if (!u) return "";
  return /^(?:device|endpoint|host)s?$/.test(u) ? "device" : "user";
}

function detectPeriod(after) {
  // "$200 billed up front" under an annual-discount price is the year's total.
  if (/^[\s).]*billed (?:up ?front|once a year)\b/i.test(after)) return "year";
  const month = after.search(/\/\s*mo\b|\/\s*month|\bper\s+(?:\w+\s*[/,]\s*)?(?:per\s+)?month|\ba month\b|\bmonthly\b|\bmo\.|\/mo\b|\bmonth\b/i);
  const year = after.search(/\/\s*yr\b|\/\s*year|\bper\s+(?:\w+\s*[/,]\s*)?(?:per\s+)?year|\ba year\b|\bannually\b|\byearly\b|\bannual\b|\byear\b/i);
  if (month < 0 && year < 0) return "";
  if (month < 0) return "year";
  if (year < 0) return "month";
  return month < year ? "month" : "year";
}

// `learned: false` reads with the built-in wording only (what knowledge-core.js learns from).
function detectBilling(context, { learned = true } = {}) {
  if (/\b(?:billed|paid|pay|paying|charged)\s+(?:annually|yearly|per year|once a year|each year)|\bannual (?:billing|plan|subscription|commitment)|\bwhen (?:billed|paid|paying) (?:annually|yearly)|\byearly billing\b/i.test(context)) return "annual";
  if (/\b(?:billed|paid|pay|paying|charged)\s+monthly|\bmonth[- ]to[- ]month\b|\bmonthly billing\b|\bwhen (?:billed|paid|paying) monthly/i.test(context)) return "monthly";
  // Captions a verified reading showed the wording above misses.
  if (learned && knowledge.billing.length) {
    const c = phraseKey(context);
    const hit = knowledge.billing.find(b => c.includes(b.phrase));
    if (hit) return hit.meaning;
  }
  return "";
}

/**
 * Some pages lay their plan cards out row by row rather than card by card (Airtable): every plan
 * name, then every description, then every headline price, then a second row of alternative
 * prices ("$24 billed monthly" under the "$20 billed annually" ones). Reading each price against
 * the nearest name above it fails there, so this reads the grid by column position instead.
 * Returns [{ name, cell, alt }] in column order, or null when the page isn't laid out this way.
 */
const GRID_CELL_RE = /^(?:free|custom(?: pricing)?|contact (?:sales|us)|let'?s talk|talk to sales)$/i;
function readPlanGrid(lines, known) {
  const clean = l => l.split(HEADING_MARK).join("").trim();
  const isBadge = l => !clean(l).replace(BADGE_RE, "").trim();
  const startsWithPrice = l => { const m = [...clean(l).matchAll(PRICE_RE)][0]; return !!m && m.index === 0; };   // PRICE_RE is global, so no .match()
  const isCell = l => startsWithPrice(l) || GRID_CELL_RE.test(clean(l));
  for (let i = 0; i < lines.length; i++) {
    // A header row: three or more plan names on consecutive lines (badges may sit between them).
    const names = [];
    let j = i;
    for (; j < lines.length && names.length < 8; j++) {
      if (isBadge(lines[j])) continue;
      const n = asTierName(clean(lines[j]), known);
      if (!n || clean(lines[j]).length > 32 || names.some(x => x.toLowerCase() === n.toLowerCase())) break;
      names.push(n);
    }
    if (names.length < 3) continue;
    // Skip the row of descriptions; the price row starts at the first cell within reach.
    let k = j;
    while (k < Math.min(lines.length, j + names.length * 3 + 2) && !isCell(lines[k])) k++;
    const cells = [];
    while (k < lines.length && cells.length < names.length) {
      if (!isCell(lines[k])) break;
      const caption = [];
      let c = k + 1;
      while (c < lines.length && caption.length < 3 && !isCell(lines[c])) caption.push(clean(lines[c++]));
      cells.push({ text: clean(lines[k]), caption: caption.join(" ") });
      k = c;
    }
    if (cells.length !== names.length) { i = j - 1; continue; }
    // An optional second row of prices, one per priced column, each saying how it's billed.
    const priced = cells.map((cell, idx) => startsWithPrice(cell.text) ? idx : -1).filter(idx => idx >= 0);
    const alts = [];
    for (let a = k; a < Math.min(lines.length, k + 4) && alts.length < priced.length && startsWithPrice(lines[a]); a++) alts.push(clean(lines[a]));
    const grid = names.map((name, idx) => ({ name, cell: cells[idx], alt: null }));
    if (alts.length === priced.length && alts.every(l => detectBilling(l))) priced.forEach((idx, n) => { grid[idx].alt = alts[n]; });
    return grid;
  }
  return null;
}

/**
 * Pull plan tiers out of a pricing page's HTML. Pure function, no network — the unit tests feed
 * it fixtures, and scrapePricing() feeds it the fetched page.
 */
/**
 * True when the page's billing switch is set to annual: a role="switch" that is checked and whose
 * label says annual or yearly. Google Workspace: aria-checked="true" aria-label="Annual (Save 16%
 * with 1 year commitment)" over prices that only say "/ user per month". Read from the HTML, so it
 * works without a browser (the deployed Re-check has none).
 */
function annualToggleOn(html) {
  for (const [tag] of String(html || "").matchAll(/<[a-z][^>]*\brole=["']switch["'][^>]*>/gi)) {
    const label = (tag.match(/\baria-label=["']([^"']*)["']/i) || [])[1] || "";
    if (/\baria-checked=["']true["']/i.test(tag) && /\b(?:annual(?:ly)?|yearly)\b/i.test(label)) return true;
  }
  return false;
}

// The same page with its billing switch flipped to monthly (render-core.js reads it when the
// switch is on annual): fill in each plan's month-to-month price where the annual reading had none.
function addMonthlyReading(extracted, monthlyHtml, name) {
  if (!monthlyHtml) return extracted;
  const monthly = extractPricing(monthlyHtml, { name });
  for (const t of extracted.tiers) {
    if (t.custom || t.monthly != null) continue;
    const m = monthly.tiers.find(x => x.name.toLowerCase() === t.name.toLowerCase() && (x.group || "") === (t.group || ""));
    if (m && m.monthly != null) t.monthly = m.monthly;
  }
  return extracted;
}

// Subscriptions the page's own data lists by length, for a plan card whose price has no period
// beside it: Grammarly's Pro card shows only "$12 USD", while its page data holds the plan as
// "price":144,"periodMonths":12 (that $12 a month, billed yearly) and "price":30,"periodMonths":1.
// The data is usually a JSON string inside the page, so its quotes may be escaped (\"price\").
const PERIOD_DATA_RE = /\\?"price\\?"\s*:\s*(\d+(?:\.\d+)?)(?:(?!\\?"price\\?")[\s\S]){0,300}?\\?"periodMonths\\?"\s*:\s*(\d+)/g;
function periodsFromPageData(html) {
  return [...String(html).matchAll(PERIOD_DATA_RE)].map(m => ({ price: Number(m[1]), months: Number(m[2]), at: m.index }));
}
// { yearly, monthly } when `amount` is a yearly subscription's price per month, else null. The
// monthly price is the 1-month subscription listed just before that yearly one.
function yearFromPageData(periods, amount) {
  const year = periods.find(p => p.months === 12 && Math.abs(p.price - amount * 12) < 0.01);
  if (!year) return null;
  const month = periods.filter(p => p.months === 1 && p.at < year.at && year.at - p.at < 3000).pop();
  return { yearly: year.price, monthly: month ? month.price : null };
}

function extractPricing(html, { name: appName, headings } = {}) {
  // Plan vocabulary and app-named headings first; any card heading only if that finds nothing.
  if (headings === undefined) {
    const first = extractPricing(html, { name: appName, headings: "app" });
    return first.tiers.some(t => !t.custom) ? first : extractPricing(html, { name: appName, headings: "any" });
  }
  const known = nameTokens(appName);
  const lines = htmlToLines(html);
  let periods = null;   // the page data's subscription lengths, read only when a price needs them
  const annualShown = annualToggleOn(html);
  // Cents rendered as their own superscript element arrive as "$\n20\n00\n/mo".
  const text = lines.join("\n").replace(/((?:US\$|CA\$|AU\$|A\$|[$€£])\s?\d[\d,]*)\n(\d{2})(?=\n)/g, "$1.$2");
  const prices = [...text.matchAll(PRICE_RE)];

  const currencies = {};
  const tiers = new Map(); // name (lowercased) -> tier
  const tierFor = name => {
    const key = name.toLowerCase();
    if (!tiers.has(key)) tiers.set(key, { name, monthly: null, annualMonthly: null, yearly: null, yearlyEstimated: false, unit: "", startsAt: false, oneTime: false, custom: false, _order: tiers.size });
    return tiers.get(key);
  };

  // A row-by-row card grid is read by column first; the per-price pass below then only fills
  // slots the grid left empty (first reading wins).
  const grid = readPlanGrid(lines, known);
  for (const { name, cell, alt } of grid || []) {
    const tier = tierFor(name);
    if (/^free$/i.test(cell.text)) { tier.monthly = 0; tier.annualMonthly = 0; tier.yearly = 0; continue; }
    if (GRID_CELL_RE.test(cell.text)) { tier.custom = true; continue; }
    for (const reading of [`${cell.text} ${cell.caption}`, alt].filter(Boolean)) {
      const m = [...reading.matchAll(PRICE_RE)][0];
      if (!m) continue;
      const after = reading.slice(m.index + m[0].length);
      const amount = parseAmount(m), period = detectPeriod(after), billing = detectBilling(after);
      // "$0" under a paid plan is a counter that animates up to the real price (GitHub) or a promo;
      // leave that column to the per-price pass, which knows the same rule.
      if (amount === 0) break;
      if (billing === "annual" && tier.annualMonthly == null && period !== "year") tier.annualMonthly = amount;
      else if (billing === "monthly" && tier.monthly == null) tier.monthly = amount;
      else if (period === "year" && tier.yearly == null) tier.yearly = amount;
      else if (period === "month" && !billing && tier.monthly == null) tier.monthly = amount;
      else continue;
      const code = currencyCodeOf(m); currencies[code] = (currencies[code] || 0) + 1;
      const unit = detectUnit(after);
      if (unit && !tier.unit) tier.unit = unit;
    }
  }

  // A strike-through list price followed directly by a promo price ("$8.75 $4.38 USD per
  // user / month") is one reading: the list price, captioned by whatever follows the run. The
  // list price is the higher of the two, whichever comes first — Google Workspace prints both
  // "$7.00 $3.50" and "$3.50 $7 **" for the same plan, and its promo amount changes per visit.
  const groups = [];
  for (const m of prices) {
    const last = groups[groups.length - 1];
    // The same pair labelled for screen readers, each price on its own line: "Original price:
    // $3.99" over "Current price: $2.99" (1Password's first-year promotion). The plan's price is the
    // original one, captioned by what follows the current one ("Per month. Billed yearly.").
    if (last && PROMO_GAP_RE.test(text.slice(last.end, m.index)) && ORIGINAL_PRICE_RE.test(text.slice(Math.max(0, last.start - 40), last.start))) {
      if (parseAmount(m) > parseAmount(last.m)) last.m = m;
      last.end = m.index + m[0].length;
      last.prev = m.index;
      continue;
    }
    if (last && /^\s*(?:USD|EUR|GBP)?\s*$/.test(text.slice(last.end, m.index))) {
      // Only a discount-sized gap: "$120 $1,140" is a monthly price beside its yearly total
      // (TeamGantt), where the first is the plan's monthly price.
      // And only side by side on one line: prices on consecutive lines are a table's cells
      // (KnowBe4's volume tiers), not a list price and its promo.
      // (Measured from where the previous price starts: PRICE_RE's optional space before "k"
      // swallows a line break after the amount, so the gap after it can look empty.)
      const a = parseAmount(m), b = parseAmount(last.m);
      if (a > b && b > 0 && a / b < 4 && !text.slice(last.prev, m.index).includes("\n")) last.m = m;
      last.end = m.index + m[0].length;
      last.prev = m.index;
      continue;
    }
    groups.push({ m, start: m.index, end: m.index + m[0].length, prev: m.index });
  }

  // Cards that put the price at the bottom, under a feature list (Lattice: "Performance", a
  // description, "Key Features", ten features, then "$10 seat/month"), are out of reach of the
  // usual eight-line look-up for a name. A page counts as laid out that way when some price has
  // its nearest heading beyond that reach with a feature-list label in between; only then are its
  // prices named by heading. Headings by a price on other pages are usually add-ons ("Load
  // Balancing"), and far ones are menus ("Blog") or page sections, so the label is required.
  const cardLines = i => text.slice(Math.max(i ? groups[i - 1].end : 0, groups[i].start - 2500), groups[i].start).split("\n").slice(-31);
  const FEATURE_LIST_RE = /^(?:key features|features|includes?|included|what'?s included|everything in\b.*|all of\b.*|also includes)\s*:?$/i;
  const cardBottomPage = groups.some((g, i) => {
    const card = cardLines(i);
    const h = card.map(l => l.startsWith(HEADING_MARK)).lastIndexOf(true);
    // The heading must read as a card's name: Typeform's "Compare all plans" table is not one.
    return h >= 0 && h < card.length - 9 && !!asHeadingTier(card[h], known, "any") && card.slice(h + 1).some(l => FEATURE_LIST_RE.test(l.trim()));
  });
  for (let i = 0; i < groups.length; i++) {
    const { m, start, end } = groups[i];
    const prevEnd = i ? groups[i - 1].end : 0;
    const nextStart = groups[i + 1] ? groups[i + 1].start : text.length;
    const after = text.slice(end, Math.min(nextStart, end + 140));
    // Heading markers are structure, not words; a price inside a heading ("Starts at" / <h3>$284)
    // must still read as directly following its caption.
    const before = text.slice(Math.max(prevEnd, start - 400), start).split(HEADING_MARK).join("");
    const amount = parseAmount(m);

    if (NOISE_AFTER_RE.test(after) || USAGE_AFTER_RE.test(after) || NOISE_BEFORE_RE.test(before.trimEnd())) continue;

    // The plan name: nearest line above the price that reads like one. Look past the price's
    // own line first ("Business $20 per seat/month"), then up to eight lines back.
    const beforeLines = text.slice(Math.max(0, start - 600), start).split("\n");
    let name = "";
    const sameLine = beforeLines[beforeLines.length - 1];
    if (sameLine) name = asTierName(sameLine.replace(/\b(?:starts? at|starting at|from|only)\b/gi, ""), known);
    for (let k = beforeLines.length - 2; !name && k >= Math.max(0, beforeLines.length - 9); k--) {
      name = asTierName(beforeLines[k], known);
      // Several plan names stacked directly above one price are a card title plus a
      // "compared to" label, or a table header row; the topmost is the card's own name.
      // Only pure plan names stack ("Plus" over "Standard"); "Advanced admin controls" is a feature row.
      // A seat type ("Standard seat" under "Team") is not stacked; it is named after its card below.
      while (name && !/\sseat$/i.test(name) && k > 0 && isPureTierName(asTierName(beforeLines[k - 1], known))) name = asTierName(beforeLines[--k], known);
    }
    // No plan-vocabulary name nearby: fall back to the card's own heading (see asHeadingTier).
    for (let k = beforeLines.length - 2; !name && headings && k >= Math.max(0, beforeLines.length - 9); k--) {
      name = asHeadingTier(beforeLines[k], known, headings);
    }
    // On a page whose cards put the price at the bottom (cardBottomPage, worked out below), the
    // card's name is the nearest heading above the price — never past the previous price, so a
    // card can't take its neighbour's name.
    if (!name && headings && cardBottomPage) {
      const card = cardLines(i);
      for (let k = card.length - 2; !name && k >= 0; k--) {
        if (card[k].startsWith(HEADING_MARK)) { name = asHeadingTier(card[k], known, "any"); if (!name) break; }
      }
    }
    if (!name) continue;
    // "Upgrade from 15.x" is a discount for people who already own an older version, not a plan.
    // The label isn't plan vocabulary, so the name search above walks past it to the plan before
    // ("Individual"); the row's own label, just above the price, is what says it's an upgrade.
    const rowLabel = beforeLines.slice(0, -1).reverse().map(l => l.split(HEADING_MARK).join("").trim()).find(l => l && !/^\(info\)$/i.test(l)) || "";
    if (/^upgrade\b/i.test(sameLine || "") || /^upgrade\b/i.test(rowLabel)) continue;
    // "Standard seat" / "Premium seat" are seat types inside a plan card ("Team"): name them
    // after the plan so Team's seats aren't mistaken for plans of their own.
    if (/\sseat$/i.test(name)) {
      const plan = beforeLines.slice(-14).reverse().find(l => l.startsWith(HEADING_MARK) && asTierName(l, known) && !/\sseat$/i.test(asTierName(l, known)));
      name = name.replace(/\sSeat$/, " seat");
      if (plan) name = `${asTierName(plan, known)} · ${name}`;
    }
    // A card that says "Custom" or "Contact sales" under its name has no list price; a number
    // further down (a comparison row, a usage allowance) belongs to something else.
    const nameAt = beforeLines.map(l => asTierName(l, known) || asHeadingTier(l, known, headings)).lastIndexOf(name);
    // Only the line directly under the name counts, and only on card layouts: a row-by-row grid
    // (read above) puts other plans' cells between a name and its price.
    // Slack puts a tagline between the name and "Contact sales for pricing", so the first three
    // lines of the card are checked.
    const underName = nameAt >= 0 ? beforeLines.slice(nameAt + 1).map(cleanTierName).filter(l => l.replace(BADGE_RE, "").trim()).slice(0, 3) : [];
    if (!grid && underName.some(l => !/^free$/i.test(l) && (GRID_CELL_RE.test(l) || /^contact (?:sales|us) for (?:pricing|a quote)$/i.test(l)))) {
      tierFor(name).custom = true;
      continue;
    }
    // A price inside a long sentence is a footnote or FAQ answer, not a plan's price.
    const priceLine = (text.slice(text.lastIndexOf("\n", start) + 1, start) + text.slice(start).split("\n")[0]);
    // A billing caption under the headline price is the exception: "Per month with annual
    // subscription discount ($200 billed up front). $20 if billed monthly." carries the plan's
    // other two prices.
    const billingCaption = /\b(?:if|when) billed (?:monthly|annually|yearly)\b|\bbilled up ?front\b/i.test(priceLine);
    if (priceLine.length > (billingCaption ? 160 : 90)) continue;

    const period = detectPeriod(after);
    // A store's price with a Buy button under it and no billing period is a licence bought once
    // (Bare Bones: "$59.99" then "Buy Download").
    const buyNext = /^\s*(?:buy|add to cart)\b/i.test(after);
    const oneTime = !period && (buyNext || /\b(?:one[- ]time|lifetime|perpetual|forever license|pay once|once)\b/i.test(after + " " + before.slice(-80)));
    const isFree = amount === 0;
    let dataYear = null;
    if (!period && !oneTime && !isFree) {
      dataYear = yearFromPageData(periods || (periods = periodsFromPageData(html)), amount);
      if (!dataYear) continue;
    }

    // A plan literally called "Free" that shows a price is a mislabelled reading (usually a
    // tab header row stacked above the real card), not a paid free plan.
    if (!isFree && /^free$/i.test(name)) continue;
    // "$0" next to a paid plan's name is a promo, a usage meter or an add-on, not the plan's price.
    if (isFree && !/\b(?:free|basic|personal|hobby|starter|community|individual|lite)\b/i.test(name)
      && !/^\W*(?:\/\s*\w+\s*)?free\b/i.test(after.slice(0, 30))) continue;

    const tier = tierFor(name);
    const nameLine = before.split("\n").reverse().find(l => asTierName(l, known)) || "";
    // A billing caption above the price counts only from the plan's own name down: the lines
    // above the name are the previous card, whose feature list can end in "Annual billing"
    // (Basecamp), which says nothing about this card's price.
    const captionAbove = beforeLines.slice(nameAt >= 0 ? Math.max(nameAt, beforeLines.length - 2) : -2).join(" ").split(HEADING_MARK).join("");
    // Below the price, likewise: a bare "Annual billing" further down the card is a feature-list
    // item (Basecamp), not the price's caption. Only that exact label is skipped past the first
    // lines — "Annual | Billed monthly … an annual commitment of $132" (DocuSign) is a caption.
    const captionBelow = after.split("\n").map((l, i) => i > 2 && /^\s*(?:annual|yearly|monthly) billing\s*$/i.test(l) ? "" : l).join("\n");
    const billing = detectBilling(captionBelow) || detectBilling(captionAbove)
      // "Otter Pro Annual: $6.67" — the name line may end in a colon or dash before the price.
      || (/\b(?:annual|yearly)[\s:,\-–]*$/i.test(nameLine) ? "annual" : /\bmonthly[\s:,\-–]*$/i.test(nameLine) ? "monthly" : "")
      // No wording of its own, but the page's billing switch is on "Annual": a per-month price is
      // what each month costs on the annual commitment (see annualToggleOn).
      || (annualShown ? "annual" : "");
    // First reading wins for each slot: later repeats on the page are usually the comparison
    // table restating the same numbers, or a different seat type within the same plan.
    let wrote = false;
    if (isFree) {
      if (tier.monthly == null && tier.annualMonthly == null) { tier.monthly = 0; tier.annualMonthly = 0; tier.yearly = 0; wrote = true; }
    } else if (oneTime) {
      if (tier.monthly == null && tier.annualMonthly == null && tier.yearly == null) { tier.yearly = amount; tier.oneTime = true; wrote = true; }
    } else if (dataYear) {
      if (tier.annualMonthly == null) {
        tier.annualMonthly = amount; tier.yearly = dataYear.yearly;
        if (tier.monthly == null && dataYear.monthly != null) tier.monthly = dataYear.monthly;
        wrote = true;
      }
    } else if (period === "year") {
      if (tier.yearly == null) { tier.yearly = amount; wrote = true; }
    } else if (billing === "annual") {
      if (tier.annualMonthly == null) { tier.annualMonthly = amount; wrote = true; }
    } else if (billing === "monthly") {
      if (tier.monthly == null) { tier.monthly = amount; wrote = true; }
    } else if (tier.monthly == null && tier.annualMonthly == null) {
      // No billing caption at all: the price is a plain monthly price.
      tier.monthly = amount; wrote = true;
    }
    if (!wrote) continue;

    if (!isFree) { const code = currencyCodeOf(m); currencies[code] = (currencies[code] || 0) + 1; }
    // Units sometimes precede the number ("Full seat $16 /mo").
    const unit = detectUnit(after) || (/\b(seat|user|member|editor|host)\b\s*$/i.exec(before.trimEnd()) || [])[1] || "";
    if (unit && !tier.unit) tier.unit = priceUnit(unit);
    if (/\b(?:starts? at|starting (?:at|from)|from)\s*$/i.test(before.trimEnd()) || /^\s*\+|\bstarting\b/i.test(after.slice(0, 20))) tier.startsAt = true;
  }

  // Enterprise / contact-sales plans have no number to anchor on, so find them by name.
  let enterprise = null;
  for (let i = 0; i < lines.length; i++) {
    const name = asTierName(lines[i], known);
    if (!name || !/\b(?:enterprise|corporate|custom)\b/i.test(name)) continue;
    const window = lines.slice(i + 1, i + 8).join(" ");
    // "Claude Enterprise" in an FAQ is the "Enterprise" plan already read, not a second one.
    const bare = n => n.toLowerCase().split(/\s+/).filter(w => !known.has(w)).join(" ");
    const existing = tiers.get(name.toLowerCase()) || [...tiers.values()].find(t => bare(t.name) === bare(name));
    const hasPrice = existing && (existing.monthly != null || existing.annualMonthly != null || existing.yearly != null);
    if (hasPrice) { enterprise = enterprise || { available: true, price: null, note: "" }; continue; }
    // Already read as contact-sales (a "Custom pricing" grid cell): that is the enterprise plan, so
    // a later feature line that merely names another enterprise product ("Enterprise Hub") isn't.
    if (existing && existing.custom) { enterprise = { available: true, price: null, note: "Contact sales for pricing" }; break; }
    if (CONTACT_SALES_RE.test(window) || /^\s*custom\b/i.test(window)) {
      tierFor(name).custom = true;
      enterprise = { available: true, price: null, note: "Contact sales for pricing" };
      break;
    }
  }

  // Desktop-software stores name their volume deal "Multi-User Pricing" / "Site License" rather
  // than Enterprise, with "request quote" beside it (Bare Bones).
  if (!enterprise) {
    const quoted = lines.some((l, at) => /^(?:multi-?user|site|volume)(?: pricing| licen[cs]es?| licensing)?$/i.test(cleanTierName(l).trim())
      && lines.slice(at + 1, at + 4).some(n => /\b(?:request (?:a )?quote|contact (?:sales|us))\b/i.test(n)));
    if (quoted) {
      enterprise = { available: true, price: null, note: "Contact sales for pricing" };
    }
  }

  // Plans whose price cell is a word, not an amount (Rev): "Unlimited" over "Custom" and a
  // "Talk To a Specialist" button is a contact-sales plan, whatever it's called; "Free" over a
  // one-line description and "Free" / "Limited Free Access" is the free plan.
  for (let i = 0; i < lines.length; i++) {
    const name = asTierName(lines[i], known);
    if (!name) continue;
    const existing = tiers.get(name.toLowerCase());
    if (existing && (existing.custom || existing.monthly != null || existing.annualMonthly != null || existing.yearly != null)) continue;
    // The price cell sits right under the name, or under a one-sentence description: a short line
    // in between ("Add multiple team members", "Min 3") means a comparison table's cells instead.
    const next = cleanTierName(lines[i + 1] || "").trim();
    const at = next.length >= 30 ? i + 2 : i + 1;
    const cell = cleanTierName(lines[at] || "").trim();
    // A bare "Custom" needs a contact button under it (Gearset's "Custom" cells don't have one).
    const asksUs = ASK_US_RE.test(lines.slice(at + 1, at + 5).join(" "));
    if (/^custom pricing$/i.test(cell) || (/^custom$/i.test(cell) && asksUs)) {
      tierFor(name).custom = true;
      enterprise = enterprise || { available: true, price: null, note: "Contact sales for pricing" };
    } else if (/^free$/i.test(name) && /^free$/i.test(cell)) {
      const t = tierFor(name); t.monthly = 0; t.annualMonthly = 0; t.yearly = 0; t._order = -1;
    }
  }

  // A billing switch's two prices printed one under the other, with the yearly total in the caption
  // (Rev: "$25.49 per seat/month", "$29.99 per seat/month", "$305.90 billed annually"): the one the
  // yearly total is 12 of is billed annually, the higher one is month-to-month.
  for (const t of tiers.values()) {
    if (t.custom || t.monthly == null || t.annualMonthly != null || t.yearly == null || t.yearlyEstimated) continue;
    if (Math.abs(t.yearly - t.monthly * 12) > 0.5) continue;
    const amountOf = l => { const m = [...String(l).matchAll(PRICE_RE)][0]; return m && /\bmo(?:nth)?\b/i.test(l) ? parseAmount(m) : null; };
    const at = lines.findIndex(l => amountOf(l) === t.monthly);
    const next = at >= 0 ? amountOf(lines[at + 1]) : null;
    if (next != null && next > t.monthly && next < t.monthly * 1.6) { t.annualMonthly = t.monthly; t.monthly = next; }
  }

  // Month-to-month prices the billing toggle would show, kept in the page's script data.
  monthlyFromPageData(html, [...tiers.values()], currencyOf(currencies));
  const list = [...tiers.values()]
    .filter(t => t.custom || t.monthly != null || t.annualMonthly != null || t.yearly != null)
    .sort((a, b) => a._order - b._order)
    .map(t => {
      if (t.yearly == null && !t.oneTime) {
        // An annual-billing price × 12 is what the plan really costs per year. A month-to-month price
        // × 12 is only a guess (vendors often discount annual plans), so it is left blank instead.
        if (t.annualMonthly != null) { t.yearly = round2(t.annualMonthly * 12); t.yearlyEstimated = true; }
      }
      // A yearly-only price still gets a per-month equivalent so tiers compare side by side.
      if (t.yearly != null && !t.yearlyEstimated && t.annualMonthly == null && t.monthly == null && !t.oneTime && t.yearly > 0) {
        t.annualMonthly = round2(t.yearly / 12);
      }
      delete t._order;
      return t;
    })
    .slice(0, 12);
  dropSummaryTiers(list);
  dropAddOnsAndTableValues(list, lines, appName);
  noteUnpricedVariants(list, lines);
  groupByNamePrefix(list, known);

  // An enterprise tier that does carry a price ("Starts at $15k/yr") is still the enterprise option.
  const priced = list.find(t => /\benterprise\b/i.test(t.name) && !t.custom);
  if (priced) {
    enterprise = { available: true, price: formatPriceSummary(priced, currencyOf(currencies)), note: priced.startsAt ? "Published starting price" : "" };
  }
  const usage = extractUsage(lines);
  // Claude Enterprise: "Seat price + usage at API rates" — the seat price is only part of the bill.
  if (enterprise && usage && /\busage (?:billed )?at (?:standard )?API rates\b/i.test(text)) {
    enterprise.note = [enterprise.note, "Plus usage at API rates"].filter(Boolean).join(" · ");
  }
  if (!enterprise && CONTACT_SALES_RE.test(text) && /\benterprise\b/i.test(text)) {
    enterprise = { available: true, price: null, note: "Contact sales for pricing" };
  }

  return {
    tiers: list,
    enterprise,
    freePlan: list.some(t => t.monthly === 0 || t.annualMonthly === 0) || /\bfree (?:forever|plan)\b/i.test(text),
    currency: currencyOf(currencies),
    ...(usage ? { usage } : {}),
    salesLanguage: CONTACT_SALES_RE.test(text)
  };
}

/**
 * Pages whose billing toggle swaps prices in with JavaScript often keep the other billing's prices
 * in their script data, one entry per plan and currency. 1Password: {"entryTitle":"PWM Pricing -
 * Business (USD) - Treatment","priceAnnual":"$8.99 / user",…,"priceMonthly":"$10.99 / user"}.
 * Without a browser the toggle can't be flipped (the deployed Update pricing has none), so a plan
 * read with a billed-annually price and no month-to-month one takes it from the entry that names
 * the plan, or whose annual price is the plan's. Entries for other currencies are skipped when the
 * titles name currencies. Fills only a missing monthly price, and only from one unambiguous amount.
 * Mutates `tiers`.
 */
const escapeRe = s => String(s).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
// Built-in key names, plus the ones verified pages have used (knowledge.priceKeys).
const dataKeyRe = (builtIn, learned) => new RegExp(`"(?:${[builtIn, ...learned.map(escapeRe)].join("|")})"\\s*:\\s*"([^"]{1,60})"`, "gi");
const DATA_TITLE_RE = /"(?:entryTitle|title|planName|name)"\s*:\s*"([^"]{1,120})"/gi;
const CURRENCY_CODE_RE = /\b(?:USD|CAD|EUR|GBP|AUD)\b/;
function monthlyFromPageData(html, tiers, currency) {
  const missing = tiers.filter(t => !t.custom && t.monthly == null && t.annualMonthly != null);
  if (!missing.length) return;
  const DATA_MONTHLY_RE = dataKeyRe("price_?monthly|monthly_?price", knowledge.priceKeys.monthly);
  const DATA_ANNUAL_RE = dataKeyRe("price_?(?:annual|yearly)|(?:annual|yearly)_?price", knowledge.priceKeys.annual);
  if (!DATA_MONTHLY_RE.test(html)) return;
  DATA_MONTHLY_RE.lastIndex = 0;
  const entries = [];
  for (const m of String(html).matchAll(DATA_MONTHLY_RE)) {
    const before = html.slice(Math.max(0, m.index - 2500), m.index);
    const title = ([...before.matchAll(DATA_TITLE_RE)].pop() || [])[1] || "";
    const annual = ([...before.matchAll(DATA_ANNUAL_RE)].pop() || [])[1] || "";
    const monthly = [...m[1].matchAll(PRICE_RE)][0], yearly = [...annual.matchAll(PRICE_RE)][0];
    if (!title || !monthly) continue;
    const code = (title.match(CURRENCY_CODE_RE) || [])[0] || currencyCodeOf(monthly);
    if (code !== currency) continue;
    entries.push({ title, monthly: parseAmount(monthly), annual: yearly ? parseAmount(yearly) : null });
  }
  for (const t of missing) {
    const named = new RegExp(`\\b${escapeRe(t.name)}\\b`, "i");
    const amounts = new Set(entries.filter(e => named.test(e.title) || e.annual === t.annualMonthly).map(e => e.monthly));
    if (amounts.size === 1) t.monthly = [...amounts][0];
  }
}

/**
 * "Max" from $100 above "Max 5x" $100 and "Max 20x" $200 is a summary of those plans, not a plan
 * of its own. Drops a "starts at" tier whose price is the cheapest of its named variants. Mutates.
 */
function dropSummaryTiers(tiers) {
  const price = t => t.monthly ?? t.annualMonthly ?? t.yearly;
  for (let i = tiers.length - 1; i >= 0; i--) {
    const t = tiers[i];
    if (!t.startsAt || t.custom) continue;
    const variants = tiers.filter(v => v !== t && (v.group || "") === (t.group || "") && v.name.toLowerCase().startsWith(t.name.toLowerCase() + " ") && price(v) != null);
    if (variants.length && Math.min(...variants.map(price)) === price(t)) tiers.splice(i, 1);
  }
  return tiers;
}

/**
 * Two things a plan grid's neighbours pass off as plans, GitHub's page has both:
 *  - another of the vendor's products, named right under an "add-ons" heading ("Featured add-ons" /
 *    "GitHub Codespaces Access"), which picked up Git LFS's "$5 per month for 50 GB" further down.
 *    Only one carrying the vendor's name: Lattice lists its Compensation plan under "Add-ons" too;
 *  - a comparison-table cell repeated across a row ("Unlimited", "Unlimited", "Unlimited"), read as
 *    a plan at the price of the real plan next to it ($4, Team's). ClickUp's Unlimited plan has a
 *    price of its own, so only a name that copies another plan's price is dropped.
 * Only when other priced plans are left. Mutates.
 */
function dropAddOnsAndTableValues(tiers, lines, appName) {
  const lower = lines.map(l => l.replace(HEADING_MARK, "").trim().toLowerCase());
  const vendorWord = String(appName || "").toLowerCase().split(/[^a-z0-9]+/).find(w => w.length >= 3) || "";
  const addOns = new Set();
  lower.forEach((l, i) => {
    const next = (lower[i + 1] || "").replace(/\s+access$/, "");
    if (/^(?:featured |available |additional )?add-?ons$/.test(l) && vendorWord && next.split(/\s+/).includes(vendorWord)) addOns.add(next);
  });
  const repeatedCell = n => lower.some((l, i) => l === n && lower[i + 1] === n && lower[i + 2] === n);
  const price = t => t.monthly ?? t.annualMonthly ?? t.yearly;
  const priced = () => tiers.filter(t => !t.custom && price(t) != null);
  for (let i = tiers.length - 1; i >= 0; i--) {
    const t = tiers[i], n = t.name.toLowerCase();
    if (t.custom || price(t) == null || priced().length < 3) continue;
    const copiesAnother = tiers.some(o => o !== t && !o.custom && price(o) === price(t) && (o.unit || "") === (t.unit || ""));
    if (addOns.has(n) || (copiesAnother && repeatedCell(n))) tiers.splice(i, 1);
  }
}

/**
 * A "From $X" plan whose versions the page names but doesn't price: Claude's Max card says "From
 * $100" and "Choose 5x or 20x", and only the comparison table's headers name "Max 5x" and "Max 20x"
 * (its only $200 is the API credits row, not a price). Records those names on the plan as
 * `variants`, so the prices an admin entered for them are kept (keepSavedVariants). Mutates.
 */
function noteUnpricedVariants(tiers, lines) {
  const texts = new Set(lines.map(l => l.replace(HEADING_MARK, "").trim()));
  for (const t of tiers) {
    if (!t.startsAt || t.custom) continue;
    const prefix = t.name.toLowerCase() + " ";
    const names = [...texts].filter(x => x.toLowerCase().startsWith(prefix) && x.length <= t.name.length + 12 && !/[$€£]|[.:!?]$/.test(x.slice(t.name.length)) && /\d/.test(x.slice(t.name.length)));
    const fresh = names.filter(n => !tiers.some(o => o.name.toLowerCase() === n.toLowerCase()));
    if (fresh.length >= 2) t.variants = fresh;
  }
}

/**
 * Keep the prices saved for the versions of a "From $X" plan (noteUnpricedVariants) when a new
 * reading only shows the plan's starting price: saved "Max 5x" $100 and "Max 20x" $200 stay in place
 * of "Max from $100", as long as each is named on the page and the cheapest still costs $X. Anything
 * else is left to the admin's review. Returns the reading with `variants` removed. Mutates `next`.
 */
function keepSavedVariants(next, saved) {
  if (!next || !Array.isArray(next.tiers)) return next;
  const price = t => t.monthly ?? t.annualMonthly ?? t.yearly;
  const savedTiers = saved && Array.isArray(saved.tiers) ? saved.tiers : [];
  next.tiers = next.tiers.flatMap(t => {
    const names = (t.variants || []).map(n => n.toLowerCase());
    delete t.variants;
    if (!names.length || price(t) == null) return [t];
    const kept = savedTiers.filter(s => names.includes(String(s.name).toLowerCase()) && !s.custom && price(s) != null);
    if (kept.length < 2 || Math.min(...kept.map(price)) !== price(t)) return [t];
    return kept.map(s => ({ ...s, group: t.group || s.group || undefined }));
  });
  for (const t of next.tiers) if (t.group === undefined) delete t.group;
  return next;
}

// ---- Usage-based (API) rates --------------------------------------------------------------
// AI vendors sell API access by the token, beside their seat plans. A model card reads, line by
// line: the model's name (a heading), then labelled prices — "Input" / "$4 / MTok", "Output" /
// "$20 / MTok", and under "Prompt caching" a "Read" and a "Write" price. OpenAI-style pages put
// the label on the price line instead ("Input: $2.00 / 1M tokens", "$8 / 1M tokens for inputs").
// Every token price is normalised to per 1M tokens.
const TOKEN_PRICE_RE = /^\s*(?:\/|per)\s*(?:1\s?M\b|MTok\b|1\s?million\b|million\b)\s*(?:tokens?)?(?:\s*for\s+(cached inputs?|inputs?|outputs?))?/i;
const RATE_LABELS = [
  [/^cached input|^cache(?:d)? read|^cache hits?/i, "cacheRead"],
  [/^cache(?:d)? writes?/i, "cacheWrite"],
  [/^input/i, "input"], [/^output/i, "output"]
];
const rateLabel = s => (RATE_LABELS.find(([re]) => re.test(s)) || [])[1] || "";
// Heading text that names a section of the page rather than a model.
const NOT_A_MODEL_RE = /\b(?:models?|pricing|tiers?|features?|faq|tools|plans?|processing|offerings|batch|search|execution|agents?|containers?|enterprise|price|questions?)\b/i;

function extractUsage(lines) {
  const rows = new Map(), other = [], notes = [];
  let model = "", section = "", legacy = false, label = "", caching = false, condition = "", kind = "", seen = false;
  const rowFor = () => {
    const key = [model, kind, condition].join("|");
    if (!rows.has(key)) rows.set(key, { name: model, ...(kind ? { kind } : {}), ...(condition ? { condition } : {}), legacy, input: null, output: null, cacheRead: null, cacheWrite: null });
    return rows.get(key);
  };
  for (let i = 0; i < lines.length; i++) {
    const heading = lines[i].startsWith(HEADING_MARK);
    const line = lines[i].replace(HEADING_MARK, "").trim();
    if (seen && heading && /^(?:faq|frequently asked)/i.test(line)) break;
    if (heading) {
      if (/\blegacy|older|previous|deprecated\b/i.test(line)) legacy = true;
      else if (/\blatest|current\b/i.test(line)) legacy = false;
      // Model names carry a version number ("Opus 5.5", "GPT-6 Astra"); any other heading starts a
      // section ("Web search", "Legacy models") and ends the model above it.
      if (line.length <= 40 && /\d/.test(line) && !NOT_A_MODEL_RE.test(line)) { model = line; section = ""; condition = ""; kind = ""; }
      else { model = ""; section = line; }
      label = ""; caching = false;
      continue;
    }
    if (/^prompt caching$/i.test(line)) { caching = true; label = ""; continue; }
    if (/^(?:text|image|audio|video):?$/i.test(line)) { kind = line.replace(/:$/, ""); label = ""; continue; }
    if (/^(?:prompts?|context)\b.*\btokens?$/i.test(line) && line.length < 60) { condition = line; continue; }
    if (caching && /^read$/i.test(line)) { label = "cacheRead"; continue; }
    if (caching && /^write$/i.test(line)) { label = "cacheWrite"; continue; }
    const bare = line.replace(/:$/, "");
    if (rateLabel(bare) && bare.length < 20 && !/[$€£]/.test(bare)) {
      label = rateLabel(bare); if (label === "input" || label === "output") caching = false;
      continue;
    }
    for (const m of line.matchAll(PRICE_RE)) {
      const after = line.slice(m.index + m[0].length);
      const tok = after.match(TOKEN_PRICE_RE);
      if (tok && model) {
        const slot = tok[1] ? rateLabel(tok[1]) : rateLabel(line.slice(0, m.index)) || label;
        const row = rowFor();
        if (slot && row[slot] == null) { row[slot] = parseAmount(m); seen = true; }
        continue;
      }
      // Other metered charges near the model rates: "$10 / 1K searches", "$0.08 per session-hour".
      const per = after.match(/^\s*(?:\/|per)\s*([^.\n]{1,40}?)(?:\s+for\b[^.\n]*)?(?:[.\n]|$)/i);
      if (seen && per && section && !TOKEN_PRICE_RE.test(after) && !other.some(o => o.name === section)) {
        other.push({ name: section, price: parseAmount(m), per: per[1].trim() });
      }
    }
    // Pricing modifiers for the rates: batch discounts, regional or fast-mode multipliers.
    if (line.length <= 200 && /\bsave \d+%|\d+(?:\.\d+)?x (?:standard )?pricing\b|-\d+%|\+\d+%/i.test(line)
      && /\b(?:batch|tokens?|inference|API|mode|processing)\b/i.test(line) && !notes.includes(line)) notes.push(line);
  }
  const models = [...rows.values()].filter(r => r.input != null || r.output != null);
  if (!models.length) return null;
  return { per: "1M tokens", models, other, notes: notes.slice(0, 5) };
}

const round2 = n => Math.round(n * 100) / 100;
function currencyOf(counts) {
  const best = Object.entries(counts).sort((a, b) => b[1] - a[1])[0];
  return best ? best[0] : "USD";
}
function formatPriceSummary(t, currency) {
  const sym = { USD: "$", EUR: "€", GBP: "£", CAD: "CA$", AUD: "A$" }[currency] || "$";
  const fmt = n => sym + (n >= 1000 ? n.toLocaleString("en-US", { maximumFractionDigits: 0 }) : String(n));
  const unit = t.unit ? `/${t.unit.toLowerCase()}` : "";
  const lead = t.startsAt ? "From " : "";
  if (t.annualMonthly != null && t.annualMonthly > 0 && !t.yearlyEstimated) return `${lead}${fmt(t.yearly)}${unit}/yr`;
  if (t.annualMonthly != null) return `${lead}${fmt(t.annualMonthly)}${unit}/mo billed annually`;
  if (t.monthly != null) return `${lead}${fmt(t.monthly)}${unit}/mo`;
  if (t.yearly != null) return `${lead}${fmt(t.yearly)}${unit}/yr`;
  return "";
}

// ---- Finding the pricing page -------------------------------------------------

const PRICING_PATH_RE = /\/(?:pricing|plans|prices?|plans-and-pricing|plans-pricing|compare-plans|buy|subscribe|subscriptions?)(?:[/._-]|$)/i;
const PRICING_TEXT_RE = /^(?:pricing|plans|prices|plans (?:&|and) pricing|pricing (?:&|and) plans|see (?:pricing|plans)|view (?:pricing|plans)|compare plans|buy now|see plans and pricing)$/i;

function rootDomainOf(hostname) {
  return String(hostname || "").toLowerCase().replace(/^www\./, "");
}

// Path segments that may sit in front of "pricing" without naming some other product.
const NEUTRAL_SEGMENTS = new Set(["products", "product", "platform", "plans", "buy", "pricing", "solutions", "software",
  "business", "enterprise", "teams", "store", "shop", "pages", "p", "compare", "overview", "us", "uk", "global"]);
const isLocale = seg => /^[a-z]{2}(?:[-_][a-z]{2})?$/i.test(seg);

/**
 * Score one candidate pricing URL. A path that names a different product in front of the pricing
 * segment ("/slack/pricing" on salesforce.com) is pushed below the site's own /pricing — it is
 * real pricing, just for something else the vendor sells.
 */
function scorePricingPath(url, tokens) {
  const segs = url.pathname.toLowerCase().split("/").filter(Boolean);
  const at = segs.findIndex(seg => PRICING_PATH_RE.test("/" + seg));
  let score = 0;
  if (segs.some(seg => /^pricing(?:[._-]|$)/.test(seg))) score += 6;
  else if (at >= 0) score += 4;
  else return 0;
  const lead = segs.slice(0, at).filter(seg => !isLocale(seg) && !NEUTRAL_SEGMENTS.has(seg));
  const mentionsApp = segs.some(seg => [...tokens].some(t => seg.includes(t)));
  if (mentionsApp) score += 2;
  else if (lead.length) score -= 6;
  if (!lead.length && segs.length - at <= 2) score += 2; // the site's own /pricing (or /en-us/pricing)
  if (/\/(?:blog|news|docs?|help|support|legal|terms|privacy|careers|jobs|partners?|customers?|press|events?|community|learn|resources?|webinars?)(?:\/|$)/.test(url.pathname.toLowerCase())) score -= 6;
  return score - Math.min(segs.length, 6) * 0.1;
}

/** Rank links on a vendor page that look like the pricing page. Same-vendor domains only. */
function selectPricingUrl(html, pageUrl, name) {
  let base;
  try { base = new URL(pageUrl); } catch (e) { return []; }
  const root = rootDomainOf(base.hostname);
  const sameVendor = host => { const h = rootDomainOf(host); return h === root || h.endsWith("." + root) || root.endsWith("." + h); };
  const tokens = nameTokens(name);
  const found = new Map();
  for (const tag of (String(html || "").match(/<a\b[^>]*>[\s\S]*?<\/a>/gi) || [])) {
    const href = tagAttribute(tag, "href").trim();
    if (!href || /^(?:mailto|tel|javascript):/i.test(href)) continue;
    let url;
    try { url = new URL(href, base); } catch (e) { continue; }
    if (!/^https?:$/.test(url.protocol) || !sameVendor(url.hostname)) continue;
    const label = decodeEntities(tag.replace(/<[^>]+>/g, " ")).replace(/\s+/g, " ").trim();
    let score = scorePricingPath(url, tokens);
    if (PRICING_TEXT_RE.test(label)) score += score > 0 ? 2 : 4;
    if (score <= 0) continue;
    if (/\b(?:contact|demo|quote)\b/i.test(label)) score -= 3;
    url.hash = "";
    found.set(url.href, Math.max(found.get(url.href) ?? -Infinity, score));
  }
  return [...found.entries()].filter(([, s]) => s >= 4).map(([url, score]) => ({ url, score }));
}

// Many directory URLs carry a "www." the vendor doesn't actually serve (otter.ai, fireflies.ai
// reset the connection on www). On a network-level failure — not an HTTP status — retry the
// other spelling of the host before giving up.
async function fetchHtml(url) {
  try { return await fetchHtmlOnce(url); }
  catch (e) {
    if (e.status) throw e;
    const u = new URL(url);
    u.hostname = u.hostname.startsWith("www.") ? u.hostname.slice(4) : "www." + u.hostname;
    return fetchHtmlOnce(u.href);
  }
}

async function fetchHtmlOnce(url) {
  const r = await fetchWithTimeout(url, { redirect: "follow", headers: { "User-Agent": UA, "Accept": "text/html,*/*" } });
  if (!r.ok) { const e = new Error("site returned " + r.status); e.status = r.status; throw e; }
  const type = (r.headers && r.headers.get && r.headers.get("content-type")) || "text/html";
  if (!/html|text/i.test(type)) throw new Error("not an HTML page");
  return { html: await r.text(), url: r.url || url };
}

/**
 * Is this page plausibly about this app? Acquired products redirect to the parent's pricing
 * (Trelica → 1Password, Census → Fivetran) and soft-404 pages answer 200, so the page's title,
 * site name or host must mention the app — otherwise its prices belong to something else.
 */
function pageIsAboutApp(page, name) {
  const html = page.html;
  const title = ((html.match(/<title[^>]*>([\s\S]*?)<\/title>/i) || [])[1] || "").replace(/\s+/g, " ");
  const site = (html.match(/<meta[^>]+property=["']og:site_name["'][^>]*content=["']([^"']*)["']/i) || [])[1] || "";
  let url;
  try { url = new URL(page.url); } catch (e) { return false; }
  if (/\b(?:404|not found|page not found|error)\b/i.test(title) || /\/404(?:[/.]|$)/.test(url.pathname)) return false;
  const tokens = nameTokens(name);
  if (!tokens.size) return true;
  const hay = decodeEntities(`${title} ${site} ${url.hostname}`).toLowerCase();
  return [...tokens].some(t => hay.includes(t));
}

const normalizeUrl = raw => {
  raw = String(raw || "").trim();
  if (!raw) return "";
  if (!/^https?:\/\//i.test(raw)) raw = "https://" + raw;
  try { return new URL(raw).href; } catch (e) { return ""; }
};

const nowIso = () => new Date().toISOString();

/**
 * Find and read an app's pricing. Candidates come from the product page's own pricing links (so a
 * Microsoft product doesn't inherit microsoft.com's generic pricing), the vendor homepage's, and
 * the conventional /pricing and /plans paths, tried best-scored first.
 */
// The directory lists what a company would buy, so plans for students, schools, nonprofits,
// government and households are left out (individual and business plans stay). Product lines that
// are a messaging add-on rather than the product itself are dropped too: ActiveCampaign's
// WhatsApp and "Email + WhatsApp" lines go, its Email plans stay. Admin rule from 2026-10-06.
const NON_BUSINESS_RE = /\b(?:students?|education(?:al)?|edu|academic|schools?|teachers?|universit(?:y|ies)|college|campus|k-?12|non-?profits?|charit(?:y|ies)|government|gov|public sector|military|famil(?:y|ies)|home|household)\b/i;
const ADD_ON_LINE_RE = /\b(?:whatsapp|sms|text messaging)\b/i;
function businessPlansOnly(result) {
  result = withoutFreeTrials(result);
  if (!result || !Array.isArray(result.tiers) || !result.tiers.length) return result;
  const lineKept = t => !t.group || !ADD_ON_LINE_RE.test(t.group);
  const keepsSomeLine = result.tiers.some(t => t.group && lineKept(t));
  const tiers = result.tiers.filter(t => !NON_BUSINESS_RE.test(`${t.group || ""} ${t.name || ""}`) && (!keepsSomeLine || lineKept(t)));
  // A page whose only plans were non-business has nothing left to show; say so rather than "found".
  if (!tiers.length) return { ...result, tiers, freePlan: false, status: result.usage ? result.status : result.enterprise ? "quote" : "none" };
  return { ...result, tiers, freePlan: tiers.some(t => t.monthly === 0 || t.annualMonthly === 0) };
}

// No free trials in the directory, admin rule from 2026-10-13: a trial is a way to try a plan, not a
// plan or a price, so neither a "14-day free trial" note nor a plan named as a trial ("Boomi Free
// Trial") is kept. Applied to every scrape (businessPlansOnly) and to every save of an app's Pricing
// (fieldsToRow in apps-core.js), hand-entered pricing included.
const TRIAL_RE = /\btrials?\b/i;
function withoutFreeTrials(pricing) {
  if (!pricing || typeof pricing !== "object") return pricing;
  const { freeTrial, ...rest } = pricing;
  if (!Array.isArray(rest.tiers)) return rest;
  const tiers = rest.tiers.filter(t => !TRIAL_RE.test(`${t.group || ""} ${t.name || ""}`));
  if (tiers.length === rest.tiers.length) return rest;
  const out = { ...rest, tiers, freePlan: tiers.some(t => t.monthly === 0 || t.annualMonthly === 0) };
  // A trial was the only priced row: what's left is a contact-sales vendor, or nothing.
  if (out.status === "found" && !tiers.some(t => !t.custom) && !out.usage) out.status = tiers.length || out.enterprise ? "quote" : "none";
  return out;
}

// Statuses a bot wall answers with. Cloudflare and friends send these to anything that isn't a
// real browser session, so they mean "not allowed to look", not "no such page".
const BLOCKED_STATUSES = new Set([401, 403, 429]);
const BLOCKED_REASON = "The vendor’s website blocks automated price checks, so this app’s pricing has to be entered by hand.";

/**
 * Pricing pages the link-following can't find on its own. ChatGPT's plans open in an in-page
 * dialog at chatgpt.com/#pricing — the fragment never reaches the server and the path is "/", so
 * no path rule would accept it — and both chatgpt.com and openai.com refuse the scraper (403).
 * Matched by the app's host, or by the vendor's host plus the app name, so other OpenAI products
 * listed under openai.com don't inherit ChatGPT's page.
 */
const KNOWN_PRICING_PAGES = [
  { hosts: ["chatgpt.com"], vendorHosts: ["openai.com"], name: /\bchatgpt\b/i, url: "https://chatgpt.com/#pricing" },
  // Bare Bones sells from "/store" (no pricing / plans path) and doesn't link it from the product page.
  { hosts: [], vendorHosts: ["barebones.com"], name: /\bbbedit\b/i, url: "https://www.barebones.com/store/" }
];
function knownPricingPage({ appUrl, vendorUrl, name } = {}) {
  const hostOf = raw => { try { return rootDomainOf(new URL(normalizeUrl(raw)).hostname); } catch (e) { return ""; } };
  const app = hostOf(appUrl), vendor = hostOf(vendorUrl);
  const hit = KNOWN_PRICING_PAGES.find(k =>
    (app && k.hosts.includes(app)) || (k.name.test(String(name || "")) && [app, vendor].some(h => h && k.vendorHosts.includes(h))));
  return hit ? hit.url : "";
}

async function scrapePricing(options = {}) {
  if (options.knowledge !== undefined) useKnowledge(options.knowledge);
  else if (knowledgeLoader) useKnowledge(await Promise.resolve().then(knowledgeLoader).catch(() => null));
  return businessPlansOnly(await scrapePricingFromSite(options));
}

/**
 * What a reading was read from, for the training data (api/scrape/training-core.js): the page's text
 * lines exactly as extractPricing saw them, the same page with its billing switched to monthly, and
 * each product-line option. Filled into the caller's `capture` object; scrapePricing's result is
 * unchanged, so nothing here can reach a saved Pricing value.
 */
function capturePage(capture, url, html, { variants, monthlyHtml, rendered } = {}) {
  if (!capture) return;
  const linesOf = h => h ? htmlToLines(h) : null;
  Object.assign(capture, {
    url, rendered: !!rendered, annualToggle: annualToggleOn(html), lines: htmlToLines(html), monthlyLines: linesOf(monthlyHtml),
    variants: (variants || []).map(v => ({ label: v.label, ...(v.url ? { url: v.url } : {}), annualToggle: annualToggleOn(v.html), lines: htmlToLines(v.html), monthlyLines: linesOf(v.monthlyHtml) }))
  });
}

async function scrapePricingFromSite({ appUrl, vendorUrl, name, render, capture } = {}) {
  const result = { v: PRICING_VERSION, status: "none", sourceUrl: "", checkedAt: nowIso(), currency: "USD", freePlan: false, tiers: [], enterprise: null };
  const starts = [...new Set([normalizeUrl(appUrl), normalizeUrl(vendorUrl)].filter(Boolean))];
  if (!starts.length) return { ...result, status: "error", error: "no URL on record" };
  const known = knownPricingPage({ appUrl, vendorUrl, name });
  // Pages that answered with a bot wall. A pricing link actually found on the site (or a known
  // page) counts on its own; a guessed /pricing that 403s may simply not exist (S3-hosted sites do
  // that). A blocked start page counts only when no page was reachable at all — an app URL behind
  // a login (app.vendor.com → 401) says nothing when the vendor's own site answered.
  const blocked = [], startBlocked = [];
  const discovered = new Set();
  const noteBlock = (e, url, list = blocked) => { if (BLOCKED_STATUSES.has(e.status)) list.push({ url, status: e.status }); };

  const tokens = nameTokens(name);
  const candidates = new Map(); // url -> score
  const add = (url, score) => { const key = url.replace(/\/$/, ""); candidates.set(key, Math.max(candidates.get(key) ?? -Infinity, score)); };
  const pages = []; // start pages, kept for the "sells by quote" fallback
  let reachedAny = false, lastError = "";
  for (const start of starts) {
    try {
      const page = await fetchHtml(start);
      reachedAny = true;
      pages.push(page);
      // A pasted deep link may already BE the pricing page.
      const self = scorePricingPath(new URL(page.url), tokens);
      if (self > 0) add(page.url, self + 2);
      for (const c of selectPricingUrl(page.html, page.url, name)) { add(c.url, c.score); discovered.add(c.url.replace(/\/$/, "")); }
    } catch (e) { lastError = e.message || String(e); noteBlock(e, start, startBlocked); }
  }
  if (known) { add(known, 20); discovered.add(known); }
  // A product of a multi-product vendor (adobe.com/products/aftereffects.html) has its own plans page
  // beside its product page (/products/aftereffects/plans.html), which beats the vendor's general
  // /plans page. Product pages often build their links in the browser, so it's tried by name, and a
  // refusal there is the answer (blocked, see below) rather than a reading of the general page.
  const productPages = new Set();
  for (const start of starts) {
    try {
      const u = new URL(start);
      const m = u.pathname.match(/^((?:\/[a-z]{2}(?:[-_][a-z]{2})?)?\/products\/[a-z0-9-]+)(?:\.html?|\/)?$/i);
      if (!m) continue;
      for (const [suffix, score] of [["/plans.html", 9], ["/pricing", 8.9]]) {
        const c = u.origin + m[1] + suffix;
        add(c, score); discovered.add(c); productPages.add(c);
      }
    } catch (e) { /* ignore */ }
  }
  for (const start of starts) {
    try {
      const origin = new URL(start).origin;
      add(origin + "/pricing", 5);
      add(origin + "/plans", 4.5);
      // Where other vendors' verified pricing pages live ("/pricing-plans", "/en-us/pricing").
      knowledge.paths.slice(0, 3).forEach((p, i) => add(origin + p, 4 - i * 0.1));
    } catch (e) { /* ignore */ }
  }

  let fallback = null;
  // Candidates are keyed without a trailing slash; a known page may be listed with one.
  const isKnown = url => !!known && url === known.replace(/\/$/, "");
  const ranked = [...candidates.entries()].sort((a, b) => b[1] - a[1]).map(([url]) => url).slice(0, 5);
  for (const candidate of ranked) {
    let page;
    try { page = await fetchHtml(candidate); reachedAny = true; }
    catch (e) { if (discovered.has(candidate)) noteBlock(e, candidate); continue; }
    // A guessed /pricing that redirected to the homepage or a login wall is not a pricing page.
    // A known page is exempt: ChatGPT's lives at "/#pricing".
    if (!isKnown(candidate)) {
      if (!PRICING_PATH_RE.test(new URL(page.url).pathname) && !PRICING_PATH_RE.test(new URL(candidate).pathname)) continue;
      if (new URL(page.url).pathname.replace(/\/$/, "") === "") continue;
    }
    // A known page was picked by hand for this app; a vendor store titled "Online Store" is still it.
    if (!isKnown(candidate) && !pageIsAboutApp(page, name)) continue;
    let extracted = extractPricing(page.html, { name });
    const staticFound = hasPrices(extracted);
    let renderedHtml = null;   // what the page looked like after its JavaScript ran, when rendered
    let renderedPage = null;
    let renderRefused = null;  // the browser was turned away (401 / 403 / 429) where plain HTML wasn't
    // With a browser available (see render-core.js), load the page for real: it may fill its
    // prices in with JavaScript, or show one product line at a time behind a switcher
    // (Email / WhatsApp / Email + WhatsApp) whose every option needs reading.
    if (render) {
      try {
        const rendered = await render(page.url);
        renderedHtml = rendered.html;
        if (pageIsAboutApp(rendered, name)) {
          renderedPage = rendered;
          const grouped = combinePlanLines(rendered.variants, name);
          if (grouped) {
            capturePage(capture, rendered.url, rendered.html, { variants: rendered.variants, rendered: true });
            return { ...result, ...stripInternal(grouped), status: "found", sourceUrl: candidateUrl(rendered, known), rendered: true };
          }
          if (!staticFound) {
            const again = addMonthlyReading(extractPricing(rendered.html, { name }), rendered.monthlyHtml, name);
            if (hasPrices(again)) {
              capturePage(capture, rendered.url, rendered.html, { monthlyHtml: rendered.monthlyHtml, rendered: true });
              return { ...result, ...stripInternal(again), status: "found", sourceUrl: candidateUrl(rendered, known), rendered: true };
            }
            if (again.enterprise && !extracted.enterprise) extracted = again;
          } else addMonthlyReading(extracted, rendered.monthlyHtml, name);
        }
      } catch (e) {
        // Keep the static reading, but remember a refusal: the prices are behind the browser it turned away.
        const code = Number((String(e.message || "").match(/site returned (\d{3})/) || [])[1]);
        if (BLOCKED_STATUSES.has(code)) renderRefused = code;
      }
    }
    if (staticFound) {
      capturePage(capture, page.url, page.html, { monthlyHtml: renderedPage && renderedPage.monthlyHtml });
      return { ...result, ...stripInternal(extracted), status: "found", sourceUrl: candidateUrl(page, known) };
    }
    if (!fallback) fallback = { page, extracted, renderedHtml, renderedPage, renderRefused };
  }

  // The product's own plans page refused the scraper (Adobe's do): that is the answer, not whatever
  // the vendor's general pricing page shows.
  const productBlocked = blocked.find(b => productPages.has(b.url));
  if (productBlocked) {
    return { ...result, status: "blocked", sourceUrl: productBlocked.url, error: `site returned ${productBlocked.status}`, needsManual: true, manualReason: BLOCKED_REASON };
  }

  if (fallback) {
    // A pricing page exists but no price on it could be read — usually because the numbers are
    // filled in by JavaScript. Keep what was learned (an Enterprise / contact-sales option, a
    // trial) and link the page so staff can read it themselves.
    // Unless the page says outright that there is no price list: "Pricing varies / Request a
    // quote" with no amount on it, before or after its JavaScript ran. That is a quote vendor,
    // not a page we failed to read. The rendered reading is required, not optional: Salesforce
    // sends no prices in its HTML, says "custom pricing", and refuses the browser (403), so
    // without a page that actually rendered there is no telling whether prices were withheld.
    const { page, extracted, renderedHtml, renderedPage: shown, renderRefused: refused } = fallback;
    // Product lines kept on pages of their own under this one (1Password: /pricing/business,
    // /pricing/personal), which a browser reaches through a dropdown and plain HTML never shows.
    const lines = await readChildPricingPages(page, name);
    if (lines) {
      capturePage(capture, page.url, page.html, { variants: lines.variants });
      return { ...result, ...stripInternal(lines.grouped), status: "found", sourceUrl: candidateUrl(page, known) };
    }
    let pricingPath = true;
    try { pricingPath = PRICING_PATH_RE.test(new URL(page.url).pathname.replace(/\/$/, "") + "/"); } catch (e) { /* keep */ }
    const quote = renderedHtml != null && ((quoteOnlyPage(page.html) && quoteOnlyPage(renderedHtml)) ||
      (!pricingPath && askUsPage(page.html) && askUsPage(renderedHtml)));
    // No price in the plain HTML, and the browser that would show them was refused (Adobe's product
    // plans pages): the site blocks automated checks; it isn't a page we failed to read.
    if (refused && !quote) {
      capturePage(capture, page.url, page.html);
      return { ...result, status: "blocked", sourceUrl: candidateUrl(page, known), error: `site returned ${refused}`, needsManual: true, manualReason: BLOCKED_REASON,
        enterprise: extracted.enterprise || null };
    }
    if (shown) capturePage(capture, shown.url, shown.html, { variants: shown.variants, monthlyHtml: shown.monthlyHtml, rendered: true });
    else capturePage(capture, page.url, page.html);
    // The rules found the pricing page but no price they could read: the trained reader gets a turn
    // before the page is called unreadable (see pricing-model.js).
    const learned = quote ? null : readWithModel(shown || page, name);
    if (learned) {
      return { ...result, ...learned, enterprise: learned.enterprise || extracted.enterprise || null,
        status: "found", sourceUrl: candidateUrl(shown || page, known), reader: "model", ...(shown ? { rendered: true } : {}) };
    }
    return {
      ...result, ...stripInternal(extracted),
      tiers: [],
      status: quote ? "quote" : "unreadable",
      sourceUrl: candidateUrl(page, known),
      enterprise: extracted.enterprise || (extracted.salesLanguage ? { available: true, price: null, note: "Contact sales for pricing" } : null)
    };
  }
  // Nothing readable, and the site turned the scraper away: that is the answer, and it needs a
  // person. The card links the pricing page (a known one, else the first blocked pricing link).
  if (blocked.length || (!reachedAny && startBlocked.length)) {
    const first = blocked[0] || startBlocked[0];
    return {
      ...result, status: "blocked", sourceUrl: known || (blocked[0] ? blocked[0].url : ""),
      error: `site returned ${first.status}`, needsManual: true, manualReason: BLOCKED_REASON
    };
  }
  if (!reachedAny) return { ...result, status: "error", sourceUrl: known, error: lastError || "site unreachable" };

  // No pricing page at all. Plenty of enterprise vendors only sell through sales; if the site
  // says so, that is itself the answer.
  const sells = pages.some(p => CONTACT_SALES_RE.test(htmlToLines(p.html).join(" ")));
  if (sells) return { ...result, status: "quote", sourceUrl: known, enterprise: { available: true, price: null, note: "Pricing by quote — contact the vendor" } };
  return { ...result, sourceUrl: known };
}

/**
 * A pricing page whose own HTML has no price may split its plans into product lines that each live
 * at a page one level down: 1Password's /pricing opens on Enterprise, and Business and Personal are
 * /pricing/business and /pricing/personal, chosen from a dropdown that works only in a browser.
 * The child pages are named in the HTML anyway, in links or in the page data the script builds the
 * dropdown from ("label":"Business","href":"/pricing/business"). Read each one as a product-line
 * option; returns { grouped, variants } when at least two of them show different priced plans
 * (see combinePlanLines), else null.
 */
// Sub-pages of a pricing page that are not a product line of their own.
const NOT_A_LINE_PAGE_RE = /^(?:faqs?|compare|comparison|calculator|contact(?:-sales|-us)?|demo|quote|terms|legal|checkout|cart|sign-?up|log-?in|trial|partners?|resellers?|reviews?|features?|enterprise-contact)$/i;
async function readChildPricingPages(page, name) {
  let base;
  try { base = new URL(page.url); } catch (e) { return null; }
  const root = base.pathname.replace(/\/$/, "");
  if (!PRICING_PATH_RE.test(root + "/")) return null;
  const children = new Map();
  for (const [, href] of String(page.html).matchAll(/(?:\bhref=|"href"\s*:\s*)["']((?:https?:\/\/[^"'\s]+)?\/[^"'\s?#]*)/gi)) {
    let url;
    try { url = new URL(href, base); } catch (e) { continue; }
    if (rootDomainOf(url.hostname) !== rootDomainOf(base.hostname)) continue;
    const path = url.pathname.replace(/\/$/, "");
    const seg = path.startsWith(root + "/") ? path.slice(root.length + 1) : "";
    if (!seg || seg.includes("/") || NOT_A_LINE_PAGE_RE.test(seg) || NON_BUSINESS_RE.test(seg.replace(/[-_]/g, " "))) continue;
    children.set(path, url.origin + path);
  }
  // Product-line pages other vendors keep under their pricing page (/pricing/business,
  // /pricing/personal), tried when this page names fewer than two of its own.
  if (children.size < 2) for (const seg of knowledge.linePages.slice(0, 4)) children.set(`${root}/${seg}`, `${base.origin}${root}/${seg}`);
  if (children.size < 2 || children.size > 6) return null;
  const seen = new Set();
  const variants = [];
  for (const [path, url] of children) {
    let child;
    try { child = await fetchHtml(url); } catch (e) { continue; }
    // Two links can land on one page (/pricing/password-manager redirects to /pricing/personal).
    const landed = new URL(child.url).pathname.replace(/\/$/, "");
    if (seen.has(landed) || !pageIsAboutApp(child, name)) continue;
    seen.add(landed);
    const label = landed.split("/").pop().replace(/[-_]+/g, " ").replace(/\b\w/g, c => c.toUpperCase());
    variants.push({ label, html: child.html, url: child.url });
  }
  // In the order the page's own switcher lists them (Enterprise, Business, Personal), not the order
  // the links happen to appear in its data.
  const lines = htmlToLines(page.html).map(l => l.replace(HEADING_MARK, "").trim().toLowerCase());
  const at = v => { const i = lines.indexOf(v.label.toLowerCase()); return i < 0 ? Infinity : i; };
  variants.sort((a, b) => at(a) - at(b));
  const grouped = combinePlanLines(variants, name);
  return grouped ? { grouped, variants } : null;
}

/**
 * The trained reader's plans for a page (each product-line option read on its own), or null when
 * there is no model or it isn't sure: at least two priced plans, or one it is very confident in.
 */
function readWithModel(page, name) {
  const model = pricingModel.loadModel();
  if (!model) return null;
  const options = page.variants && page.variants.length >= 2 ? page.variants : [{ label: "", html: page.html, monthlyHtml: page.monthlyHtml }];
  const reads = options.map(v => {
    const read = pricingModel.readPricing(htmlToLines(v.html), { name, annualToggle: annualToggleOn(v.html), model });
    if (read && v.monthlyHtml) {
      const monthly = pricingModel.readPricing(htmlToLines(v.monthlyHtml), { name, model });
      for (const t of read.tiers) {
        const m = monthly && monthly.tiers.find(x => x.name.toLowerCase() === t.name.toLowerCase());
        if (m && t.monthly == null && !t.custom && m.monthly != null) t.monthly = m.monthly;
      }
    }
    return { label: v.label, read };
  }).filter(r => r.read);
  const tiers = reads.flatMap(r => r.read.tiers.map(t => r.label ? { ...t, group: r.label } : t));
  const priced = tiers.filter(t => !t.custom);
  const confidence = Math.max(0, ...reads.map(r => r.read.confidence));
  if (!(priced.length >= 2 || (priced.length === 1 && confidence >= 0.9))) return null;
  return {
    tiers, enterprise: (reads.find(r => r.read.enterprise) || { read: {} }).read.enterprise || null,
    freePlan: reads.some(r => r.read.freePlan), currency: reads[0].read.currency, modelVersion: model.version, modelConfidence: confidence
  };
}

// A known page's fragment (#pricing) is the part that opens the plans; fetch redirects drop it.
const candidateUrl = (page, known) => known && page.url.replace(/#.*$/, "") === known.replace(/#.*$/, "") ? known : page.url;

/**
 * Several directory entries can resolve to the same pricing page — DocuSign and DocuSign CLM both
 * land on eSignature pricing. The page belongs to the entry it actually names; an entry whose
 * distinguishing words ("CLM") appear nowhere in the page URL keeps only the Enterprise /
 * contact-sales signal, not prices for a sibling product. Mutates and returns `results`
 * ([{ name, pricing }]), as produced by scripts/backfill-pricing.js.
 */
function separateSharedPages(results) {
  const byUrl = new Map();
  for (const r of results) {
    const url = r.pricing && r.pricing.sourceUrl;
    if (url) byUrl.set(url, [...(byUrl.get(url) || []), r]);
  }
  for (const [url, group] of byUrl) {
    if (group.length < 2) continue;
    const tokenSets = group.map(r => nameTokens(r.name));
    const common = [...tokenSets[0]].filter(t => tokenSets.every(set => set.has(t)));
    group.forEach((r, i) => {
      const extra = [...tokenSets[i]].filter(t => !common.includes(t));
      if (!extra.length || extra.some(t => url.toLowerCase().includes(t))) return;
      r.pricing = { ...r.pricing, status: "unreadable", tiers: [], freePlan: false, sourceUrl: "",
        note: "The vendor's pricing page covers a different product; ask the vendor for this one." };
    });
  }
  return results;
}

// Plan prices, or API rates for a vendor that sells by usage only.
const hasPlanPrices = extracted => extracted.tiers.some(t => !t.custom);
const hasPrices = extracted => hasPlanPrices(extracted) || !!(extracted.usage && extracted.usage.models.length);
const tierSignature = tiers => JSON.stringify(tiers.map(t => [t.name, t.monthly, t.annualMonthly, t.yearly, t.custom]));
const samePlan = (a, b) => a.name.toLowerCase() === b.name.toLowerCase() && !a.custom && tierSignature([a]) === tierSignature([b]);

/**
 * Merge the readings of each product-line option ([{ label, html }] from render-core.js) into
 * one result whose plans carry `group` = the option's label. Returns null unless at least two
 * options show different priced plans — a switcher that changes nothing is not a product line.
 */
/**
 * Product cards that have no price, only a quote button: 1Password's Enterprise line lists Unified
 * Access, Enterprise Password Manager, SaaS Manager… each as a name, a one-sentence description and
 * "Request a quote". Returns the card names, or [] unless there are at least two (one such card is
 * just a page's "Talk to sales" block). Used only for a product line behind a switcher, beside
 * lines that do carry prices, so an ordinary page is never read this way.
 */
const QUOTE_BUTTON_RE = /^(?:request a quote|get a quote|request pricing|contact sales|talk to sales|let'?s talk)\b/i;
// Links that sit beside a "Contact sales" button without naming a product: the site header's
// "Login", and Claude's API tab's "Latest models" and "Learn more (opens in new tab)".
const NOT_A_CARD_RE = /^(?:log ?in|sign ?(?:in|up)|get started|try\b|start\b|learn more|read more|see (?:more|all|details)|view\b|explore\b|latest\b|docs?\b|documentation)|\(opens in\b/i;
function quoteCards(lines) {
  const names = [];
  lines.forEach((line, i) => {
    if (!QUOTE_BUTTON_RE.test(cleanTierName(line))) return;
    for (const k of [i - 1, i - 2]) {
      const n = cleanTierName(lines[k] || "");
      if (!n || /[.!?:$€£]$/.test(n) || /[$€£]\d/.test(n)) continue;              // a description or a price
      if (n.length > 40 || n.split(/\s+/).length > 5 || !/^[A-Z0-9]/.test(n)) break;
      if (n === n.toUpperCase() || NOT_A_TIER_RE.test(n) || NOT_A_CARD_RE.test(n) || /\b(?:pricing|plans?|faq|questions?)\b/i.test(n)) break;
      if (!names.includes(n)) names.push(n);
      break;
    }
  });
  return names.length >= 2 ? names : [];
}

function combinePlanLines(variants, name) {
  if (!Array.isArray(variants) || variants.length < 2) return null;
  if (variants.some(v => /\b(?:compare|editions?)\b/i.test(v.label))) return null;
  // Each option read as shown, then with its billing switched to monthly when the browser did that.
  const read = variants.map(v => ({ label: v.label, extracted: addMonthlyReading(extractPricing(v.html, { name }), v.monthlyHtml, name) }));
  // An "API" tab carries token rates, not plans; keep the fullest reading of them.
  const usage = read.map(l => l.extracted.usage).filter(Boolean).sort((a, b) => b.models.length - a.models.length)[0] || null;
  let lines = read.filter(l => hasPlanPrices(l.extracted));
  // An option whose products are all "Request a quote" still belongs beside the priced ones, as
  // its own section of contact-sales rows (1Password's Enterprise line).
  if (lines.length) {
    for (const [i, l] of read.entries()) {
      // An API tab is token rates, read into `usage` above, not a line of quote-only products.
      if (hasPlanPrices(l.extracted) || (l.extracted.usage && l.extracted.usage.models.length)) continue;
      const cards = quoteCards(htmlToLines(variants[i].html));
      if (cards.length) lines.splice(read.slice(0, i).filter(x => lines.includes(x)).length, 0,
        { label: l.label, quote: true, extracted: { ...l.extracted, tiers: cards.map(n => ({ name: n, monthly: null, annualMonthly: null, yearly: null, yearlyEstimated: false, unit: "", startsAt: false, oneTime: false, custom: true })) } });
    }
  }
  // An option named after one of the plans it reveals ("Pro / Standard" tabs over Pro and Standard
  // cards) picks a plan, not a product line. "Individual / Team & Enterprise" over Free, Pro and
  // Max is an audience line and stays.
  const planNames = new Set(lines.flatMap(l => l.extracted.tiers.map(t => t.name.toLowerCase())));
  // Every option, not just one: 1Password's "Business" option holds a plan also called Business
  // beside Teams Starter Pack, while its "Enterprise" option is a line of its own.
  if (variants.every(v => planNames.has(String(v.label).toLowerCase()))) return null;
  // Two options showing the same priced plan at the same price are one audience shown twice
  // (Claude's "Individual" and "Developer" both list Pro at $17): fold the second into the first.
  const merged = [];
  for (const l of lines) {
    const into = merged.find(m => m.extracted.tiers.some(a => l.extracted.tiers.some(b => samePlan(a, b))));
    if (!into) { merged.push({ ...l, extracted: { ...l.extracted, tiers: [...l.extracted.tiers] } }); continue; }
    for (const t of l.extracted.tiers) if (!into.extracted.tiers.some(a => a.name.toLowerCase() === t.name.toLowerCase())) into.extracted.tiers.push(t);
  }
  lines = merged;
  if (lines.length < 2 || new Set(lines.map(l => tierSignature(l.extracted.tiers))).size < 2) return null;
  const first = lines[0].extracted;
  let tiers = lines.flatMap(l => dropSummaryTiers(l.extracted.tiers.map(t => {
    // "Agents › Agents Pro" reads as "Agents › Pro".
    // Not for quote-only product cards: "Enterprise Password Manager" is that product's whole name.
    const short = !l.quote && t.name.toLowerCase().startsWith(l.label.toLowerCase() + " ") ? t.name.slice(l.label.length).trim() : t.name;
    return { ...t, name: short || t.name, group: l.label };
  })));
  // A contact-sales row under one option whose plan carries a real price under another is the
  // nav or FAQ mentioning it, not a second Enterprise plan.
  tiers = tiers.filter(t => !t.custom || !tiers.some(o => o !== t && !o.custom && o.name.toLowerCase() === t.name.toLowerCase()));
  let enterprise = (lines.find(l => l.extracted.enterprise && l.extracted.enterprise.price) || lines.find(l => l.extracted.enterprise) || {}).extracted?.enterprise || null;
  if (enterprise && usage && !/API rates/.test(enterprise.note) && variants.some(v => /\busage (?:billed )?at (?:standard )?API rates\b/i.test(htmlToLines(v.html).join(" ")))) {
    enterprise = { ...enterprise, note: [enterprise.note, "Plus usage at API rates"].filter(Boolean).join(" · ") };
  }
  return {
    tiers,
    enterprise,
    freePlan: lines.some(l => l.extracted.freePlan),
    currency: first.currency,
    ...(usage ? { usage } : {}),
    salesLanguage: lines.some(l => l.extracted.salesLanguage)
  };
}

/**
 * Plans named "<Product> <Plan>" ("Chatbots Pro", "Chatbots Advanced") are a product line of
 * their own. When two or more plans share such a prefix — and it isn't simply the app's own
 * name — split it into `group` and keep the plan word as the name. Mutates `tiers`.
 */
function groupByNamePrefix(tiers, known) {
  if (tiers.some(t => t.group)) return tiers;
  const prefixOf = t => {
    const m = t.name.match(/^(.+?)\s+(\S+)$/);
    if (!m || !TIER_WORD_SET.has(m[2].toLowerCase().replace(/\+$/, ""))) return "";
    if (isPureTierName(m[1]) || (m[1].toLowerCase().match(/[a-z0-9]+/g) || []).some(w => known.has(w))) return "";
    return m[1];
  };
  const counts = {};
  tiers.forEach(t => { const p = prefixOf(t); if (p) counts[p] = (counts[p] || 0) + 1; });
  const lines = Object.keys(counts).filter(p => counts[p] >= 2);
  if (!lines.length) return tiers;
  tiers.forEach(t => {
    const p = prefixOf(t);
    if (lines.includes(p)) { t.group = p; t.name = t.name.slice(p.length).trim(); }
  });
  return tiers;
}

function stripInternal(extracted) {
  const { salesLanguage, ...rest } = extracted;
  return rest;
}

// The line-level reading rules the learned reader (pricing-model.js) shares with this one.
const readingHelpers = { PRICE_RE, NOISE_AFTER_RE, USAGE_AFTER_RE, NOISE_BEFORE_RE, CONTACT_SALES_RE, BADGE_RE, NOT_A_TIER_RE, HEADING_MARK,
  TIER_WORD_SET, TIER_SUFFIXES, FEATURE_WORDS, GENERIC_NAME_WORDS, PRICING_PATH_RE,
  parseAmount, currencyCodeOf, cleanTierName, asTierName, asHeadingTier, nameTokens, detectUnit, detectPeriod, detectBilling, priceUnit, currencyOf, round2, phraseKey };

module.exports = { scrapePricing, keepSavedVariants, setKnowledgeLoader, useKnowledge, businessPlansOnly, withoutFreeTrials, knownPricingPage, extractPricing, priceUnit, readPlanGrid, separateSharedPages, combinePlanLines, selectPricingUrl, scorePricingPath, pageIsAboutApp, htmlToLines, readingHelpers, PRICING_VERSION };
