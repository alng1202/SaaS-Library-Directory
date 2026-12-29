/**
 * SaaS Directory (demo) — bulk import of an app list, as a background job.
 * -------------------------------------------------------------------------------------------
 * An admin pastes or uploads a list of apps (names, optionally with a website). For each one the
 * job finds the vendor's site, generates the description, category, vendor and icon with the same
 * scraper the Add app form's "Generate" button uses, and adds it to the directory. When every app
 * is in, apps that share a vendor are grouped into that vendor's folder.
 *
 * The browser polls the job for progress and an estimated time left. One import runs at a time,
 * and an import can be cancelled while running or undone afterwards (its apps removed, folders
 * put back), so an admin can try a list just to see how the directory would look.
 *
 * Jobs live in memory: a server restart forgets them (the apps they added stay).
 */
const crypto = require("crypto");
const { scrapeAndEnrich, searchInternet, informativeDescription, guessCategory,
  fetchWithTimeout, UA } = require("../scrape/scrape-core");
const { listRecords, createRecord, updateRecord, deleteRecord } = require("../apps/apps-core");
const folders = require("../folders/folders-core");
const categories = require("../categories/categories-core");
const { logActivity, ACTIONS, AREAS } = require("../activity/activity-core");

const MAX_ITEMS = 200;
const CONCURRENCY = 2;           // apps read at the same time (more trips public-lookup rate limits)
const PER_APP_TIMEOUT_MS = 60000;
const FIRST_GUESS_MS = 8000;     // per app, before any has finished and real timings exist

const jobs = new Map();          // id → job
let running = null;              // id of the job in progress

class ImportError extends Error {
  constructor(message, status = 400) { super(message); this.status = status; }
}

// ── Parsing the list ────────────────────────────────────────────────────────

const URLISH = /^(https?:\/\/)?([a-z0-9-]+\.)+[a-z]{2,}(\/\S*)?$/i;

/**
 * One app per line. Accepted shapes: "Figma", "Figma, figma.com", "Figma<TAB>https://figma.com",
 * "Figma - figma.com", or just "figma.com". A CSV header row (name,url / app,website) is skipped.
 */
function parseList(text) {
  const items = [], seen = new Set();
  String(text || "").split(/\r?\n/).forEach((raw, i) => {
    const line = raw.trim();
    if (!line || line.startsWith("#")) return;
    const cells = line.split(/\t|,|\s+[-–]\s+/).map(s => s.trim().replace(/^"|"$/g, "")).filter(Boolean);
    if (i === 0 && /^(app|name|app name|application)$/i.test(cells[0] || "")) return;
    let name = "", url = "";
    for (const c of cells) {
      if (!url && URLISH.test(c) && !/\s/.test(c)) url = c;
      else if (!name) name = c;
    }
    if (!name && url) name = nameFromUrl(url);
    if (!name) return;
    const key = name.toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    items.push({ name: name.slice(0, 100), url });
  });
  return items;
}

