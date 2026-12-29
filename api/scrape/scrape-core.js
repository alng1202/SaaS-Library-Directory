/**
 * Cloud App Directory — web-scraping core (dependency-free)
 * ---------------------------------------------------------
 * Server-side scraping and enrichment used by the Cloud Run API.
 *
 * scrapeAndEnrich(url, name) is the entry point:
 *   1. Scrapes the app's OWN website for vendor / description / icon (fully private —
 *      the request comes from your process, nothing leaves except the fetch to that site).
 *   2. When metadata is blank, too slogan-like, or cannot support a category (site unreachable,
 *      blocks bots, or exposes weak <meta> tags), it falls back to searching the INTERNET —
 *      DuckDuckGo's keyless Instant Answer API and Wikipedia — and uses the better description.
 *      NOTE: this fallback sends the app name to those services.
 *
 * Subscription model and category are best-effort keyword guesses (pricing pages aren't
 * reliably scrapeable). Both ALWAYS return something — "Unknown" rather than "" — because a
 * populated box an admin can correct beats an empty one they have to research from scratch.
 * No API keys, no npm dependencies. Requires Node 18+ (global `fetch`).
 *
 * The scraper NEVER fills Ticket URL or Last Reviewed by InfoSec. Those are records of things
 * a person did — a ticket that was raised, a review that happened — not facts about the app,
 * so a guess there would be a fabricated audit trail rather than a helpful default.
 */

// Must match SUBSCRIPTION_MODELS in index.html. When these two drifted apart, every scrape
// injected a phantom "Paid - Individual/Team" option that the dropdown doesn't actually offer.
const SUBSCRIPTION_MODELS = ["Free", "Paid - Individual", "Paid - Team", "Paid - Business", "Paid - Enterprise", "Open Source", "N/A", "Unknown"];

// Must match CATEGORIES in index.html. Each category carries the words that, seen on a
// homepage, are strong evidence for it; the highest-scoring category wins.
const CATEGORY_KEYWORDS = {
  "Productivity & Collaboration": ["project management", "task management", "cloud storage", "file sharing", "file sync", "knowledge base", "workspace", "collaborat", "document", "spreadsheet", "note-taking", "notes app", "whiteboard", "productivity", "to-do", "kanban", "wiki"],
  "Communication & Meetings": ["video conferenc", "video meeting", "video call", "messaging", "chat app", "webinar", "meeting", "voip", "telephony", "contact center", "email client", "inbox"],
  "IT & Security": ["endpoint", "firewall", "antivirus", "vulnerabilit", "siem", "mdm", "device management", "backup", "patch management", "threat", "penetration test", "encryption"],
  "Identity & Fraud Prevention": ["single sign-on", "sso", "identity provider", "multi-factor", "mfa", "password manager", "kyc", "fraud", "identity verification", "authentication"],
  "Finance & Accounting": ["accounting", "invoic", "bookkeep", "expense", "payroll", "tax", "general ledger", "accounts payable", "treasury", "budgeting", "financial management", "erp"],
  "Sales & Marketing": ["crm", "sales pipeline", "lead generation", "email marketing", "marketing automation", "seo", "advertis", "campaign", "customer relationship"],
  "HR & People": ["human resources", "for hr", "human capital", "workforce management", "recruit", "applicant tracking", "onboarding", "employee engagement", "performance review", "hris", "benefits administration", "time off"],
  "Design & Creative": ["design tool", "interface design", "prototyp", "graphic design", "illustrat", "photo editing", "video editing", "vector", "ui design", "creative suite", "font", "design system", "wireframe", "mockup"],
  "Developer Tools & Data": ["api", "sdk", "source control", "git", "ci/cd", "continuous integration", "deploy", "database", "data warehouse", "observability", "logging", "developer"],
  "Engineering & CAD Software": ["cad", "computer-aided design", "simulation", "finite element", "3d model", "bim", "pcb", "mechanical engineering"],
  "AI & Automation": ["artificial intelligence", "machine learning", "large language model", "llm", "generative ai", "ai assistant", "chatbot", "workflow automation", "rpa", "copilot", "neural"],
  "Aviation": ["aviation", "aircraft", "flight plan", "pilot", "airport", "avionics", "fbo"],
  "Marine & Yacht Operations": ["yacht", "marine", "vessel", "maritime", "boat", "nautical", "shipboard"],
  "Travel & Ground Transportation": ["travel booking", "itinerary", "flight booking", "hotel booking", "car rental", "rideshare", "ground transport", "chauffeur"],
  "Events & Community": ["event management", "ticketing", "conference", "rsvp", "community platform", "membership", "venue"],
  "Legal & Compliance": ["legal", "contract management", "agreement management", "manage your agreements", "electronically sign", "electronic signature", "e-signature", "esignature", "compliance", "litigation", "gdpr", "law firm", "matter management"],
  "Nonprofit & Grants Management": ["nonprofit", "non-profit", "grant", "donor", "fundrais", "philanthrop", "charit"],
  "Websites & Hosting": ["web hosting", "website builder", "web application", "application delivery", "content delivery", "cms", "content management", "domain name", "dns", "cdn", "static site", "wordpress"],
  "Education & Learning": ["e-learning", "elearning", "online course", "learning management", "lms", "training platform", "online learning", "curriculum", "language learning", "upskill",
    "mentorship", "mentoring", "find a mentor", "reference manag", "citation", "cite", "bibliograph", "research paper", "research assistant", "academic"]
};
const UA = "Mozilla/5.0 (compatible; AppDirectoryBot/1.0; +internal-it-inventory)";
const FETCH_TIMEOUT_MS = 10000;

async function fetchWithTimeout(url, options = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
  try { return await fetch(url, { ...options, signal: controller.signal }); }
  finally { clearTimeout(timer); }
}

function decodeEntities(s) {
  return (s || "")
    .replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"').replace(/&#0?39;|&apos;/g, "'").replace(/&nbsp;/g, " ")
    .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)))
    .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(+n))
    .replace(/[\u200B-\u200D\uFEFF]/g, "")
    .trim();
}

// Trim a blob of prose down to its first sentence(s), capped in length.
function sentenceParts(text) {
  text = (text || "").replace(/\s+/g, " ").trim();
  if (!text) return [];
  // Intl.Segmenter understands abbreviations such as "Inc." and "U.S.". The old regex
  // counted those as complete sentences, so a Wikipedia fallback for "Canva, Inc." stopped
  // before reaching the sentence that actually explained what Canva does.
  try {
    return [...new Intl.Segmenter("en", { granularity: "sentence" }).segment(text)]
      .map(part => part.segment.trim()).filter(Boolean);
  } catch (e) {
    return text.match(/[^.!?]+[.!?]+/g) || [text];
  }
}

function firstSentences(text, max, count) {
  text = (text || "").replace(/\s+/g, " ").trim();
  if (!text) return "";
  const parts = sentenceParts(text);
  let out = parts.length ? parts.slice(0, count || 2).join(" ") : text;
  const cap = max || 320;
  if (out.length > cap) out = out.slice(0, cap).replace(/\s+\S*$/, "") + "…";
  return out;
}

function visibleText(html) {
  return decodeEntities((html || "")
    .replace(/<(script|style|noscript|svg)\b[^>]*>[\s\S]*?<\/\1>/gi, " ")
    .replace(/<!--([\s\S]*?)-->/g, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/\s+/g, " "));
}

// ---- Step 1: scrape the app's own website ------------------------------------

// Find a whole <meta ...> tag carrying key="val" (attribute order independent), then
// pull its content="...". e.g. metaContent(html, "property", "og:site_name").
function metaContent(html, key, val) {
  const esc = val.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const tag = html.match(new RegExp('<meta[^>]*\\b' + key + '\\s*=\\s*["\']' + esc + '["\'][^>]*>', "i"));
  if (!tag) return "";
  const c = tag[0].match(/\bcontent\s*=\s*["']([^"']*)["']/i);
  return c ? decodeEntities(c[1]) : "";
}

