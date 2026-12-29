/**
 * Cloud App Directory — legacy spreadsheet reader (shared, dependency-free)
 * -------------------------------------------------------------------------
 * Reads "List of Cloud Apps v5" — the Google Sheet InfoSec still maintains — so the Add App
 * form can prefill from it instead of an admin retyping a row by hand.
 *
 * WHY THIS EXISTS: the directory is replacing the sheet, but not this quarter. Until it does,
 * the sheet stays the system of record for apps nobody has migrated, and the two drift every
 * week. A read-only pull is the cheap way to stop that hurting — nothing writes back, so the
 * sheet carries on being the sheet.
 *
 * THE ONE RULE THIS FILE FOLLOWS: never guess. Every value it writes is either copied from the
 * sheet verbatim, matched exactly against a list the directory already defines, or cross-
 * referenced against a record a human already approved. Anything else is reported to the admin
 * and left blank. A blank field costs somebody ten seconds; a confidently wrong Entity or
 * Subscription Model gets copied into the directory and believed for years.
 *
 * ACCESS. Same service-account key and domain-wide delegation as Admin SDK and Gmail
 * (api/auth/google-token.js), impersonating GOOGLE_SA_SUBJECT. Two non-obvious consequences,
 * each worth an afternoon if you miss it:
 *
 *   1. The scope https://www.googleapis.com/auth/spreadsheets.readonly must be authorized for
 *      the SA's client ID in the Workspace Admin console (Security → Access and data control →
 *      API controls → Domain-wide delegation). Enabling the Sheets API in the GCP project is
 *      NOT enough alone — without the scope the token exchange 401s before any Sheets call.
 *   2. The sheet must be readable by GOOGLE_SA_SUBJECT, the impersonated human — NOT by the
 *      service account's own address. Sharing the doc with app-directory-groups@… does nothing.
 *
 * Env vars:
 *   LEGACY_SHEET_ID    spreadsheet id                 [defaults to the live doc]
 *   LEGACY_SHEET_GID   tab id, the #gid= in the URL   [defaults to the SaaS Vendors tab]
 *   GOOGLE_SA_KEY_FILE / GOOGLE_SA_KEY, GOOGLE_SA_SUBJECT   — see google-token.js
 *
 * Node 18+ (global fetch). No dependencies.
 */

const { getAccessToken, hasKey } = require("../auth/google-token");
const { helpdeskAddress } = require("../gmail/gmail-core");
const { ALIASES, NAME_ALIASES, norm, appKey } = require("./sheet-aliases");

const SCOPE = "https://www.googleapis.com/auth/spreadsheets.readonly";
const SHEET_ID = () => process.env.LEGACY_SHEET_ID || "";
const SHEET_GID = () => String(process.env.LEGACY_SHEET_GID || "541297722");
// Fallback sheet: if the primary sheet doesn't have a match, try this one. Both use the same
// service account and the same scopes, so only the sheet IDs need to be configured separately.
const FALLBACK_SHEET_ID = () => process.env.FALLBACK_SHEET_ID;
const FALLBACK_SHEET_GID = () => process.env.FALLBACK_SHEET_GID ? String(process.env.FALLBACK_SHEET_GID) : undefined;

// The sheet changes a few times a week at most, and every Add App keystroke would otherwise be a
// round trip. Cached whole rather than per-app, so one fetch serves an editing session.
const TTL_MS = 5 * 60 * 1000;
// Keyed by `${id}|${gid}`, because a lookup reads BOTH sheets and caching only the first would
// leave the authoritative one re-fetching its whole grid on every keystroke.
const _cache = new Map();   // key → { at, title, header, rows, legend }

/* ─────────────────────────── column identification ─────────────────────────── */

/**
 * Canonical field → the header text it appears under, matched on a normalised substring.
 *
 * Loosely, because the header row is prose written by hand: "Department (Administration)",
 * "Jira or Service Desk Ticket", "InfoSec Last reviewed" (lowercase r). Substring matching
 * survives someone tidying a header without renaming the concept — the failure everybody
 * eventually hits and nobody expects.
 */