function nameFromUrl(url) {
  try {
    const host = new URL(/^https?:\/\//i.test(url) ? url : "https://" + url).hostname.replace(/^www\./, "");
    const word = host.split(".").slice(-2, -1)[0] || host;
    return word.charAt(0).toUpperCase() + word.slice(1);
  } catch (e) { return ""; }
}

// ── Finding a site for a name ───────────────────────────────────────────────

/** The vendor's website for an app name: DuckDuckGo's answer if it has one, else name.com. */
async function findWebsite(name) {
  try {
    const r = await fetchWithTimeout(`https://api.duckduckgo.com/?q=${encodeURIComponent(name + " software")}&format=json&no_html=1&skip_disambig=1`,
      { headers: { "User-Agent": UA } });
    if (r.ok) {
      const j = await r.json();
      const official = (j.Results || []).map(x => x.FirstURL).find(Boolean);
      if (official) return official;
      const box = j.Infobox && Array.isArray(j.Infobox.content) ? j.Infobox.content : [];
      const site = box.find(c => /website/i.test(c.label || "") && typeof c.value === "string");
      if (site) return /^https?:/i.test(site.value) ? site.value : "https://" + site.value;
    }
  } catch (e) { /* fall through to the guess */ }
  return `https://${name.toLowerCase().replace(/[^a-z0-9]+/g, "")}.com`;
}

// ── Vendor grouping ─────────────────────────────────────────────────────────

const SUFFIX = /\b(inc|incorporated|llc|ltd|limited|corp|corporation|co|company|plc|gmbh|ag|sa|bv|pty|technologies|technology|software|holdings)\b\.?/gi;
const vendorKey = v => String(v || "").toLowerCase().replace(/[.,]/g, " ").replace(SUFFIX, " ").replace(/[^a-z0-9]+/g, "");
const vendorLabel = v => String(v || "").replace(/,/g, " ").replace(SUFFIX, " ").replace(/\s+/g, " ").trim();

/**
 * Put apps that share a vendor into that vendor's folder, as the directory shows a vendor with
 * 2+ apps. Covers the imported apps and existing apps of the same vendor that aren't in a folder
 * yet. Records what it changed so undo can put it back.
 */
async function groupVendors(job) {
  const apps = await listRecords({ fresh: true });
  const imported = new Set(job.added.map(a => a.id));
  const byVendor = new Map();
  for (const a of apps) {
    const f = a.fields || {};
    const key = vendorKey(f.Vendor);
    if (!key) continue;
    if (!byVendor.has(key)) byVendor.set(key, []);
    byVendor.get(key).push(a);
  }
  const existingFolders = await folders.listFolders();
  const folderByKey = new Map(existingFolders.map(r => [vendorKey(folders.nameOf(r)), folders.nameOf(r)]));

  for (const [key, members] of byVendor) {
    if (members.length < 2 || !members.some(a => imported.has(a.id))) continue;
    let name = folderByKey.get(key);
    if (!name) {
      const vendor = members.find(a => imported.has(a.id)).fields.Vendor;
      name = vendorLabel(vendor) || vendor;
      try {
        const rec = await folders.createFolder({ name });
        job.createdFolders.push({ id: rec.id, name });
        folderByKey.set(key, name);
      } catch (e) {
        // A folder of that name exists under a different spelling of the vendor: use it.
        const hit = existingFolders.find(r => folders.nameOf(r).toLowerCase() === name.toLowerCase());
        if (!hit) { job.warnings.push(`Couldn't make a folder for ${name}: ${e.message}`); continue; }
        name = folders.nameOf(hit);
      }
    }
    for (const a of members) {
      const current = String((a.fields || {}).Folder || "").trim();
      if (current) continue;   // already filed somewhere: leave the admin's choice alone
      await updateRecord(a.id, { Folder: name });
      if (imported.has(a.id)) { const row = job.added.find(x => x.id === a.id); if (row) row.folder = name; }
      else job.movedExisting.push({ id: a.id, name: a.fields["App Name"], folder: name });
    }
    job.groups.push({ folder: name, apps: members.map(a => a.fields["App Name"]) });
  }
}

// ── The job ─────────────────────────────────────────────────────────────────

const withTimeout = (p, ms, what) => Promise.race([p, new Promise((_, rej) => setTimeout(() => rej(new Error(`${what} took longer than ${ms / 1000}s`)), ms))]);

function view(job) {
  const now = Date.now();
  const finished = job.added.length + job.failed.length + job.skipped.length;
  const elapsed = (job.finishedAt || now) - job.startedAt;
  // Time left: the pace so far (apps per ms, with CONCURRENCY at once) over what's left, plus a
  // little for the grouping step. Before the first app finishes there's no pace yet, so a guess.
  const remaining = Math.max(0, job.total - finished);
  const processed = job.added.length + job.failed.length;
  let etaMs = null;
  if (job.status === "running") {
    const perApp = processed ? (now - job.startedAt) / processed : FIRST_GUESS_MS / CONCURRENCY;
    etaMs = Math.round(remaining * perApp + 1500);
  } else if (job.status === "grouping") etaMs = 1500;
  return {
    id: job.id, status: job.status, total: job.total, finished, current: [...job.current],
    added: job.added, skipped: job.skipped, failed: job.failed, groups: job.groups,
    movedExisting: job.movedExisting, createdFolders: job.createdFolders.map(f => f.name), warnings: job.warnings,
    approved: job.approved, startedAt: new Date(job.startedAt).toISOString(), elapsedMs: elapsed, etaMs,
    undone: job.undone, by: job.by
  };
}

// A vendor "name" that is really the title of an error or bot-check page.
const BLOCK_PAGE = /unsupported browser|access denied|just a moment|attention required|forbidden|not found|captcha|are you a robot|page unavailable|^error\b|sign ?in|log ?in/i;
// "…developed by Atlassian." / "…offered by Microsoft." in a public description.
const MAKER = /\b(?:developed|offered|owned|made|created|published|built|maintained|operated|provided) by ([A-Z][A-Za-z0-9&.'\- ]{1,40}?)(?=[,.;:)]| as | and | in | for | since |$)/;
const FROM_MAKER = /\b(?:software|service|app|application|platform|product|suite|tool|system) (?:\w+ ){0,3}from ([A-Z][A-Za-z0-9&.'\-]+(?: [A-Z][A-Za-z0-9&.'\-]+)?)/;
const makerIn = text => { const t = String(text || ""); const m = MAKER.exec(t) || FROM_MAKER.exec(t); return m ? m[1].trim() : ""; };
// Copy that says the same thing twice ("helps secure cloud storage … it helps secure cloud storage").
const repeats = text => { const w = String(text || "").toLowerCase().match(/[a-z0-9]+/g) || []; const seen = new Set(); for (let i = 0; i + 3 < w.length; i++) { const k = w.slice(i, i + 4).join(" "); if (seen.has(k)) return true; seen.add(k); } return false; };
const pause = ms => new Promise(r => setTimeout(r, ms));
const SOFTWAREISH = /\b(software|app|application|platform|service|tool|online|cloud|saas|web-based|email|messaging|collaboration|developed by|company)\b/i;
const domainLabel = url => { try { const h = new URL(/^https?:\/\//i.test(url) ? url : "https://" + url).hostname.replace(/^www\./, ""); const w = h.split(".").slice(-2, -1)[0] || h; return w.charAt(0).toUpperCase() + w.slice(1); } catch (e) { return ""; } };

/**
 * The scraper drops an app's own name from catalog copy, which mangles a multi-word product name:
 * "Microsoft Teams is…" comes back "Microsoft it is…". Put the name back in that one shape.
 */
function unmangle(text, name) {
  return String(text || "")
    // Two lines of site copy run together once the name is dropped: "…and more it helps share…"
    .replace(/([a-z0-9)])\s+it (helps|lets|makes|gives|brings|turns|keeps)\b/g, "$1. It $2").replace(/(^|[.!?]\s+)([A-Z][\w&.-]*) it (is|was|has|offers|provides)\b/g, (m, lead, word, verb) => `${lead}${word} ${name} ${verb}`);
}
/** First sentence or so of a description, for the one-line card text. */
const blurb = text => {
  const first = (String(text || "").match(/^.*?[.!?](?=\s|$)/) || [String(text || "")])[0].trim();
  return first.length > 150 ? first.slice(0, 147).replace(/\s+\S*$/, "") + "…" : first;
};

/**
 * scrapeAndEnrich plus what a list import needs on top of the Add app form, where an admin checks
 * every field by eye: a second site to try when the first can't be read, block pages not taken for
 * the vendor, and the real maker looked up when the site only gives the product's own name
 * (Trello → Atlassian, Outlook → Microsoft), so vendor grouping has something to group on.
 */
async function enrich(item) {
  const guess = `https://${item.name.toLowerCase().replace(/[^a-z0-9]+/g, "")}.com`;
  let url = item.url || await findWebsite(item.name);
  let s = await scrapeAndEnrich(url, item.name);
  if (s.siteError && !item.url && url !== guess) {
    const second = await scrapeAndEnrich(guess, item.name);
    if (!second.siteError) { s = second; url = guess; }
  }
  const blocked = !!s.siteError || BLOCK_PAGE.test(s.vendor || "") || BLOCK_PAGE.test(s.appName || "");
  if (BLOCK_PAGE.test(s.vendor || "")) s.vendor = "";

  const sameAsName = v => vendorKey(v) === vendorKey(item.name);
  // A site title taken for the vendor ("AI Innovation Workspace") shares nothing with the
  // product's name or domain; a real vendor name nearly always does, or is short.
  const site = vendorKey(domainLabel(url));
  const unrelated = v => { const k = vendorKey(v); return String(v).trim().split(/\s+/).length >= 3 && !(site && (k.includes(site) || site.includes(k))) && !k.includes(vendorKey(item.name)); };
  // A readable site whose title isn't a company name: the domain names the vendor better than a
  // public lookup, which may describe some other product with the same name (Miro).
  if (!blocked && s.vendor && unrelated(s.vendor)) s.vendor = domainLabel(url) || item.name;
  const needMaker = !s.vendor || sameAsName(s.vendor) || blocked;
  // Site copy that doesn't read as software is likely about something else with the same name.
  const offTopic = !s.description || !SOFTWAREISH.test(s.description) || repeats(s.description);
  if (needMaker || offTopic) {
    const ask = async q => { let w = await searchInternet(q).catch(() => ({})); if (!w.description) { await pause(1500); w = await searchInternet(q).catch(() => ({})); } return w; };
    // A public answer only counts when it is about software, not the word ("teams", "miro").
    const usable = w => w.description && !/may refer to/i.test(w.description) && SOFTWAREISH.test(w.description);
    let web = await ask(item.name);
    if (!usable(web)) web = await ask(`${item.name} software`);
    const webText = usable(web) ? web.description : "";
    const maker = makerIn(s.description) || makerIn(webText) || (webText && web.vendor && !/,/.test(web.vendor) ? web.vendor : "");
    if (needMaker) s.vendor = maker || s.vendor || domainLabel(url) || item.name;
    // The site's own copy wins, unless the site couldn't be read or said nothing. Public text is
    // kept as written: the scraper's name-stripping mangles names like "Outlook.com".
    if (webText && (blocked || offTopic)) {
      s.description = informativeDescription(webText, "");
      s.homepageDescription = "";
      s.category = guessCategory(webText.toLowerCase(), item.name, url) || s.category;
    }
  }
  if (repeats(s.homepageDescription)) s.homepageDescription = "";
  s.description = unmangle(s.description, item.name);
  s.homepageDescription = unmangle(s.homepageDescription, item.name) || blurb(s.description);
  // "Clickup" from the domain, "Calendly.com" from a lookup: the list's own spelling reads better.
  s.vendor = String(s.vendor || "").replace(/\.(com|io|co|ai|app|so)$/i, "");
  if (vendorKey(s.vendor) === vendorKey(item.name)) s.vendor = item.name;
  s.usedUrl = url;
  return s;
}

async function importOne(job, item, knownCategories) {
  job.current.add(item.name);
  try {
    const s = await withTimeout(enrich(item), PER_APP_TIMEOUT_MS, `Reading ${item.name}`);
    const url = s.usedUrl;
    if (job.status === "cancelled") return;
    const name = item.name;
    let category = s.category || "";
    if (category && !knownCategories.has(category.toLowerCase())) {
      try { await categories.createCategory({ name: category }); knownCategories.add(category.toLowerCase()); }
      catch (e) { if (!/exists|already/i.test(e.message)) category = ""; else knownCategories.add(category.toLowerCase()); }
    }
    const fields = {
      "App Name": name,
      "Vendor": s.vendor || name,
      "App Description": s.description || "",
      "Homepage App Description": s.homepageDescription || "",
      "Subscription Model": s.subscriptionModel || "Unknown",
      "Category": category || null,
      "App URL": s.appUrl || url,
      "Vendor URL": s.vendorUrl || url,
      "Icon URL": s.iconUrl || "",
      "Vendor Contact Info": s.vendorContact || "",
      "Approved": job.approved
    };
    const created = await createRecord(fields);
    job.added.push({ id: created.id, name, vendor: fields.Vendor, category: fields.Category || "", url: fields["App URL"],
      description: fields["Homepage App Description"] || fields["App Description"], folder: "", note: !fields["App Description"] ? "No description found; add one with Edit app" : s.siteError ? "Site unreachable; described from public sources" : "" });
    await logActivity({ action: ACTIONS.APP_ADDED, area: AREAS.DIRECTORY, recordId: created.id, item: name,
      actorEmail: job.by.email, actorName: job.by.name, details: `Added by bulk import ${job.id}\nVendor: ${fields.Vendor}\nCategory: ${fields.Category || "—"}` }).catch(() => {});
  } catch (e) {
    job.failed.push({ name: item.name, error: String(e.message || e) });
  } finally {
    job.current.delete(item.name);
  }
}

async function run(job, items) {
  try {
    const known = new Set((await categories.listCategories()).map(r => categories.nameOf(r).toLowerCase()));
    const queue = [...items];
    const worker = async () => {
      while (queue.length && job.status === "running") await importOne(job, queue.shift(), known);
    };
    await Promise.all(Array.from({ length: CONCURRENCY }, worker));
    if (job.status === "cancelled") {
      queue.forEach(it => job.skipped.push({ name: it.name, reason: "Cancelled" }));
    } else {
      job.status = "grouping";
      await groupVendors(job);
      job.status = "done";
    }
  } catch (e) {
    job.status = "failed";
    job.warnings.push(String(e.message || e));
  } finally {
    job.finishedAt = Date.now();
    if (running === job.id) running = null;
  }
}

/** Start an import. Returns the job's view at once; the work carries on in the background. */
async function startImport({ text, approved }, me) {
  if (running) throw new ImportError("An import is already running. Wait for it to finish or cancel it.", 409);
  const items = parseList(text);
  if (!items.length) throw new ImportError("No apps found in the list. Put one app per line.");
  if (items.length > MAX_ITEMS) throw new ImportError(`That's ${items.length} apps; an import takes up to ${MAX_ITEMS} at a time.`);

  // Apps already in the directory are skipped rather than added twice.
  const existing = new Set((await listRecords({ fresh: true })).map(r => String((r.fields || {})["App Name"] || "").trim().toLowerCase()));
  const todo = [], skipped = [];
  for (const it of items) (existing.has(it.name.toLowerCase()) ? skipped.push({ name: it.name, reason: "Already in the directory" }) : todo.push(it));

  const job = {
    id: crypto.randomBytes(5).toString("hex"), status: "running", total: items.length,
    approved: ["Yes", "Pending"].includes(approved) ? approved : "Yes",
    added: [], skipped, failed: [], current: new Set(), groups: [], movedExisting: [], createdFolders: [], warnings: [],
    startedAt: Date.now(), finishedAt: null, undone: false, by: { email: me.email, name: me.name || "" }
  };
  jobs.set(job.id, job);
  running = job.id;
  run(job, todo);   // not awaited: the browser polls getJob()
  return view(job);
}

function getJob(id) {
  const job = jobs.get(id);
  if (!job) throw new ImportError("No such import (the server may have restarted).", 404);
  return view(job);
}

/** The newest import, so the page can pick up a running one after a reload. */
function latestJob() {
  const all = [...jobs.values()].sort((a, b) => b.startedAt - a.startedAt);
  return all.length ? view(all[0]) : null;
}

function cancelJob(id) {
  const job = jobs.get(id);
  if (!job) throw new ImportError("No such import.", 404);
  if (job.status === "running") job.status = "cancelled";
  return view(job);
}

/** Remove what an import added and put moved apps back where they were. */
async function undoJob(id, me) {
  const job = jobs.get(id);
  if (!job) throw new ImportError("No such import (the server may have restarted).", 404);
  if (job.status === "running" || job.status === "grouping") throw new ImportError("Wait for the import to finish, or cancel it first.", 409);
  if (job.undone) return view(job);
  for (const m of job.movedExisting) await updateRecord(m.id, { Folder: null }).catch(() => {});
  for (const a of job.added) {
    await deleteRecord(a.id).catch(() => {});
    await logActivity({ action: ACTIONS.APP_DELETED, area: AREAS.DIRECTORY, recordId: a.id, item: a.name,
      actorEmail: me.email, actorName: me.name, details: `Undo of bulk import ${job.id}` }).catch(() => {});
  }
  for (const f of job.createdFolders) await folders.deleteFolder(f.id).catch(() => {});
  job.undone = true;
  return view(job);
}

module.exports = { startImport, getJob, latestJob, cancelJob, undoJob, parseList, ImportError, MAX_ITEMS };