// Pull one attribute from an HTML tag. Quoted and unquoted attributes both occur in real
// favicon markup; keeping this small parser here avoids making the scraper depend on a DOM.
function tagAttribute(tag, name) {
  const esc = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const match = tag.match(new RegExp('\\b' + esc + '\\s*=\\s*(?:"([^"]*)"|\'([^\']*)\'|([^\\s>]+))', "i"));
  return decodeEntities(match ? (match[1] || match[2] || match[3] || "") : "");
}

// Return the best actual app-icon link, not the first tag whose rel happens to contain
// "icon". Sites commonly publish a 16px favicon, a high-resolution touch icon, and a wide
// og:image banner; the old scraper often chose the tiny icon or stretched the banner into a
// square. Explicit square icons win, with their declared size used as the tie-breaker.
function selectIconUrl(html, pageUrl) {
  const candidates = [];
  const tags = html.match(/<link\b[^>]*>/gi) || [];

  for (const tag of tags) {
    const rel = tagAttribute(tag, "rel").toLowerCase().split(/\s+/).filter(Boolean);
    const isTouch = rel.includes("apple-touch-icon") || rel.includes("apple-touch-icon-precomposed");
    const isIcon = rel.includes("icon") || rel.includes("shortcut") && rel.includes("icon");
    const isMask = rel.includes("mask-icon");
    if (!isTouch && !isIcon && !isMask) continue;

    const href = tagAttribute(tag, "href").trim();
    if (!href) continue;

    let resolved;
    try {
      resolved = new URL(href, pageUrl);
      if (!/^https?:$/.test(resolved.protocol)) continue;
    } catch (e) { continue; }

    const sizes = tagAttribute(tag, "sizes");
    let pixels = 0;
    for (const size of sizes.matchAll(/(\d+)x(\d+)/gi)) {
      const width = Number(size[1]), height = Number(size[2]);
      // A rectangular image is likely a logo lockup, not the square tile this UI needs.
      if (width === height) pixels = Math.max(pixels, width);
    }
    const scalable = /\bany\b/i.test(sizes) || /image\/svg\+xml/i.test(tagAttribute(tag, "type")) || /\.svg(?:[?#]|$)/i.test(resolved.pathname);
    if (scalable) pixels = Math.max(pixels, 512);
    // Apple touch icons are conventionally high-resolution even when sites omit `sizes`.
    // Treat an undeclared ordinary favicon conservatively so it cannot outrank one.
    if (!pixels) pixels = isTouch ? 180 : isMask ? 128 : 32;

    candidates.push({
      url: resolved.href,
      // Prefer a declared/scalable square image, then touch icons, ordinary favicons, and
      // monochrome mask icons. Array order remains the final tie-breaker.
      score: Math.min(pixels, 2048) + (isTouch ? 0.3 : isIcon ? 0.2 : 0.1)
    });
  }

  candidates.sort((a, b) => b.score - a.score);
  if (candidates.length) return candidates[0].url;

  // og:image is deliberately not a fallback: it is normally a 1.91:1 social card and was the
  // source of visibly cropped/broken directory icons. A site's conventional favicon is a much
  // safer default when it publishes no icon metadata.
  try { return new URL("/favicon.ico", pageUrl).href; } catch (e) { return ""; }
}

// Pick the product page when the supplied app name is more specific than the vendor. Admins often
// start with a company homepage (adobe.com) because it is easy to find, even though the directory
// entry is for one product (Adobe Acrobat). We only consider links on the vendor's own domain and
// require a product-name token in the path or link text, so this cannot turn a URL into an unrelated
// search result. The current page participates too: redirects to a product page remain authoritative.
function selectProductUrl(html, pageUrl, name, vendor) {
  const words = value => decodeEntities(String(value || ""))
    .toLowerCase().normalize("NFKD").replace(/[\u0300-\u036f]/g, "")
    .match(/[a-z0-9]+/g) || [];
  const nameWords = words(name);
  // With weak metadata cleanVendor() intentionally falls back to the supplied app name. In that
  // case subtracting "vendor" words would subtract the whole product name and make matching
  // impossible, so only remove publisher tokens when the page identified a distinct publisher.
  const vendorWords = new Set(words(vendor));
  const vendorIsWholeApp = vendorWords.size === new Set(nameWords).size && nameWords.every(w => vendorWords.has(w));
  const generic = new Set(["app", "application", "software", "platform", "suite", "cloud", "online"]);
  const productTokens = [...new Set(nameWords.filter(w => w.length > 2 && (vendorIsWholeApp || !vendorWords.has(w)) && !generic.has(w)))];
  if (!productTokens.length) return "";

  // Zoom's product is branded Workplace, while people routinely call it Workspace. Treat this
  // common wording variation as the same product without weakening matching for other names.
  const equivalents = token => token === "workspace" ? ["workspace", "workplace"]
    : token === "workplace" ? ["workplace", "workspace"] : [token];

  let base;
  try { base = new URL(pageUrl); } catch (e) { return ""; }
  const rootDomain = base.hostname.toLowerCase().replace(/^www\./, "");
  const sameVendorDomain = hostname => {
    const host = hostname.toLowerCase().replace(/^www\./, "");
    return host === rootDomain || host.endsWith("." + rootDomain) || rootDomain.endsWith("." + host);
  };
  // When the vendor's own domain is named after the product (Tes at tes.com), the homepage already
  // is the product page. Searching its links only finds pages that mention the name, such as a
  // "Work for Tes" careers link, which then renamed the app and its vendor.
  const hostLabels = base.hostname.toLowerCase().split(".");
  if (productTokens.every(token => hostLabels.includes(token))) return "";
  const candidates = [{ href: base.href, text: "" }];
  for (const tag of (html.match(/<a\b[^>]*>[\s\S]*?<\/a>/gi) || [])) {
    const href = tagAttribute(tag, "href").trim();
    if (!href) continue;
    candidates.push({ href, text: visibleText(tag) });
  }

  let best = null;
  for (const candidate of candidates) {
    let url;
    try { url = new URL(candidate.href, base); } catch (e) { continue; }
    if (!/^https?:$/.test(url.protocol) || !sameVendorDomain(url.hostname)) continue;
    const path = decodeURIComponent(url.pathname).toLowerCase();
    // Installers and archives are downloads, not durable product pages. A filename containing the
    // product name can otherwise outscore the actual homepage (OBS's Windows installer did this).
    if (/\.(?:exe|msi|dmg|pkg|zip|tar|gz|tgz|deb|rpm|apk|svg|png|jpe?g|gif|webp|ico|pdf)$/i.test(path)) continue;
    const label = String(candidate.text || "").toLowerCase();
    let score = 0, matched = 0;
    for (const token of productTokens) {
      const variants = equivalents(token);
      const pathHit = variants.some(v => path.includes(v));
      const labelHit = variants.some(v => label.includes(v));
      if (pathHit || labelHit) matched++;
      if (pathHit) score += 6;
      if (labelHit) score += 3;
    }
    if (!matched) continue;
    if (matched === productTokens.length) score += 4;
    if (/\/(?:sign-?in|login|auth|support|help|blog|news)(?:\/|$)/i.test(path)) score -= 8;
    if (/\/(?:careers?|jobs|work-for[^/]*|about(?:-us)?|corporate|investors?|press|legal|privacy|terms)(?:\/|$)/i.test(path)) score -= 8;
    if (/\/(?:products?|solutions?)\//i.test(path)) score += 2;
    // Prefer the shortest equally-specific marketing URL over a campaign/deep navigation link.
    score -= Math.min(path.split("/").filter(Boolean).length, 8) * 0.05;
    if (!best || score > best.score) {
      url.hash = ""; url.search = "";
      best = { score, url: url.href };
    }
  }
  return best && best.score >= 5 ? best.url : "";
}

// Most product pages can be discovered from links on the vendor site. A few deliberately live on a
// separate official domain, though, so a same-domain-only matcher cannot find them from a dynamic
// vendor homepage. Keep those exceptional identities explicit and tightly scoped to both the vendor
// domain and product name — this is a canonical correction, not a broad redirect rule.
function knownProductIdentity(pageUrl, name) {
  let host;
  try {
    const url = /^https?:\/\//i.test(String(pageUrl || "")) ? pageUrl : "https://" + pageUrl;
    host = new URL(url).hostname.toLowerCase().replace(/^www\./, "");
  } catch (e) { return null; }
  const product = String(name || "").toLowerCase().replace(/[^a-z0-9]/g, "");
  if ((host === "openai.com" || host.endsWith(".openai.com")) && product === "chatgpt") {
    return {
      appName: "ChatGPT", appUrl: "https://chatgpt.com/", vendor: "OpenAI",
      description: "A generative AI chatbot for working with text, images, voice, files, and data. It can answer questions, draft and revise content, summarize and analyze information, research topics, brainstorm ideas, and help write, explain, and debug code.",
      homepageDescription: "Generative AI chatbot for writing, research, analysis, coding, and problem-solving.",
      vendorContact: "Chat widget: https://help.openai.com/\n"+
        "Service status: https://status.openai.com/\n"+
        "Support email (account or security issues): support@openai.com\n"+
        "AI phone support (US, Canada, Australia): 1-888-GPT-0090"
    };
  }
  return null;
}

// Extract publicly advertised support routes from the vendor's own page. These are intentionally
// limited to contact, help, support, and status links (plus mailto/tel links) rather than treating
// every marketing link as a way to contact the vendor. A plain text field keeps this portable
// across storage backends; the browser renders each line as a separately clickable contact method.
function selectVendorContact(html, pageUrl) {
  let base;
  try { base = new URL(pageUrl); } catch (e) { return ""; }
  const rootDomain = base.hostname.toLowerCase().replace(/^www\./, "");
  const sameVendorDomain = hostname => {
    const host = hostname.toLowerCase().replace(/^www\./, "");
    return host === rootDomain || host.endsWith("." + rootDomain) || rootDomain.endsWith("." + host);
  };
  const candidates = [];
  for (const tag of (html.match(/<a\b[^>]*>[\s\S]*?<\/a>/gi) || [])) {
    const href = tagAttribute(tag, "href").trim();
    const text = visibleText(tag).replace(/\s+/g, " ").trim();
    if (!href) continue;
    if (/^mailto:/i.test(href)) {
      const email = href.replace(/^mailto:/i, "").split(/[?#]/)[0].trim();
      if (email) candidates.push({ kind: "Support email", value: email, score: 11 });
      continue;
    }
    if (/^tel:/i.test(href)) {
      const phone = href.replace(/^tel:/i, "").trim();
      if (phone) candidates.push({ kind: "Phone", value: phone, score: 10 });
      continue;
    }
    let url;
    try { url = new URL(href, base); } catch (e) { continue; }
    if (!/^https?:$/.test(url.protocol) || !sameVendorDomain(url.hostname)) continue;
    if (url.origin === base.origin && /^\/?$/.test(url.pathname)) continue;
    if (/\.(?:exe|msi|dmg|pkg|zip|tar|gz|tgz|deb|rpm|apk)$/i.test(url.pathname)) continue;
    const haystack = `${url.hostname}${url.pathname} ${text}`.toLowerCase();
    if (!/(support|help|contact|customer.?service|service.?status|\bstatus\b)/.test(haystack)) continue;
    const isStatus = /status/.test(url.hostname + url.pathname) || /\bstatus\b/.test(text.toLowerCase());
    const isSupport = /(support|help|customer.?service)/.test(haystack);
    // A status homepage is useful; its linked incident-history archive is not a separate way to
    // contact support and would otherwise duplicate the same status surface.
    if (isStatus && /\/history\/?$/i.test(url.pathname)) continue;
    url.hash = ""; url.search = "";
    candidates.push({ kind: isStatus ? "Service status" : isSupport ? "Support" : "Contact", value: url.href, score: isSupport ? 9 : isStatus ? 5 : 7 });
  }
  const seen = new Set(), lines = [];
  candidates.sort((a, b) => b.score - a.score).forEach(candidate => {
    const key = `${candidate.kind}|${candidate.value.toLowerCase()}`;
    if (seen.has(key) || lines.length >= 4) return;
    seen.add(key); lines.push(`${candidate.kind}: ${candidate.value}`);
  });
  return lines.join("\n");
}

const mergeVendorContacts = (...values) => {
  const seen = new Set(), lines = [];
  values.flatMap(value => String(value || "").split(/\r?\n/)).forEach(line => {
    const clean = line.trim();
    if (!clean || seen.has(clean.toLowerCase()) || lines.length >= 4) return;
    seen.add(clean.toLowerCase()); lines.push(clean);
  });
  return lines.join("\n");
};

// Vendor support is often hosted separately from the marketing site — and a marketing site can
// reject automated requests while its Help Center remains publicly readable. Probe the conventional
// vendor-owned Help, Support, and Status hosts in parallel, but include a route only after it answers
// successfully. This gives the generator a genuine discovery path rather than a growing list of
// one-off exceptions.
async function discoverVendorContact(pageUrl) {
  let base;
  try { base = new URL(/^https?:\/\//i.test(String(pageUrl || "")) ? pageUrl : "https://" + pageUrl); }
  catch (e) { return ""; }
  const labels = [
    ["Support", `https://help.${base.hostname.replace(/^www\./, "")}/`],
    ["Support", `https://support.${base.hostname.replace(/^www\./, "")}/`],
    ["Service status", `https://status.${base.hostname.replace(/^www\./, "")}/`]
  ];
  const found = await Promise.all(labels.map(async ([label, url]) => {
    try {
      const response = await fetchWithTimeout(url, {
        redirect: "follow", headers: { "User-Agent": UA, "Accept": "text/html,*/*" }
      });
      if (!response.ok) return "";
      const finalUrl = response.url || url;
      const html = await response.text().catch(() => "");
      return mergeVendorContacts(`${label}: ${finalUrl}`, selectVendorContact(html, finalUrl));
    } catch (e) { return ""; }
  }));
  return mergeVendorContacts(...found);
}

// Product pages normally put the canonical product name before a title separator, even when the
// vendor homepage uses vague navigation copy (Adobe's Creative Cloud link says "Creativity and
// design"). Accept a candidate only when it contains every meaningful requested-name token, with
// the same Workspace/Workplace equivalence used by URL matching. This prevents a homepage slogan
// from renaming the app just because one common word happens to overlap.
function selectCanonicalAppName(html, requestedName) {
  const words = value => String(value || "").toLowerCase().normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "").match(/[a-z0-9]+/g) || [];
  const generic = new Set(["app", "application", "software", "platform", "suite", "online"]);
  const requested = [...new Set(words(requestedName).filter(w => w.length > 2 && !generic.has(w)))];
  if (!requested.length) return "";
  const equivalent = token => token === "workspace" ? ["workspace", "workplace"]
    : token === "workplace" ? ["workplace", "workspace"] : [token];
  const titleMatch = String(html || "").match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  const raw = [
    metaContent(html, "property", "og:title"),
    metaContent(html, "name", "application-name"),
    titleMatch ? decodeEntities(titleMatch[1].replace(/\s+/g, " ")) : ""
  ].filter(Boolean);
  const candidates = raw.flatMap(value => [...value.split(/\s+(?:[|–—]|-+)\s+|:\s+/), value])
    .map(value => decodeEntities(value).replace(/[®™]/g, "").trim())
    .filter((value, i, all) => value && value.length <= 70 && words(value).length <= 8 && all.indexOf(value) === i);
  return candidates.find(candidate => {
    const candidateWords = words(candidate);
    return requested.every(token => equivalent(token).some(v => candidateWords.includes(v)));
  }) || "";
}

// Ordered most-specific first: an "Enterprise plan" mention outranks a generic "pricing" one.
// Never returns "" — an unrecognised pricing page still yields "Unknown", which is a real
// option in the dropdown and tells the admin the guess failed rather than looking unfilled.
function guessSubscription(text) {
  text = String(text || "").toLowerCase();
  // A named licence is the only unambiguous signal. A bare "open source" mention is not:
  // GitHub's homepage says "open source community" while selling per-seat plans, and reading
  // that as Open Source mispriced the single most recognisable app in the directory.
  if (/mit license|apache license|gpl-|agpl|bsd license|open-source license|free and open[ -]source software/.test(text)) return "Open Source";
  if (/contact sales|request a demo|book a demo|enterprise plan|for enterprise|enterprise-grade|custom pricing/.test(text)) return "Paid - Enterprise";
  if (/business plan|business tier|for business(es)?\b|small business/.test(text)) return "Paid - Business";
  if (/per user|per seat|per editor|team plan|for teams|\bseats?\b/.test(text)) return "Paid - Team";
  if (/free (plan|tier|forever|to use)|get started for free|always free|no credit card/.test(text)) return "Free";
  if (/pricing|per month|\/mo\b|billed (annually|monthly)|subscription|start(ing)? at \$/.test(text)) return "Paid - Individual";
  return "Unknown";
}

// Score every category by how many of its keywords appear, and take the best. The app's own
// name and URL count too — "figma.com" says more about a design tool than its homepage prose.
// A multi-word phrase is much stronger evidence than a single common word, so it scores
// double. Without that, "collaborate" and "document" on a design tool's homepage outvoted
// "design system" and "prototyping" and filed Figma under Productivity.
function guessCategory(text, name, url) {
  const hay = (text + " " + (name || "") + " " + (url || "")).toLowerCase();
  let best = "", bestScore = 0;
  for (const [category, words] of Object.entries(CATEGORY_KEYWORDS)) {
    let score = 0;
    for (const w of words) {
      // Short taxonomy tokens must be whole words: the previous substring match found "erp"
      // inside "enterprise", filing Salesforce and 1Password under Finance & Accounting.
      const shortToken = /^[a-z0-9/+-]{1,4}$/.test(w);
      const found = shortToken
        ? new RegExp(`\\b${w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`, "i").test(hay)
        : hay.includes(w);
      if (found) score += /[\s-]/.test(w) ? 2 : 1;
    }
    if (score > bestScore) { bestScore = score; best = category; }
  }
  return best; // "" when nothing matched — the caller decides what an unclassifiable app becomes
}

// Metadata is frequently written as an ad rather than a product description. Give preference
// to text that identifies a product category and what the product does; demote slogans and
// corporate-history snippets so the orchestrator can replace them with a public-reference intro.
function descriptionScore(text, name) {
  text = (text || "").replace(/\s+/g, " ").trim();
  if (!text) return -20;
  if (/\bmay (?:also )?refer to\b/i.test(text)) return -20; // a Wikipedia/DDG disambiguation stub
  const lower = text.toLowerCase();
  const words = text.split(/\s+/).length;
  let score = 0;
  if (text.length >= 55) score += 2;
  if (text.length >= 100) score += 1;
  if (words < 8) score -= 4;
  if (name && lower.includes(String(name).toLowerCase())) score += 1;
  if (guessCategory(lower, name, "")) score += 3;
  if (/\b(platform|software|tool|service|application|app|system|solution)\b|\b(helps?|allows?|enables?)\b|\b(manage|create|protect|connect|store|share|sign)\w*/.test(lower)) score += 2;
  if (/^(welcome to|experience a new way|discover a new|unlock|transform|reimagine|powering the next)/.test(lower)) score -= 3;
  if (FIRST_PERSON.test(text)) score -= 4;
  if (/\b(multinational )?software company\b.*\b(founded|launched|established)\b/.test(lower)) score -= 3;
  if (/\b(originally )?(released|launched|introduced|founded|established|announced|acquired)\b|\bsince \d{4}\b|\b(?:19|20)\d{2}\b|\bhistor(?:y|ic|ically)\b|\bai boom\b/.test(lower)) score -= 6;
  return score;
}

function weakDescription(text, name) {
  return descriptionScore(text, name) < 5;
}

// og:site_name is not consistently a name: several sites put a full slogan in it. Preserve a
// concise publisher such as "Atlassian" for Jira, but fall back to the supplied app name when
// the value looks like a title or tagline.
function cleanVendor(candidate, name) {
  candidate = (candidate || "").replace(/[®™]/g, "").trim();
  name = (name || "").toString().trim();
  if (!candidate) return name;
  const words = candidate.split(/\s+/);
  const containsName = name && candidate.toLowerCase().includes(name.toLowerCase());
  if (/[:|–—]/.test(candidate) || candidate.length > 42 || words.length > 4) return name || candidate;
  if (containsName && words.length > 2) return name;
  return candidate;
}

function titleDescription(title, name) {
  const parts = (title || "").split(/\s+(?:[|–—]|-+)\s+|:\s+/)
    .map(part => part.trim())
    .filter(part => part && (!name || part.toLowerCase() !== String(name).toLowerCase()));
  return parts.sort((a, b) => descriptionScore(b, name) - descriptionScore(a, name))[0] || "";
}

function isHistorySentence(text) {
  return /\b(originally )?(?:released|launched|introduced|founded|established|announced|acquired)\b|\bsince \d{4}\b|\b(?:19|20)\d{2}\b|\bhistor(?:y|ic|ically)\b|\bai boom\b/i.test(text || "");
}

// The generator translates vendor copy into catalog copy rather than quoting it. Vendor sites talk
// in the first person ("We're the partner to…"), give orders ("Boost productivity with Slack"),
// quote customers, and leak page code into their text; a directory entry is a neutral statement
// about the app. thirdPerson() restates the common shapes and returns "" for any sentence it
// cannot restate, so untranslatable copy is dropped instead of slipping through verbatim.
// Lowercase-only "us" so that "US customers" is not mistaken for first person.
const FIRST_PERSON = /\b(?:[Ww]e|[Ww]e['’](?:re|ve|ll|d)|[Oo]urs?|us)\b/;
// Verbs that open a marketing command. Words that are as often nouns at the start of a sentence
// ("Work", "Chat", "Project") are left out so a heading is never turned into a claim.
const IMPERATIVE_VERBS = new Set(["accelerate", "align", "analyze", "analyse", "automate", "boost", "bring", "build", "capture",
  "centralize", "centralise", "collaborate", "connect", "create", "cut", "deliver", "deploy", "design", "discover", "drive",
  "edit", "elevate", "empower", "engage", "find", "grow", "hire", "improve", "keep", "launch", "make", "manage", "meet",
  "modernize", "modernise", "monitor", "move", "organize", "organise", "plan", "power", "protect", "reduce", "run", "save",
  "scale", "secure", "sell", "send", "share", "ship", "sign", "simplify", "speed", "store", "streamline", "supercharge",
  "track", "transform", "turn", "unify", "unlock", "write"]);
const CALL_TO_ACTION = /^(?:get started|get (?:a|your) (?:demo|quote)|try\b|sign up|start\b|book a|request a|schedule a|learn more|read more|contact\b|join\b|download\b|see (?:how|why|what|it)|watch\b|explore\b|discover how)|\bfor free\.?$/i;
function thirdPerson(sentence, name) {
  const subject = String(name || "").trim() || "It";
  let s = String(sentence || "").trim();
  // Customer quotes, testimonial fragments, calls to action, and template/script leftovers.
  // Rank claims ("#1 in Electronic Signature") are slogans, not descriptions.
  if (/["“”]/.test(s) || /^(?:now|before|and|but|so)\b|^[-–—]|#1\b|\bno\. ?1\b/i.test(s) || CALL_TO_ACTION.test(s)) return "";
  if (/[\[\]{}<>→|]|\$\{|\b[a-z]+-[a-z]+:\s/.test(s) || (s.match(/\s\/\s/g) || []).length >= 2) return "";
  // Launch-banner openers ("Introducing Tes360, the new platform which…") name the app and then
  // describe it in apposition; restate as a definition. Some sites write "Introduction" there.
  s = s.replace(/^(?:introducing|introduction|meet)\s+([^,]{1,60}?),\s+(?=(?:an?|the)\s)/i, "$1 is ")
    .replace(/^(?:we['’]re|we are)\s+/i, subject + " is ")
    .replace(/^our (?:mission|goal|purpose|vision|aim) is to\s+/i, subject + " aims to ")
    .replace(/^we\s+(help|provide|offer|build|make|enable|give|power|connect|support|deliver|create|bring|empower|serve)\s+/i,
      (_, verb) => `${subject} ${verb.toLowerCase()}s `)
    .replace(/\bour\b/g, "its").replace(/\bOur\b/g, "Its");
  const first = (s.match(/^[A-Za-z]+/) || [""])[0];
  const command = IMPERATIVE_VERBS.has(first.toLowerCase()) && !/^[A-Za-z]+(?:s|ed|ing)?\s+(?:is|are|was|has)\b/i.test(s);
  if (command) {
    // "Boost productivity and save time with Slack — …" -> "Slack helps boost productivity and save time — …"
    const named = subject.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    s = `${subject} helps ${first.toLowerCase()}${s.slice(first.length)}`
      .replace(new RegExp(`\\s+(with|using|in|on|through)\\s+${named}['’]s\\b`, "gi"), " $1 its")
      .replace(new RegExp(`\\s+(?:with|using|in|on|through)\\s+${named}\\b`, "gi"), "")
      .replace(/\byour\b/gi, "their").replace(/\byou['’]re\b/gi, "they're").replace(/\byou\b/gi, "they");
  } else {
    s = s.replace(/\byou can\b/gi, "teams can").replace(/\byou['’]re\b/gi, "teams are")
      .replace(/^your\b/i, "Their").replace(/\byour\b/gi, "their").replace(/\byou\b/gi, "teams");
  }
  return FIRST_PERSON.test(s) ? "" : s;
}

const thirdPersonText = (text, name) => sentenceParts(text).map(sentence => thirdPerson(sentence, name)).filter(Boolean).join(" ");

// Mission statements ("…aims to enable great teaching") say what a vendor hopes for, not what the
// product does. Keep them only when nothing more concrete is available.
const isMissionSentence = text => /\b(?:aims?|strives?|mission|vision|dedicated|committed)\b/i.test(text || "");

// Join whole sentences up to the length cap. Truncating mid-sentence left descriptions trailing off
// in "…"; a shorter, complete description reads better than a longer clipped one.
function fitSentences(sentences, max) {
  const out = [];
  for (const sentence of sentences) {
    if (out.length && [...out, sentence].join(" ").length > max) continue;
    out.push(sentence);
  }
  return firstSentences(out.join(" "), max, out.length || 1);
}

function capabilityScore(text) {
  const lower = String(text || "").toLowerCase();
  let score = 0;
  if (/\b(?:can|lets? (?:users?|teams?)|allows? (?:users?|teams?) to|helps? (?:users?|teams?)?)\b/.test(lower)) score += 5;
  if (/\b(?:answer|analy[sz]e|brainstorm|build|code|compare|create|debug|draft|edit|explain|generate|organize|plan|research|search|summari[sz]e|translate|write)\w*\b/.test(lower)) score += 4;
  if (/\b(?:files?|images?|documents?|data|voice|speech|text|code|questions?|tasks?|workflows?)\b/.test(lower)) score += 2;
  return score;
}

// A page's meta description and its intro paragraph often say the same thing twice in slightly
// different words; the second copy adds nothing. Counts shared words against the shorter sentence.
function restates(a, b) {
  const filler = new Set(["the", "and", "for", "with", "which", "while", "that", "this", "its", "their", "from", "into", "can"]);
  const words = text => new Set((String(text).toLowerCase().match(/[a-z0-9]{3,}/g) || []).filter(w => !filler.has(w)));
  const [x, y] = [words(a), words(b)];
  const shorter = x.size <= y.size ? x : y, longer = shorter === x ? y : x;
  if (!shorter.size) return true;
  let shared = 0;
  for (const w of shorter) if (longer.has(w)) shared++;
  return shared / shorter.size >= 0.7;
}

// Turn reference prose into catalog copy: say what the product is, then what someone can do
// with it. Encyclopedia intros often put a launch date or market-impact sentence between those
// two useful facts; those sentences are intentionally left out rather than preserved as history.
function informativeDescription(text, name) {
  const raw = sentenceParts(text).filter(sentence => sentence.length >= 25);
  if (!raw.length) return firstSentences(thirdPersonText(text, name), 420, 3);
  const sentences = raw.map(sentence => thirdPerson(sentence, name)).filter(Boolean);
  if (!sentences.length) return "";
  const useful = sentences.filter(sentence => !isHistorySentence(sentence));
  const pool = useful.length ? useful : sentences;
  const normalizedName = String(name || "").toLowerCase().replace(/[^a-z0-9]/g, "");
  const definesProduct = sentence => {
    const lower = sentence.toLowerCase();
    const subject = lower.split(/\s+(?:is|are)\s+/)[0].replace(/[^a-z0-9]/g, "");
    return /\b(?:is|are) (?:an? |the )?[^.]{0,60}\b(?:app|application|assistant|chatbot|platform|service|software|suite|system|tool)\b/i.test(sentence)
      && (!normalizedName || subject.includes(normalizedName) || normalizedName.includes(subject));
  };
  const definition = pool.find(definesProduct);
  const ranked = pool.map((sentence, index) => ({ sentence, index, score: capabilityScore(sentence) - (isMissionSentence(sentence) ? 6 : 0) }))
    .filter(item => item.sentence !== definition)
    .sort((a, b) => b.score - a.score || a.index - b.index);
  const selected = definition ? [definition] : [];
  for (const item of ranked) {
    if (selected.length >= 3) break;
    // A restatement that says more takes the earlier sentence's place rather than being dropped.
    const twin = selected.findIndex(value => restates(value, item.sentence));
    if (twin < 0) selected.push(item.sentence);
    else if (item.sentence.length > selected[twin].length) selected[twin] = item.sentence;
  }
  return fitSentences(selected, 420);
}

// Every spelling of the app's name a sentence might use as its subject: the typed name, the
// canonical product name, and the typed name without a request decoration ("OBS Studio (Webhook
// Test)"). The leading word alone ("OBS" for "OBS Studio") only counts as a sentence subject —
// replacing "Google" everywhere would turn "sign in with Google" into nonsense.
function nameForms(...names) {
  const full = [], leading = [];
  for (let n of names) {
    n = String(n || "").replace(/\s*\([^)]*\)\s*$/, "").replace(/[®™]/g, "").trim();
    if (!n) continue;
    full.push(n);
    const first = n.split(/\s+/)[0];
    if (first !== n && first.length >= 3) leading.push(first);
  }
  const byLength = list => [...new Set(list)].sort((a, b) => b.length - a.length);
  return { full: byLength(full), subjects: byLength([...full, ...leading]) };
}

const escapeRe = text => String(text).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const capitalize = text => text.charAt(0).toUpperCase() + text.slice(1);

// A description that names the app explains the word with the word ("Slack is a Slack workspace…"),
// and the card already shows the name right above it. Say what the thing is instead: the opening
// sentence drops its subject ("A messaging platform for teams."), later sentences refer back with
// "it", and title leftovers ("Project management • Asana") lose the name. Product names that merely
// contain the app name ("Zoom Chat", "Slack Lists") are left alone — they name a feature.
function withoutAppName(text, ...names) {
  const { full, subjects } = nameForms(...names);
  if (!full.length) return String(text || "").trim();
  const subjectRe = new RegExp("^(?:The\\s+)?(?:" + subjects.map(escapeRe).join("|") + ")(?:\\s*\\([^)]*\\))?");
  const fullRe = "(?:" + full.map(escapeRe).join("|") + ")";
  return sentenceParts(text).map((sentence, index) => {
    let s = sentence
      .replace(new RegExp("^" + fullRe + "(?:\\s*[:•|·–—-])?\\s+(?=(?:A|An|The)\\s)|^" + fullRe + "\\s*[:•|·–—-]\\s+"), "")
      .replace(new RegExp("\\s*[•|·–—-]\\s*" + fullRe + "\\s*$"), "")
      .replace(new RegExp("\\s+[•|·]\\s+" + fullRe + "\\s+(?=[A-Z])"), ". ");
    const subject = s.match(subjectRe);
    if (subject) {
      const rest = s.slice(subject[0].length);
      let m;
      if ((m = rest.match(/^['’]s\s+/))) s = "Its " + rest.slice(m[0].length);
      else if ((m = rest.match(/^,?\s+(?:is|are)\s+/))) s = index === 0 ? capitalize(rest.slice(m[0].length)) : "It is " + rest.slice(m[0].length);
      else if ((m = rest.match(/^\s+(?:can|will|also|has|was)\b/))) s = "It" + rest;
      else if ((m = rest.match(/^\s+([a-z]+s)\b/))) s = index === 0 ? capitalize(rest.trimStart()) : "It" + rest;
    }
    s = s.replace(new RegExp("\\b" + fullRe + "['’]s\\b", "g"), "its")
      .replace(new RegExp("\\b" + fullRe + "\\b(?!\\s+[A-Z0-9]|[.\\-]\\w)", "g"), "it");
    return capitalize(s.trim());
  }).filter(Boolean).join(" ");
}

// Nouns that say what kind of thing an app is. A TL;DR built around one ("AI work platform for
// managing projects") answers "what is this for?" faster than a capability list does.
const KIND_NOUN = /\b(?:platform|software|app|application|tools?|service|suite|workspace|assistant|chatbot|manager|system|solution|canvas|editor|browser|client|hub|network|marketplace|engine|database|framework|messenger|portal|program|vault|whiteboard|crm|erp|lms)s?\b/i;
const KIND_WITH_PURPOSE = new RegExp(KIND_NOUN.source + "\\s+(?:for|to|that|where|which|built|designed|used)\\b", "i");
const LEADS_WITH_KIND = new RegExp("^(?:an?\\s+)?(?:[\\w&,'’-]+\\s+){0,3}?" + KIND_NOUN.source, "i");

// Marketing words that sound like a description but name no task, object or audience ("connects
// data to drive insight and action"). A TL;DR built from them tells a reader nothing.
const VAGUE_WORDS = /\b(?:insights?|actions?|actionable|efficien\w*|productiv\w*|outcomes?|impact|value|innovat\w*|seamless\w*|empower\w*|unlock\w*|transform\w*|next[- ]gen\w*|cutting[- ]edge|world[- ]class|best[- ]in[- ]class|synerg\w*|drives?|driving|elevat\w*|reimagin\w*|supercharg\w*)\b/gi;

// Shorten a TL;DR without trailing off. A closing list keeps its leading items ("managing projects,
// automating workflows, and connecting teams" -> "managing projects and automating workflows");
// anything else is cut at a clause boundary.
function shortenSentence(text, max) {
  text = String(text || "").trim().replace(/[.!?…]+$/, "");
  if (text.length + 1 <= max) return text + ".";
  const list = text.match(/^(.*?\S),\s+(.+),?\s+(?:and|or|&)\s+[^,]+$/);
  if (list) {
    // Every item before the final "and …" one; the final item is the first to go.
    const items = (list[1].split(/,\s+/).slice(-1)[0] + ", " + list[2].replace(/,$/, "")).split(/,\s+/);
    const head = list[1].slice(0, list[1].lastIndexOf(items[0]));
    for (let keep = items.length; keep >= 2; keep--) {
      const kept = items.slice(0, keep);
      const out = head + kept.slice(0, -1).join(", ") + (keep > 2 ? "," : "") + " and " + kept[keep - 1];
      if (out.length + 1 <= max) return out + ".";
    }
  }
  const fit = clauseFit(text + ".", max);
  if (!fit.endsWith("…")) return fit;
  // Last resort: the longest prefix that ends at a comma, colon or semicolon — still a whole phrase.
  const commas = [...text.matchAll(/[,:;]\s+/g)].map(m => m.index).filter(i => i >= 30 && i < max);
  return commas.length ? text.slice(0, commas.pop()) + "." : fit;
}

// The directory card's TL;DR: one complete sentence saying what kind of app this is and what it is
// for, without the app's name (the card already shows it). Candidates are whole sentences plus
// their dash/colon halves, since vendor copy often hides the definition there ("Boost productivity
// with Slack — the AI work platform for managing projects").
function homepageBlurb(description, name, appName) {
  const candidates = sentenceParts(description)
    .map(sentence => thirdPerson(sentence, name))
    .filter(sentence => sentence && !isHistorySentence(sentence))
    .map(sentence => withoutAppName(sentence, name, appName))
    .flatMap(sentence => {
      const pieces = sentence.split(/\s+[—–]\s+|\s+-\s+|:\s+|\s+[•|·]\s+/).map(piece => piece.trim());
      return pieces.length > 1 ? [sentence, ...pieces.map(piece => withoutAppName(piece, name, appName))] : [sentence];
    })
    .map(text => capitalize(text.replace(/^(?:the|including)\s+/i, "").replace(/^(?:(an?|the)\s+)?(?:all-)?new\s+/i, (_, article) => article ? article + " " : "").replace(/[\s,;:.!?…]+$/, "").trim()))
    .filter(text => text.split(/\s+/).length >= 4 && !/^(?:and|but|or|so|with|it)\b/i.test(text));
  const score = text => {
    let points = capabilityScore(text) + descriptionScore(text, name);
    if (KIND_NOUN.test(text.slice(0, 70))) points += 8;
    if (KIND_WITH_PURPOSE.test(text)) points += 5;
    if (LEADS_WITH_KIND.test(text)) points += 8;
    if (/\s[—–•|·]\s|:\s/.test(text)) points -= 6; // its halves are candidates too, and read cleaner alone
    if (/^Helps\b/.test(text)) points += 1;
    if (/\b(?:can now|now (?:available|supports?|with)|introducing|announc\w*|just launched)\b/i.test(text)) points -= 12; // a news banner, not the product
    if (isMissionSentence(text)) points -= 8;
    // Says how it feels, not what it does. Counted on the shortened text, which is what the card shows.
    points -= 3 * (shortenSentence(text, 100).match(VAGUE_WORDS) || []).length;
    if (/^It\b/.test(text)) points -= 3;
    if (text.length > 140) points -= 4;
    if (text.length < 30) points -= 4;
    return points;
  };
  const best = candidates.map((text, index) => ({ text, index, points: score(text) }))
    .sort((a, b) => b.points - a.points || a.index - b.index)[0];
  if (!best) return "";
  const blurb = best.text.replace(/\bfree and open[ -]source\b/i, "free, open-source");
  return shortenSentence(capitalize(blurb), 100);
}

// Shorten a long sentence at a clause boundary ("…teachers, providing…", "…so they can…") instead
// of cutting mid-phrase and adding "…". Falls back to the word cut only when no clause fits.
function clauseFit(text, max) {
  text = String(text || "").trim();
  if (text.length <= max) return text;
  const boundary = /,\s+(?=(?:\w+ing|so|which|that|while|but|with|including)\b)|\s+(?=(?:so that|so|by|while|which|through)\s)|\s+[—–]\s+|;\s+/g;
  let cut = 0;
  for (const match of text.matchAll(boundary)) {
    if (match.index > max - 1) break;
    if (match.index >= 30) cut = match.index;
  }
  if (!cut) return firstSentences(text, max, 1);
  return text.slice(0, cut).replace(/[,;:\s]+$/, "") + ".";
}

function detailedDescription(primary, html, name) {
  const seed = firstSentences(primary, 900, 8);
  const paragraphs = (html.match(/<p\b[^>]*>[\s\S]*?<\/p>/gi) || [])
    .map(visibleText)
    .map(text => fitSentences(sentenceParts(thirdPersonText(text, name)).slice(0, 2), 320))
    .filter(text => text.length >= 45 && descriptionScore(text, name) >= 2)
    .sort((a, b) => descriptionScore(b, name) - descriptionScore(a, name));

  const selected = seed ? [seed] : [];
  for (const candidate of paragraphs) {
    const normalized = candidate.toLowerCase();
    const duplicate = selected.some(value => {
      const existing = value.toLowerCase();
      return existing.includes(normalized) || normalized.includes(existing);
    });
    if (!duplicate) selected.push(candidate);
    if (selected.length >= 2) break;
  }
  return informativeDescription(selected.join(" "), name);
}

// Sentences anywhere on the page that say what the app is ("Tes360 is a connected platform that
// brings together the systems schools already use"). Meta descriptions are often slogans, while an
// FAQ answer or intro paragraph further down states the plain definition the catalog needs.
function pageDefinitions(html, ...names) {
  const { subjects } = nameForms(...names);
  if (!subjects.length) return [];
  const opener = new RegExp("^(?:The\\s+)?(?:" + subjects.map(escapeRe).join("|") + ")\\s+(?:is|are)\\s+(?!not\\b)(?:an?|the)\\s+[^.]{0,60}?" + KIND_NOUN.source, "i");
  const blocks = (html.match(/<(p|li|dd)\b[^>]*>[\s\S]*?<\/\1>/gi) || []).map(visibleText);
  const found = [];
  for (const sentence of blocks.flatMap(sentenceParts)) {
    const clean = sentence.trim();
    if (clean.length >= 40 && opener.test(clean) && !found.includes(clean)) found.push(clean);
  }
  return found;
}

// The detailed description and the card's TL;DR, read from one page's metadata and paragraphs.
function pageCopy(html, name, appName) {
  const titleMatch = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  const title = titleMatch ? decodeEntities(titleMatch[1].replace(/\s+/g, " ")) : "";
  const metaDescriptions = [
    metaContent(html, "name", "description"),
    metaContent(html, "property", "og:description"),
    metaContent(html, "name", "twitter:description"),
    titleDescription(title, name)
  ].map(text => thirdPersonText(text, name)).filter(Boolean);
  const descriptionSource = metaDescriptions.sort((a, b) => descriptionScore(b, name) - descriptionScore(a, name))[0] || "";
  const definitions = pageDefinitions(html, name, appName);
  const description = detailedDescription([definitions[0], descriptionSource].filter(Boolean).join(" "), html, name);
  // The meta description is written as a summary, so it is the blurb's first source. When all it
  // offers is a mission statement ("Dedicated to supporting the world's teachers"), the fuller
  // description usually has a sentence that says what the product actually is.
  let homepageDescription = homepageBlurb([...definitions, descriptionSource, description].filter(Boolean).join(" ") || title.split(/\s[|\-–—:]\s/).slice(1).join(" "), name, appName);
  if (!homepageDescription || isMissionSentence(homepageDescription)) homepageDescription = homepageBlurb(description, name, appName) || homepageDescription;
  return { description, homepageDescription };
}

async function scrapeSite(rawUrl, name) {
  let raw = (rawUrl || "").toString().trim();
  if (!raw) throw new Error("url is required");
  if (!/^https?:\/\//i.test(raw)) raw = "https://" + raw;
  const url = new URL(raw); // throws on an invalid URL

  const r = await fetchWithTimeout(url.href, {
    redirect: "follow",
    headers: { "User-Agent": UA, "Accept": "text/html,*/*" }
  });
  if (!r.ok) throw new Error("site returned " + r.status);
  const html = await r.text();
  // Relative metadata belongs to the final response URL. This matters for the common case
  // where a bare domain or product deep-link redirects to a canonical www/app page.
  const pageUrl = r.url || url.href;

  const titleMatch = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  const title = titleMatch ? decodeEntities(titleMatch[1].replace(/\s+/g, " ")) : "";

  const siteName = metaContent(html, "property", "og:site_name") || metaContent(html, "name", "application-name") || title.split(/\s[|\-–—:]\s/)[0].trim();
  const vendor = cleanVendor(siteName, name);
  const knownProduct = knownProductIdentity(pageUrl, name);
  const appUrl = (knownProduct && knownProduct.appUrl) || selectProductUrl(html, pageUrl, name, vendor);
  let appName = (knownProduct && knownProduct.appName) || "";
  // The matched product page, when generation began on the vendor homepage. null means there is
  // no separate product page (or it couldn't be read) and the homepage is all there is.
  let productHtml = null;
  if (appUrl) {
    // Read the product page for its official title and for the description: a homepage's metadata
    // describes the company ("Tes is dedicated to supporting the world's teachers"), not the app
    // being catalogued (Tes360). Known products bring their own copy, so they skip the fetch.
    // Failure is non-fatal: the confidently matched product URL is still more useful than the
    // homepage, while the admin's typed name remains untouched.
    if (!knownProduct && new URL(appUrl).href !== new URL(pageUrl).href) {
      try {
        const productResponse = await fetchWithTimeout(appUrl, {
          redirect: "follow",
          headers: { "User-Agent": UA, "Accept": "text/html,*/*" }
        });
        if (productResponse.ok) productHtml = await productResponse.text();
      } catch (e) { /* keep the homepage HTML fallback */ }
    }
    if (!appName) appName = selectCanonicalAppName(productHtml || html, name);
  }
  // Weak publisher metadata falls back to the typed app name. Once the product page gives us a
  // canonical "Vendor Product" name, recover the publisher prefix; otherwise the domain is a safer
  // vendor fallback than repeating the product name ("creative cloud").
  let canonicalVendor = (knownProduct && knownProduct.vendor) || vendor;
  if (String(vendor).trim().toLowerCase() === String(name).trim().toLowerCase()) {
    const suffix = String(name).trim();
    const prefix = appName && appName.toLowerCase().endsWith(suffix.toLowerCase())
      ? appName.slice(0, appName.length - suffix.length).trim() : "";
    const hostLabel = new URL(pageUrl).hostname.replace(/^www\./, "").split(".")[0];
    canonicalVendor = prefix || (hostLabel ? hostLabel.charAt(0).toUpperCase() + hostLabel.slice(1) : vendor);
  }
  // The app's own page describes the app; the vendor homepage is the fallback when it says nothing.
  const productCopy = productHtml ? pageCopy(productHtml, name, appName) : null;
  const { description, homepageDescription } = productCopy && productCopy.description
    ? productCopy : pageCopy(html, name, appName);

  const icon = selectIconUrl(html, pageUrl);

  // Product classification should not be driven by hidden scripts, navigation, or a footer
  // mentioning unrelated products. Category and AI posture use focused metadata; subscription
  // gets the wider visible page because pricing language often lives outside the description.
  const headings = (html.match(/<h[12]\b[^>]*>[\s\S]*?<\/h[12]>/gi) || []).slice(0, 8).join(" ");
  const focused = `${title} ${description} ${visibleText(headings)}`.toLowerCase();
  const pageText = visibleText(html).toLowerCase();
  const category = guessCategory(focused, name, url.href);

  return {
    vendor: canonicalVendor,
    appName,
    appUrl,
    vendorContact: (knownProduct && knownProduct.vendorContact) || selectVendorContact(html, pageUrl),
    // The vendor's main site. Whatever deep link was pasted ("/pricing", "/app/login"), the
    // origin is the part that identifies the company.
    vendorUrl: new URL(pageUrl).origin,
    description,
    // The card's TL;DR on the directory homepage: one short sentence saying what the app is for.
    homepageDescription,
    subscriptionModel: guessSubscription(pageText),
    category,
    iconUrl: icon
  };
}

// ---- Step 2: search the internet to fill remaining blanks --------------------

// DuckDuckGo Instant Answer API — keyless. Good for well-known apps; often has a
// vendor/developer in its Infobox.
async function ddgLookup(query) {
  const u = `https://api.duckduckgo.com/?q=${encodeURIComponent(query)}&format=json&no_html=1&skip_disambig=1`;
  const r = await fetchWithTimeout(u, { headers: { "User-Agent": UA } });
  if (!r.ok) return {};
  const j = await r.json();
  const description = informativeDescription(firstSentences(j.AbstractText || j.Abstract || "", 1200, 8), query);
  let vendor = "";
  const box = j.Infobox && j.Infobox.content;
  if (Array.isArray(box)) {
    const hit = box.find(c => /developer|company|author|owner|manufacturer|publisher/i.test(c.label || ""));
    if (hit) vendor = (Array.isArray(hit.value) ? hit.value.join(", ") : (hit.value || "")).toString().trim();
  }
  return { description, vendor };
}

// Wikipedia — search for the best-matching article, then take its intro extract.
async function wikiLookup(query) {
  const searchUrl = `https://en.wikipedia.org/w/api.php?action=query&list=search&srsearch=${encodeURIComponent(query)}&srlimit=1&format=json`;
  const s = await fetchWithTimeout(searchUrl, { headers: { "User-Agent": UA } });
  if (!s.ok) return {};
  const sj = await s.json();
  const hit = sj.query && sj.query.search && sj.query.search[0];
  if (!hit) return {};
  const extractUrl = `https://en.wikipedia.org/w/api.php?action=query&prop=extracts&exintro=1&explaintext=1&redirects=1&titles=${encodeURIComponent(hit.title)}&format=json`;
  const e = await fetchWithTimeout(extractUrl, { headers: { "User-Agent": UA } });
  if (!e.ok) return {};
  const ej = await e.json();
  const pages = (ej.query && ej.query.pages) || {};
  const page = Object.values(pages)[0];
  return { description: informativeDescription(firstSentences(page && page.extract, 1200, 8), query) };
}

async function searchInternet(query) {
  const out = { vendor: "", description: "" };
  if (!query) return out;
  // Compare both sources instead of accepting the first non-empty sentence. Instant-answer
  // abstracts sometimes describe the company founding date, while an encyclopedia intro's next
  // sentence explains the product (and vice versa).
  const [ddgResult, wikiResult] = await Promise.allSettled([ddgLookup(query), wikiLookup(query)]);
  const ddg = ddgResult.status === "fulfilled" ? ddgResult.value : {};
  const wiki = wikiResult.status === "fulfilled" ? wikiResult.value : {};
  const descriptions = [ddg.description, wiki.description].filter(Boolean);
  out.description = descriptions.sort((a, b) => descriptionScore(b, query) - descriptionScore(a, query))[0] || "";
  out.vendor = ddg.vendor || "";
  return out;
}

// ---- Orchestrator ------------------------------------------------------------

async function scrapeAndEnrich(url, name) {
  let base = { vendor: "", appName: "", appUrl: "", vendorUrl: "", vendorContact: "", description: "", homepageDescription: "", subscriptionModel: "", category: "", iconUrl: "" };
  let siteError;
  try {
    base = await scrapeSite(url, name);
  } catch (e) {
    siteError = e.message || String(e); // site unreachable / blocked — fall through to internet search
  }

  // Empty metadata and slogan-like copy both get a second opinion. Only replace site text when
  // the public-reference description scores better, so good first-party copy stays authoritative.
  let descriptionReplaced = false;
  if (weakDescription(base.description, name) || !base.vendor || !base.category) {
    const web = await searchInternet(name || base.vendor || "");
    if (web.description && descriptionScore(web.description, name) > descriptionScore(base.description, name)) {
      base.description = web.description;
      descriptionReplaced = true;
    }
    if (!base.vendor && web.vendor) base.vendor = web.vendor;
  }

  // Re-run description-derived fields after fallback. Unlike pricing, these should reflect the
  // selected product description instead of unrelated copy elsewhere on the page.
  if (base.description) {
    const text = base.description.toLowerCase();
    if (!base.category || descriptionReplaced) base.category = guessCategory(text, name, url);
    if (!base.homepageDescription || descriptionReplaced) base.homepageDescription = homepageBlurb(base.description, name, base.appName);
    base.description = informativeDescription(base.description, name);
  }

  // Derive both URL-shaped fields from the URL itself when the fetch never got far enough.
  if ((!base.iconUrl || !base.vendorUrl) && url) {
    try {
      const u = new URL(/^https?:\/\//i.test(url) ? url : "https://" + url);
      if (!base.iconUrl) base.iconUrl = u.origin + "/favicon.ico";
      if (!base.vendorUrl) base.vendorUrl = u.origin;
    } catch (e) { /* ignore */ }
  }

  // Apply an official cross-domain product identity after the fallback path too. This is important
  // for vendors that reject the scraper (OpenAI currently returns 403): the fallback can still
  // describe ChatGPT accurately, but it has no page HTML from which to discover chatgpt.com.
  const knownProduct = knownProductIdentity(url, name);
  if (knownProduct) Object.assign(base, knownProduct);
  if (!base.vendorContact) base.vendorContact = await discoverVendorContact(base.vendorUrl || url);

  // Last resort for the two taxonomy fields. Both dropdowns carry an explicit "Unknown"-shaped
  // option precisely so an unclassifiable app can be saved honestly instead of half-filled.
  if (!base.subscriptionModel) base.subscriptionModel = "Unknown";
  if (!base.vendor && name) base.vendor = name;

  // Catalog copy never defines the app with its own name (see withoutAppName).
  base.description = withoutAppName(base.description, name, base.appName);
  base.homepageDescription = withoutAppName(base.homepageDescription, name, base.appName);

  if (siteError) base.siteError = siteError; // surfaced for logging/UX, not required
  return base;
}

module.exports = {
  scrapeAndEnrich, scrapeSite, searchInternet, guessCategory, guessSubscription,
  selectIconUrl, selectProductUrl, selectCanonicalAppName, knownProductIdentity, selectVendorContact, discoverVendorContact, firstSentences, homepageBlurb, withoutAppName, detailedDescription, informativeDescription, descriptionScore, SUBSCRIPTION_MODELS, CATEGORY_KEYWORDS,
  // Shared with pricing-core.js so both scrapers fetch and parse pages the same way.
  fetchWithTimeout, decodeEntities, tagAttribute, UA
};