const COLUMNS = {
  name:         ["app name"],
  subscription: ["subscription model"],
  vendor:       ["vendor"],
  description:  ["app description", "description"],
  entity:       ["entity"],
  department:   ["department"],
  sponsor:      ["sponsor"],
  vendorContact:["vendor contact"],
  infosec:      ["infosec last reviewed", "last reviewed"],
  ticket:       ["jira", "ticket"],
  okta:         ["added to okta", "okta"]
};

// Longest pattern first, so "Vendor Contact Info" is claimed by vendorContact rather than by
// vendor's bare "vendor". Each column index is handed out exactly once.
const MATCH_ORDER = Object.keys(COLUMNS).sort(
  (a, b) => Math.max(...COLUMNS[b].map(s => s.length)) - Math.max(...COLUMNS[a].map(s => s.length))
);

/** header row → { canonicalField: columnIndex }. Absent columns are simply missing from the map. */
function indexColumns(header) {
  const cells = (header || []).map(h => norm(h));
  const taken = new Set();
  const cols = {};
  for (const field of MATCH_ORDER) {
    for (let i = 0; i < cells.length; i++) {
      if (taken.has(i) || !cells[i]) continue;
      if (COLUMNS[field].some(p => cells[i].includes(p))) { cols[field] = i; taken.add(i); break; }
    }
  }
  return cols;
}

/* ──────────────────────────────── the colour legend ──────────────────────────────── */

/**
 * COLOUR IS THE MOST DECISION-DENSE THING IN THE SHEET, and the legend is inside the sheet
 * itself — rows reading "Color Code:", then "Yellow", "Green", "Red" with their meanings in the
 * next column, each cell filled with the colour it defines. (This is why the migration script
 * filters those four names out of the app list.)
 *
 * So the legend is read from the sheet and calibrated against those very rows, rather than
 * hardcoded. If somebody restyles the sheet to a softer green, the pull follows; a hardcoded
 * #00FF00 would silently stop recognising every excluded app, which fails in the worst possible
 * direction — re-adding software that was deliberately thrown out.
 */
const LEGEND_NAMES = ["yellow", "green", "red"];

// Fallback meanings, used only if the legend rows are gone. Verbatim from the sheet as of the
// 2026-08-04 snapshot — recorded so a deleted legend degrades to stale-but-true, not to silence.
const FALLBACK_LEGEND = {
  yellow: { rgb: [1, 1, 0],  meaning: "Need to verify" },
  green:  { rgb: [0, 1, 0],  meaning: "Exclude from the new SaaS libary" },
  red:    { rgb: [1, 0, 0],  meaning: "Not approved SaaS apps for all entities" }
};

const toRgb = c => (c ? [c.red || 0, c.green || 0, c.blue || 0] : null);
const isBlank = rgb => !rgb || (rgb[0] > 0.92 && rgb[1] > 0.92 && rgb[2] > 0.92);   // white or unfilled
const near = (a, b, tol = 0.2) =>
  a && b && Math.abs(a[0] - b[0]) < tol && Math.abs(a[1] - b[1]) < tol && Math.abs(a[2] - b[2]) < tol;

/**
 * Build { yellow:{rgb,meaning}, … } from the legend rows, falling back per-colour.
 * `rows` are the raw grid rows: [{ values: [{ text, rgb }] }].
 */
function readLegend(rows) {
  const legend = {};
  for (const row of rows) {
    const first = row[0];
    if (!first) continue;
    const key = norm(first.text);
    if (!LEGEND_NAMES.includes(key) || legend[key]) continue;
    const meaning = (row[1] && row[1].text || "").trim();
    if (!isBlank(first.rgb)) legend[key] = { rgb: first.rgb, meaning: meaning || FALLBACK_LEGEND[key].meaning };
  }
  for (const key of LEGEND_NAMES) if (!legend[key]) legend[key] = { ...FALLBACK_LEGEND[key], fallback: true };
  return legend;
}

/** A row's fill → "yellow" | "green" | "red" | "" (unhighlighted, or a colour the legend doesn't define). */
function classifyColor(rgb, legend) {
  if (isBlank(rgb)) return "";
  for (const key of LEGEND_NAMES) if (near(rgb, legend[key].rgb)) return key;
  return "";
}

/* ─────────────────────────────── value cleaning ─────────────────────────────── */

const VALID_SUBS = ["Free", "Paid - Individual", "Paid - Team", "Paid - Business", "Paid - Enterprise", "Open Source", "N/A", "Unknown"];

/**
 * The sheet's Subscription Model column, matched exactly against the directory's list and
 * nothing else.
 *
 * The column is only half trustworthy: 297 rows say "Paid Version Only" — true, but silent on
 * the tier the directory wants — and ~37 hold a vendor name ("Lucid", "Zoom", "Box") because
 * somebody typed into the wrong column years ago.
 *
 * Deliberately no fuzzy rules. Inferring "Paid - Enterprise" from the substring "enterprise"
 * would turn "Please use Paid/Enterprise version" — an instruction — into a stated fact. A tier
 * the sheet doesn't state is resolved by cross-reference (see crossReference), never by guessing.
 */
function cleanSubscription(raw) {
  const v = String(raw || "").trim();
  if (!v) return { value: "" };
  const n = norm(v);
  const exact = VALID_SUBS.find(s => norm(s) === n);
  if (exact) return { value: exact };
  if (n === "na") return { value: "N/A" };
  return /^paid version only$/.test(n) ? { value: "", unstated: v } : { value: "", junk: v };
}

/**
 * Added to Okta is binary — in, or not in.
 *
 * "Unknown" is 174 rows and is not one of the form's options; per the current ruling it stays
 * empty until somebody actually checks, rather than being recorded as a No it hasn't earned.
 */
function cleanOkta(raw) {
  const n = norm(raw);
  if (!n || n === "unknown") return { value: "" };
  if (/^yes$/.test(n)) return { value: "Yes" };
  if (/^n\/?a$/.test(n)) return { value: "N/A" };
  // "No - this software is programmatic-uses SSH keys": the answer is No, the rest is a note.
  if (/^no\b/.test(n)) return { value: "No", note: n === "no" ? "" : String(raw).trim() };
  return { value: "" };
}

/**
 * The InfoSec review date as YYYY-MM-DD for <input type=date>, or "" if it isn't a date.
 * Handles both shapes the API returns: a formatted string in the sheet's locale, and a bare
 * serial number (45967 = days since 1899-12-30) when the cell is a raw date.
 */
function cleanDate(raw) {
  const v = String(raw || "").trim();
  if (!v) return "";
  if (/^\d{4}-\d{2}-\d{2}$/.test(v)) return v;
  if (/^\d+(\.0+)?$/.test(v)) {
    const serial = Math.floor(Number(v));
    if (serial < 1 || serial > 100000) return "";
    return new Date(Date.UTC(1899, 11, 30) + serial * 86400000).toISOString().slice(0, 10);
  }
  const m = v.match(/^(\d{1,2})[/\-](\d{1,2})[/\-](\d{2,4})$/);   // M/D/YYYY, the Sheets US default
  if (m) {
    const [, mo, d, y] = m;
    const dt = new Date(Date.UTC(y.length === 2 ? 2000 + Number(y) : Number(y), Number(mo) - 1, Number(d)));
    if (!isNaN(dt)) return dt.toISOString().slice(0, 10);
  }
  const dt = new Date(v);
  return isNaN(dt) ? "" : dt.toISOString().slice(0, 10);
}

/**
 * The sheet's free-text entity label → canonical Entities rows, via the reconciliation table.
 *
 * Never guesses. A label the table maps to null ("SF", "Merops", "confidential" — 42 rows) comes
 * back unresolved so the UI can show it and let a human choose. Only a human knows which "SF"
 * this is, and filing an app under the wrong entity is worse than filing it under none.
 */
function cleanEntity(raw) {
  const label = String(raw || "").trim();
  if (!label) return { names: [], unresolved: "" };
  const mapped = ALIASES[norm(label)];
  return Array.isArray(mapped) ? { names: mapped, unresolved: "" } : { names: [], unresolved: label };
}

const isUrl = s => /^https?:\/\//i.test(String(s || "").trim());

/* ──────────────────────────────── row → fields ──────────────────────────────── */

/**
 * One sheet row → everything the Add App form could want from it.
 *
 * `review` is the list of things a human should look at; `notes` is the block for columns the
 * directory has no field for. Nothing here decides anything — the caller applies it.
 */
function mapRow(row, cols, colour, legend) {
  const cell = f => (cols[f] == null ? "" : String((row[cols[f]] && row[cols[f]].text) || "").trim());

  const sub = cleanSubscription(cell("subscription"));
  const okta = cleanOkta(cell("okta"));
  const entity = cleanEntity(cell("entity"));
  const ticket = cell("ticket");

  const fields = {
    name: cell("name"),
    vendor: cell("vendor"),
    vendorContact: cell("vendorContact"),
    description: cell("description"),
    subscriptionModel: sub.value,
    addedToOkta: okta.value,
    lastReviewedByInfoSec: cleanDate(cell("infosec")),
    // The column holds a Jira URL on some rows and prose on others ("legacy software that
    // predates Service Desk"). Only a URL belongs in a field labelled Ticket URL.
    ticket: isUrl(ticket) ? ticket : ""
  };

  // Columns the directory has no dedicated field for. Kept rather than dropped so ownership and
  // migration context do not disappear when an old row is pulled into the Add App form.
  const extras = [
    ["Sponsor", cell("sponsor")],
    ["Department", cell("department")],
    ["Ticket", isUrl(ticket) ? "" : ticket],
    ["Added to Okta", okta.note || ""]
  ].filter(([, v]) => v);

  const notes = extras.length
    ? "From List of Cloud Apps v5:\n" + extras.map(([k, v]) => `${k}: ${v}`).join("\n")
    : "";

  const review = [];
  if (sub.junk) review.push(`The sheet's Subscription Model cell says "${sub.junk}", which isn't a subscription model — left blank.`);
  if (sub.unstated) review.push(`The sheet says "Paid Version Only" — it costs money, but the tier isn't stated.`);
  if (entity.unresolved) review.push(`The sheet's entity is "${entity.unresolved}", which doesn't resolve to one directory entity — set it by hand.`);
  if (!fields.description) review.push(`The sheet has no description for this app.`);

  // Red is a ruling, so it is carried into the form as one rather than left as a banner the
  // admin can scroll past. Green never gets this far — lookupApp refuses before mapping.
  if (colour === "red") fields.approved = "No";

  return {
    fields, entity, notes, review,
    colour,
    colourMeaning: colour ? legend[colour].meaning : ""
  };
}

/* ──────────────────────────────── the fetch ──────────────────────────────── */

// Google's Sheets errors are opaque at the point of failure; name the likely cause.
function sheetError(status, body, id) {
  const detail = (body || "").slice(0, 200);
  if (status === 401) {
    return new Error(`Sheets API 401 — the access token was rejected. The scope ${SCOPE} is probably not ` +
      `authorized for this service account in the Workspace Admin console (Domain-wide delegation). ${detail}`);
  }
  if (status === 403) {
    return new Error(`Sheets API 403 — either the Sheets API is not enabled on the GCP project, or ` +
      `${process.env.GOOGLE_SA_SUBJECT || "the impersonated user"} cannot open this spreadsheet. Share it ` +
      `with that user, not with the service account's own address. ${detail}`);
  }
  if (status === 404) return new Error(`Spreadsheet ${id} not found — check LEGACY_SHEET_ID. ${detail}`);
  return new Error(`Sheets API ${status}: ${detail}`);
}

async function api(token, url, id) {
  const r = await fetch(url, { headers: { Authorization: `Bearer ${token}` } });
  if (!r.ok) throw sheetError(r.status, await r.text().catch(() => ""), id);
  return r.json();
}

/** Resolve the tab's title from its gid — grid data is addressed by NAME, but URLs carry gids. */
async function resolveTabTitle(token, id, gid) {
  const j = await api(token, `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(id)}` +
    `?fields=sheets.properties(sheetId,title)`, id);
  const match = (j.sheets || []).find(s => String(s.properties.sheetId) === String(gid));
  if (!match) {
    const have = (j.sheets || []).map(s => `"${s.properties.title}" (gid ${s.properties.sheetId})`).join(", ");
    throw new Error(`no tab with gid ${gid} in this spreadsheet — it has: ${have}. Set LEGACY_SHEET_GID.`);
  }
  return match.properties.title;
}

/**
 * The whole tab, values and fill colours together, cached. → { title, header, rows, legend }
 *
 * One includeGridData call rather than values.get, because the fill colour IS data here — it is
 * where the exclude / not-approved / needs-verifying rulings live. `fields` is narrowed to text
 * and background so the response stays small.
 */
async function fetchSheet({ force = false, id = null, gid = null } = {}) {
  const sheetId = id || SHEET_ID();
  const sheetGid = gid || SHEET_GID();
  const key = `${sheetId}|${sheetGid}`;
  const hit = _cache.get(key);
  if (!force && hit && Date.now() - hit.at < TTL_MS) return hit;
  if (!hasKey()) throw new Error("service account key not set — see GOOGLE_SA_KEY_FILE in .env.local");

  const token = await getAccessToken(SCOPE);
  const title = await resolveTabTitle(token, sheetId, sheetGid);

  const j = await api(token,
    `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(sheetId)}` +
    `?includeGridData=true&ranges=${encodeURIComponent(title)}` +
    `&fields=${encodeURIComponent("sheets(data(rowData(values(formattedValue,effectiveFormat.backgroundColor))))")}`, sheetId);

  const grid = ((((j.sheets || [])[0] || {}).data || [])[0] || {}).rowData || [];
  const rows = grid.map(r => (r.values || []).map(v => ({
    text: v.formattedValue == null ? "" : String(v.formattedValue),
    rgb: toRgb(v.effectiveFormat && v.effectiveFormat.backgroundColor)
  })));
  if (!rows.length) throw new Error(`the "${title}" tab is empty`);

  const entry = {
    at: Date.now(), title,
    header: rows[0].map(c => c.text),
    rows: rows.slice(1),
    legend: readLegend(rows)
  };
  _cache.set(key, entry);
  return entry;
}

/* ──────────────────────────────── lookup ──────────────────────────────── */

// Names that are legend scaffolding, not apps.
const NOT_AN_APP = new Set(["color code:", "color code", ...LEGEND_NAMES]);

/**
 * Every row matching an app name — plural, deliberately.
 *
 * Eight apps have more than one row (Zoom has three), and the rows disagree: Granola is RED on
 * one and GREEN on the next. Returning the first match would have silently prefilled "Zoom" from
 * the "Zoom Enterprise" row. The caller shows all candidates and lets a human pick.
 *
 * Matching reuses appKey/NAME_ALIASES from the migration reconciliation, so "Glint (Viva)",
 * "wpengine" and "mfp[.]us" resolve here exactly as they did there. Exact key match only.
 */
function findRows(rows, cols, name) {
  const wanted = appKey(NAME_ALIASES[norm(name)] || name);
  if (!wanted || cols.name == null) return [];
  const out = [];
  rows.forEach((row, i) => {
    const cellName = String((row[cols.name] && row[cols.name].text) || "").trim();
    if (!cellName || NOT_AN_APP.has(norm(cellName))) return;
    if (appKey(NAME_ALIASES[norm(cellName)] || cellName) === wanted) out.push({ row, sheetRow: i + 2, name: cellName });
  });
  return out;
}

/**
 * Fill the tier the sheet can't state, from a record a human already approved in the directory.
 *
 * This is a cross-reference, not an inference: the value is copied off the directory's own row
 * for the same app. If the app isn't in the directory yet, the field stays blank.
 *
 * Failure here is never fatal — the directory being down should degrade the prefill, not break it.
 */
async function crossReference(candidate) {
  if (candidate.fields.subscriptionModel) return candidate;
  try {
    const { listRecords } = require("../apps/apps-core");
    const wanted = appKey(candidate.fields.name);
    const hit = (await listRecords()).find(r => appKey(String((r.fields || {})["App Name"] || "")) === wanted);
    const existing = hit && (hit.fields || {})["Subscription Model"];
    if (existing && VALID_SUBS.includes(existing)) {
      candidate.fields.subscriptionModel = existing;
      candidate.review = candidate.review.filter(m => !m.startsWith("The sheet says \"Paid Version Only\""));
      candidate.review.push(`Subscription Model came from this app's existing directory record, not the sheet.`);
    }
  } catch (e) {
    candidate.review.push(`Could not check the directory for a subscription model (${e.message}).`);
  }
  return candidate;
}

/**
 * The sheets a lookup consults, in priority order.
 *
 * "legacy" is the one the company still actually uses; "modern" is the reviewed rewrite. Legacy
 * is searched first because an app is far more likely to be in it, but where the two disagree
 * MODERN WINS — that is the entire point of the rewrite, and a merge that let the stale copy
 * override the reviewed one would be worse than not merging at all.
 */
function sources() {
  const list = [{ id: SHEET_ID(), gid: SHEET_GID(), label: "legacy" }];
  const fid = FALLBACK_SHEET_ID();
  if (fid && fid !== SHEET_ID()) list.push({ id: fid, gid: FALLBACK_SHEET_GID(), label: "modern" });
  return list;
}

/** Load one source and find every row matching `name` in it. */
async function searchSource(src, name, force) {
  const sheet = await fetchSheet({ force, id: src.id, gid: src.gid });
  const cols = indexColumns(sheet.header);
  if (cols.name == null) {
    throw new Error(`the "${sheet.title}" tab (${src.label}) has no App Name column — headers are: ${sheet.header.join(", ")}`);
  }
  return { ...src, sheet, cols, hits: findRows(sheet.rows, cols, name) };
}

/** One hit, fully mapped, with its row colour resolved against its own sheet's legend. */
function describeHit(found, hit) {
  const colour = classifyColor(hit.row[found.cols.name] && hit.row[found.cols.name].rgb, found.sheet.legend);
  return {
    sheetRow: hit.sheetRow, sheetName: hit.name, source: found.label, tab: found.sheet.title,
    ...mapRow(hit.row, found.cols, colour, found.sheet.legend)
  };
}

/**
 * Merge the modern sheet's row over the legacy one, and say what changed.
 *
 * Only fields the modern sheet actually states are copied — a blank there is silence, not a
 * correction, so it never erases a legacy value. Every field it does overwrite is named in
 * `review`, because "the entity column is wrong in the old sheet" is only useful to an admin who
 * can see WHICH value they are now looking at.
 */
function mergeModernOver(candidate, modern) {
  const changed = [];
  for (const [key, value] of Object.entries(modern.fields)) {
    if (!value) continue;
    if (candidate.fields[key] !== value) changed.push(key);
    candidate.fields[key] = value;
  }
  if (modern.entity.names.length) {
    const before = candidate.entity.names.join(", ");
    if (before !== modern.entity.names.join(", ")) changed.push("entity");
    candidate.entity = modern.entity;
  } else if (modern.entity.unresolved && !candidate.entity.names.length) {
    candidate.entity = modern.entity;
  }

  const LABELS = { name: "App Name", vendor: "Vendor", vendorContact: "Vendor Contact", description: "Description",
    subscriptionModel: "Subscription Model", addedToOkta: "Added to Okta",
    lastReviewedByInfoSec: "Last Reviewed by InfoSec", ticket: "Ticket", approved: "Approved",
    entity: "Entity" };
  if (changed.length) {
    candidate.review.push(`The reviewed sheet disagreed with the old one and won on: ` +
      changed.map(k => LABELS[k] || k).join(", ") + `.`);
  }
  if (modern.notes && modern.notes !== candidate.notes) candidate.notes = modern.notes;
  return candidate;
}

/**
 * lookupApp(name) → the Add App prefill payload.
 *
 * Reads the legacy sheet, then the reviewed one, and merges the second over the first. Shapes it
 * can return, all non-throwing — "not in the sheet" is an ordinary answer for a new app, and a
 * 404-shaped error would make the button look broken when it worked:
 *
 *   { found: false }                        neither sheet carries this name
 *   { found: true, blocked, candidate }     the winning row is GREEN — excluded from the library
 *   { found: true, multiple, candidates }   one sheet has several rows; the admin picks
 *   { found: true, candidate }              ready to apply
 */
async function lookupApp(name, { force = false, sheetRow = null } = {}) {
  const wanted = String(name || "").trim();
  if (!wanted) throw new Error("name is required");
  // Demo: there is no legacy spreadsheet to pull from.
  if (!process.env.LEGACY_SHEET_ID) return { found: false, reason: "No spreadsheet is connected in the demo." };

  const found = [];
  for (const src of sources()) found.push(await searchSource(src, wanted, force));

  const legacy = found.find(f => f.label === "legacy");
  const modern = found.find(f => f.label === "modern");

  // Legacy first, but fall through to the reviewed sheet for anything the old one never had.
  const primary = (legacy && legacy.hits.length) ? legacy : (modern && modern.hits.length ? modern : null);
  // legendFallback is filled in per-result below, NOT here. The legacy sheet carries no legend
  // rows at all, so a blanket "some sheet lacks a legend" flag would fire on every single lookup
  // and train people to ignore it — including on the one lookup where a mis-read colour matters.
  // It is only true when the row actually shown was coloured, and that colour was matched against
  // a legend this code supplied rather than one the sheet defined.
  const base = {
    tab: primary ? primary.sheet.title : (legacy ? legacy.sheet.title : ""),
    source: primary ? primary.label : "",
    legendFallback: false
  };
  if (!primary) {
    return { found: false, ...base, rowCount: found.reduce((n, f) => n + f.sheet.rows.length, 0) };
  }

  let hits = primary.hits;
  // A second call naming the row the admin chose out of the candidate list.
  if (sheetRow != null) hits = hits.filter(h => h.sheetRow === Number(sheetRow));
  if (!hits.length) return { found: false, ...base, rowCount: primary.sheet.rows.length };

  // True when `colour` was decided by a legend this code supplied rather than one the sheet spells
  // out — worth saying only when a colour was actually read off the row.
  const guessedLegend = (src, colour) => Boolean(colour) && src.sheet.legend[colour].fallback === true;

  if (hits.length > 1) {
    const candidates = hits.map(h => describeHit(primary, h));
    return {
      found: true, ...base, multiple: true, candidates,
      legendFallback: candidates.some(c => guessedLegend(primary, c.colour))
    };
  }

  let candidate = describeHit(primary, hits[0]);

  // The reviewed sheet's copy of the same app, when there is exactly one and it is not already
  // the row we are describing. More than one is left alone: picking among them would be a guess.
  const modernHit = (modern && modern !== primary && modern.hits.length === 1)
    ? describeHit(modern, modern.hits[0]) : null;

  // GREEN means somebody decided this app stays out of the new library. Checked on the REVIEWED
  // row when there is one, for the same reason the merge exists: if the two sheets disagree about
  // whether an app is excluded, the reviewed sheet is the one that has been looked at recently.
  //
  // The helpdesk address rides along because the exclusion is all the sheet records — not who
  // decided it or why. Whoever hits this needs somewhere to ask, and it is the same mailbox the
  // rest of the app files requests to.
  const ruling = modernHit || candidate;
  const rulingSrc = modernHit ? modern : primary;
  if (ruling.colour === "green") {
    return {
      found: true, ...base, blocked: true, candidate: ruling, helpdesk: helpdeskAddress(),
      legendFallback: guessedLegend(rulingSrc, ruling.colour)
    };
  }

  if (modernHit) candidate = mergeModernOver(candidate, modernHit);

  // "All Entities" already means every entity, so listing individual ones beside it is noise at
  // best and reads as a narrower scope at worst.
  if (candidate.entity.names.includes("All Entities") && candidate.entity.names.length > 1) {
    candidate.entity.names = ["All Entities"];
  }

  // Last, so it only fills a tier still missing after both sheets have had their say.
  return {
    found: true, ...base, candidate: await crossReference(candidate),
    legendFallback: guessedLegend(primary, candidate.colour) || guessedLegend(rulingSrc, ruling.colour)
  };
}

module.exports = {
  lookupApp, fetchSheet,
  // exported for tests
  indexColumns, mapRow, findRows, readLegend, classifyColor,
  cleanSubscription, cleanOkta, cleanDate, cleanEntity, VALID_SUBS
};
