/**
 * Cloud App Directory — snapshot exports (CSV / PDF / Excel)
 * -------------------------------------------------------------
 * A "snapshot" is a filtered, point-in-time export, in one of two kinds:
 *
 *   actions  the Activity Log, filtered by category + date range. Not a diff against a previous
 *            pull — the log already records every add/edit/delete/decision with a timestamp, so
 *            exporting is just filtering those rows.
 *   apps     the app directory as it is right now, filtered by the same labels the directory's
 *            filter bar offers (approval, Okta, InfoSec, category, entity, ...). No date range:
 *            the snapshot's requestedAt already says "as of when", and "what was added between
 *            X and Y" is an actions export of the "App added" category.
 *            With includePricing, each app row also carries everything the directory knows about
 *            what it costs: license reclamation policy, Northwind's contract (Contract Pricing —
 *            term, value, billing, notes, earlier terms) and the vendor's public pricing (Pricing —
 *            plans, enterprise option, API usage rates, source page); the export can then also be
 *            narrowed by subscription model, contract status, public pricing status and a range on
 *            the contract's end date. With pricingOnly as well, the app details are left out: each
 *            row is just the app's name, vendor and subscription model, then the pricing columns.
 *
 * Every kind writes the file plus a manifest (with a plain-text summary) to Cloud Storage.
 * Manifests written before kinds existed have no `kind` and are activity exports.
 *
 * No LLM call for the summary — it's a deterministic tally of the filtered rows' Action values,
 * the same "cross-reference structured data instead of calling an API" spirit as
 * api/scrape/scrape-core.js.
 *
 * Node 18+ (global fetch, crypto.randomUUID). Dependencies: exceljs, pdfkit (for XLSX/PDF only —
 * CSV generation is still hand-rolled, it doesn't need one).
 */
const { randomUUID } = require("crypto");
const ExcelJS = require("exceljs");
const PDFDocument = require("pdfkit");
const { listActivity, logActivity, ACTIONS, AREAS } = require("../activity/activity-core");
const { uploadSnapshot } = require("../gcs/gcs-core");
const { listRecords, withEntityNames } = require("../apps/apps-core");
const { parseContract } = require("../contracts/contracts-core");

const KINDS = ["actions", "apps"];

// The checkbox vocabulary offered on the "request a snapshot" panel. Every key but
// INFOSEC_REVIEW maps straight to an existing Action; INFOSEC_REVIEW is derived (see
// isInfosecRow) because the write path doesn't log InfoSec field changes under their own action.
const CATEGORIES = {
  APP_ADDED: { label: "App added", action: ACTIONS.APP_ADDED, color: "ok" },
  APP_EDITED: { label: "App edited", action: ACTIONS.APP_EDITED, color: "neutral" },
  APP_DELETED: { label: "App deleted", action: ACTIONS.APP_DELETED, color: "no" },
  INFOSEC_REVIEW: { label: "InfoSec review updated", derived: true, color: "warn" },
  ENTITY_ADDED: { label: "Entity added", action: ACTIONS.ENTITY_ADDED, color: "ok" },
  ENTITY_EDITED: { label: "Entity edited", action: ACTIONS.ENTITY_EDITED, color: "neutral" },
  APPROVED: { label: "Approved", action: ACTIONS.APPROVED, color: "ok" },
  REJECTED: { label: "Rejected", action: ACTIONS.REJECTED, color: "no" },
  MANAGER_APPROVED: { label: "Manager approved", action: ACTIONS.MANAGER_APPROVED, color: "ok" },
  MANAGER_REJECTED: { label: "Manager rejected", action: ACTIONS.MANAGER_REJECTED, color: "no" }
};

const INFOSEC_FIELD_RE = /(Last Reviewed by InfoSec|Stale InfoSec Review)/i;

/** An "App edited" row whose diff touched an InfoSec field — see describeChanges() in activity-core. */
function isInfosecRow(fields) {
  return fields.Action === ACTIONS.APP_EDITED && INFOSEC_FIELD_RE.test(fields.Details || "");
}

function matchesCategory(fields, key) {
  const def = CATEGORIES[key];
  if (!def) return false;
  return def.derived ? isInfosecRow(fields) : fields.Action === def.action;
}

/** green (addition) / red (deletion) / yellow (InfoSec review) / neutral — for the Snapshots tab badges. */
function colorFor(fields) {
  if (isInfosecRow(fields)) return "warn";
  const key = Object.keys(CATEGORIES).find(k => !CATEGORIES[k].derived && CATEGORIES[k].action === fields.Action);
  return key ? CATEGORIES[key].color : "neutral";
}

const dayOf = loggedAt => String(loggedAt || "").slice(0, 10);

function inRange(loggedAt, from, to) {
  const day = dayOf(loggedAt);
  if (from && day < from) return false;
  if (to && day > to) return false;
  return true;
}

function rangeSuffix(from, to) {
  if (from && to && from === to) return ` on ${from}`;
  if (from && to) return ` from ${from} to ${to}`;
  if (from) return ` since ${from}`;
  if (to) return ` through ${to}`;
  return "";
}

/** A plain-text tally, e.g. "9 entries: 4 App added, 2 App deleted, 3 InfoSec review updated — from 2026-08-01 to 2026-09-08." */
function buildSummary(rows, from, to) {
  const suffix = rangeSuffix(from, to);
  if (!rows.length) return `No matching activity${suffix}.`;
  const tally = new Map();
  for (const f of rows) {
    const label = isInfosecRow(f) ? CATEGORIES.INFOSEC_REVIEW.label : f.Action;
    tally.set(label, (tally.get(label) || 0) + 1);
  }
  const parts = [...tally.entries()].sort((a, b) => b[1] - a[1]).map(([label, n]) => `${n} ${label}`);
  return `${rows.length} ${rows.length === 1 ? "entry" : "entries"}: ${parts.join(", ")}${suffix}.`;
}

// ── Apps ────────────────────────────────────────────────────────────────────
// Label groups offered on the Apps snapshot form. Within a group the checked labels are OR'd;
// across groups they're AND'd; one of these groups with nothing checked doesn't restrict at all.
// Category and entity values are open-ended (they come from the data), so they're passed as plain
// strings in `categories` / `entities` rather than listed here — and unlike the groups below, both
// are required: an admin must pick at least one of each.
//
// MUST match APP_LABEL_GROUPS in index.html.
const APP_LABELS = {
  approval: ["yes", "pending", "no"],
  okta: ["yes", "no"],
  infosec: ["stale", "current"],
  manager: ["required", "notRequired"],
  core: ["identity", "business", "security", "productivity", "none"]
};
// The core business applications groups (the Core Group field; "" = not a core app).
// MUST match CORE_GROUPS in index.html.
const CORE_GROUP_LABELS = {
  identity: "Identity & access / Core / AI enablers",
  business: "Business functions (Systems of record)",
  security: "Security & infrastructure",
  productivity: "Work & Productivity"
};

// Same threshold as INFOSEC_REVIEW_VALID_YEARS in index.html, which is the source of truth for
// "stale" in the UI — NOT the v_apps view's column, whose threshold is pinned to 1 year in SQL.
const INFOSEC_REVIEW_VALID_YEARS = 5;

const selName = v => (v && typeof v === "object" ? v.name : v) || "";
const approvalState = v => { const s = String(selName(v)).toLowerCase(); return s.startsWith("yes") ? "yes" : s.startsWith("no") ? "no" : "pending"; };
const oktaState = v => (String(selName(v)).toLowerCase().startsWith("yes") ? "yes" : "no");
const approvalLabel = { yes: "Approved", pending: "Awaiting approval", no: "Not approved" };

function isStaleReview(dateStr) {
  const m = String(dateStr || "").match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (!m) return true; // never reviewed counts as stale, same as the UI
  const cutoff = new Date();
  cutoff.setFullYear(cutoff.getFullYear() - INFOSEC_REVIEW_VALID_YEARS);
  return new Date(+m[1], +m[2] - 1, +m[3]) < cutoff;
}

/** Only the known label values survive; an unknown group or value is dropped rather than erroring. */
function cleanAppFilters(raw) {
  const f = raw && typeof raw === "object" ? raw : {};
  const list = v => (Array.isArray(v) ? v.map(String).filter(Boolean) : []);
  const out = {};
  for (const [group, allowed] of Object.entries(APP_LABELS)) out[group] = list(f[group]).filter(v => allowed.includes(v));
  out.categories = list(f.categories);
  out.entities = list(f.entities);
  return out;
}

// The "No entity" option in the Entity picker — how an app with no entity tag gets into an
// export now that entity is required. MUST match SNAP_NO_ENTITY in index.html.
const NO_ENTITY = "__none__";

// The apps table has no created-at column, so "added to directory" comes from the Activity Log's
// earliest "App added" row for that record. It's an informational column only — apps that
// predate the log just have it blank.
function addedDates(activityFields) {
  const map = new Map();
  for (const f of activityFields) {
    if (f.Action !== ACTIONS.APP_ADDED || !f["Record ID"]) continue;
    const day = dayOf(f["Logged At"]);
    const prev = map.get(f["Record ID"]);
    if (day && (!prev || day < prev)) map.set(f["Record ID"], day);
  }
  return map;
}

/** One app record -> a flat export row, labels already resolved to human-readable text. */
function appRow(rec, added) {
  const f = rec.fields || {};
  const approval = approvalState(f["Approved"]);
  const stale = isStaleReview(f["Last Reviewed by InfoSec"]);
  return {
    _approval: approval,
    _okta: oktaState(f["Added to Okta"]),
    _stale: stale,
    _manager: f["Requires Manager Approval"] === true,
    _core: CORE_GROUP_LABELS[f["Core Group"]] ? f["Core Group"] : "none",
    _entities: [...(f["Entity"] || []), ...(f["Entity Archived"] || [])],
    "App Name": f["App Name"] || "",
    "Vendor": f["Vendor"] || "",
    "Category": selName(f["Category"]),
    "Core Group": CORE_GROUP_LABELS[f["Core Group"]] || "",
    "Approval": approvalLabel[approval],
    "Okta": oktaState(f["Added to Okta"]) === "yes" ? "In Okta" : "Not in Okta",
    // One per line, so an app used by several entities reads as a stacked list in the cell rather
    // than one long comma run. The PDF keeps the stacking too (see appPdfEntry).
    "Entities": (f["Entity"] || []).join("\n"),
    "Archived Entities": (f["Entity Archived"] || []).join("\n"),
    "Subscription Model": selName(f["Subscription Model"]),
    "Last Reviewed by InfoSec": f["Last Reviewed by InfoSec"] || "",
    "InfoSec Status": stale ? "Stale" : "Current",
    "Requires Manager Approval": f["Requires Manager Approval"] === true ? "Yes" : "No",
    "Added to Directory": added.get(rec.id) || "",
    "App URL": f["App URL"] || "",
    "Vendor URL": f["Vendor URL"] || "",
    "Ticket": f["Ticket"] || "",
    "Admin Notes": f["Admin Notes"] || "",
    "App Description": f["App Description"] || ""
  };
}

function matchesAppFilters(row, f) {
  const inGroup = (vals, v) => !vals.length || vals.includes(v);
  if (!inGroup(f.approval, row._approval)) return false;
  if (!inGroup(f.okta, row._okta)) return false;
  if (!inGroup(f.infosec, row._stale ? "stale" : "current")) return false;
  if (!inGroup(f.manager, row._manager ? "required" : "notRequired")) return false;
  if (!inGroup(f.core, row._core)) return false;
  if (!f.categories.includes(row.Category)) return false;
  if (!matchesEntities(row, f.entities)) return false;
  return true;
}

// An "All Entities" app is shared across the whole organisation, so it belongs in a snapshot for
// any real entity — same as the directory's entity filter (matchesEntity() in index.html). Picking
// only "No entity" still means just the untagged apps.
const ALL_ENTITIES = "All Entities";
function matchesEntities(row, wanted) {
  if (!row._entities.length) return wanted.includes(NO_ENTITY);
  if (row._entities.some(e => wanted.includes(e))) return true;
  return row._entities.includes(ALL_ENTITIES) && wanted.some(e => e !== NO_ENTITY);
}

function appCounts(rows) {
  const c = { approved: 0, pending: 0, notApproved: 0, stale: 0 };
  for (const r of rows) {
    if (r._approval === "yes") c.approved++;
    else if (r._approval === "no") c.notApproved++;
    else c.pending++;
    if (r._stale) c.stale++;
  }
  return c;
}

/** e.g. "42 apps: 30 Approved, 8 Awaiting approval, 4 Not approved; 12 with a stale InfoSec review." */
function buildAppSummary(rows) {
  if (!rows.length) return "No matching apps.";
  const c = appCounts(rows);
  const parts = [[c.approved, "Approved"], [c.pending, "Awaiting approval"], [c.notApproved, "Not approved"]]
    .filter(([n]) => n).map(([n, l]) => `${n} ${l}`);
  const stale = c.stale ? `; ${c.stale} with a stale InfoSec review` : "";
  return `${rows.length} ${rows.length === 1 ? "app" : "apps"}: ${parts.join(", ")}${stale}.`;
}

const APP_COLUMNS = ["App Name", "Vendor", "Category", "Core Group", "Approval", "Okta", "Entities", "Archived Entities",
  "Subscription Model", "Last Reviewed by InfoSec", "InfoSec Status", "Requires Manager Approval",
  "Added to Directory", "App URL", "Vendor URL", "Ticket", "Admin Notes", "App Description"];

// ── Pricing ─────────────────────────────────────────────────────────────────
// Pricing filter groups on the Apps snapshot form (only applied with includePricing). A group
// left empty includes every app. MUST match PRICING_LABEL_GROUPS in
// index.html. "unset" is an app with no Pricing record at all. Subscription is the app's pricing
// type (see pricingType), not its raw Subscription Model.
const PRICING_LABELS = {
  subscription: ["free", "subscription", "quote", "unknown"],
  contract: ["active", "soon", "expired", "none"],
  public: ["found", "quote", "unreadable", "blocked", "none", "error", "unset"]
};
// Same window as CONTRACT_SOON_DAYS in index.html (the Contracts page's "Ending in 90 days").
const CONTRACT_SOON_DAYS = 90;
const contractStatusLabel = { active: "Active", soon: `Ending within ${CONTRACT_SOON_DAYS} days`, expired: "Expired", none: "No contract" };
const publicStatusLabel = {
  found: "Prices published", quote: "Quote only", unreadable: "Page unreadable", blocked: "Needs manual pricing",
  none: "No pricing page", error: "Site unreachable", unset: "Not checked"
};

const pricingTypeLabel = { free: "Free", subscription: "Subscription", quote: "Quote", unknown: "Unknown" };

/**
 * How an app is paid for: free, a subscription, or by quote. Free / Open Source subscription
 * models are free; a vendor that only sells by quote is a quote; any Paid - … model, or published
 * paid prices, is a subscription; a pricing page whose only plans are $0 is free.
 */
function pricingType(subscriptionModel, p) {
  const sub = String(subscriptionModel || "");
  if (sub === "Free" || sub === "Open Source") return "free";
  if (p && p.status === "quote") return "quote";
  if (sub.startsWith("Paid")) return "subscription";
  if (p && p.status === "found") return cheapestPaid(p) != null ? "subscription" : "free";
  return "unknown";
}

const isoToday = () => new Date().toISOString().slice(0, 10);
const daysBetween = (a, b) => Math.round((Date.parse(b) - Date.parse(a)) / 86400000);

function cleanPricingFilters(raw) {
  const f = raw && typeof raw === "object" ? raw : {};
  const list = v => (Array.isArray(v) ? v.map(String).filter(Boolean) : []);
  const out = {};
  for (const [group, allowed] of Object.entries(PRICING_LABELS)) out[group] = list(f[group]).filter(v => allowed.includes(v));
  return out;
}

function contractStatus(c, today) {
  if (!c) return "none";
  if (c.end && c.end < today) return "expired";
  return c.end && daysBetween(today, c.end) <= CONTRACT_SOON_DAYS ? "soon" : "active";
}

function parsePricing(raw) {
  if (!raw) return null;
  try { const p = typeof raw === "string" ? JSON.parse(raw) : raw; return p && typeof p === "object" ? p : null; }
  catch (e) { return null; }
}

// "$1,234.50", or "1,234.50 EUR" for anything but dollars. Always two decimals ("$120.00"); more
// only when the price has them, as per-token API rates do ("$0.075").
function moneyText(v, currency = "USD") {
  if (v == null || v === "" || isNaN(Number(v))) return "";
  const n = Number(v).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 4 });
  return !currency || currency === "USD" ? `$${n}` : `${n} ${currency}`;
}

/** One public plan as a line, e.g. "Business: $12/user/mo, $10/user/mo billed yearly ($120/yr)". */
function tierLine(t, currency) {
  const per = t.unit ? `/${t.unit}` : "";
  if (t.custom) return `${t.name}: Contact sales`;
  const prices = [t.monthly, t.annualMonthly, t.yearly].filter(v => v != null);
  if (prices.length && prices.every(v => Number(v) === 0)) return `${t.name}: ${moneyText(0, currency)}`;
  const parts = [];
  if (t.monthly != null) parts.push(`${t.startsAt ? "from " : ""}${moneyText(t.monthly, currency)}${per}${t.oneTime ? " one-time" : "/mo"}`);
  if (t.annualMonthly != null) parts.push(`${moneyText(t.annualMonthly, currency)}${per}/mo billed yearly`);
  const yearly = t.yearly != null ? `${moneyText(t.yearly, currency)}${per}/yr${t.yearlyEstimated ? " est." : ""}` : "";
  if (!parts.length) return `${t.name}: ${yearly || "no price listed"}`;
  return `${t.name}: ${parts.join(", ")}${yearly ? ` (${yearly})` : ""}`;
}

// Dollar amounts inside text copied from a vendor's page ("from $156/mo") get the same two decimals.
const dollarsInText = text => String(text || "").replace(/\$(\d[\d,]*(?:\.\d+)?)(?![\d.])/g, (m, n) => moneyText(n.replace(/,/g, "")));

function enterpriseText(e, currency) {
  if (!e || !e.available) return "";
  if (e.kind === "priced") return [e.monthly != null && `${moneyText(e.monthly, currency)}/mo`, e.yearly != null && `${moneyText(e.yearly, currency)}/yr`].filter(Boolean).join(" or ") || dollarsInText(e.price) || "Priced";
  return dollarsInText([e.price, e.note].filter(Boolean).join(" — ")) || "Contact sales";
}

/** API usage rates as lines: one per model, then other metered charges, then notes. */
function usageText(u, currency) {
  if (!u) return "";
  const per = u.per || "1M tokens";
  const rate = (label, v) => (v == null ? "" : `${moneyText(v, currency)} ${label}`);
  const lines = (u.models || []).map(m => `${m.name}${m.kind ? ` (${m.kind})` : ""}${m.legacy ? " [older]" : ""}: ${
    [rate("input", m.input), rate("output", m.output), rate("cached", m.cacheRead), rate("cache write", m.cacheWrite)].filter(Boolean).join(" / ") || "no rates"} per ${per}`);
  for (const o of u.other || []) lines.push(`${o.name}: ${o.price != null ? moneyText(o.price, currency) : "—"}${o.per ? ` per ${o.per}` : ""}`);
  if (u.notes) lines.push(u.notes);
  return lines.join("\n");
}

// The cheapest paid plan's monthly-equivalent price, so the column sorts and compares.
function cheapestPaid(p) {
  const prices = ((p && p.tiers) || []).filter(t => !t.custom)
    .map(t => t.annualMonthly != null ? t.annualMonthly : t.monthly != null ? t.monthly : t.yearly != null ? t.yearly / 12 : null)
    .filter(v => v != null && v > 0);
  return prices.length ? Math.min(...prices) : null;
}

// "2026-10-13T19:27:15.752Z" -> "Oct 13, 2026": the day in Pacific time, which is all a reader needs.
function checkedText(iso) {
  const d = iso ? new Date(iso) : null;
  if (!d || isNaN(d)) return "";
  return d.toLocaleDateString("en-US", { timeZone: "America/Los_Angeles", month: "short", day: "numeric", year: "numeric" });
}

/** One app record -> a flat pricing row: subscription, Northwind's contract, then public pricing. */
function pricingRow(rec, today) {
  const f = rec.fields || {};
  const c = parseContract(f["Contract Pricing"]);
  const p = parsePricing(f["Pricing"]);
  const status = contractStatus(c, today);
  const monthly = !!(c && c.billing === "monthly");
  const annual = c ? (c.yearly != null ? c.yearly : c.total) : null;
  const sub = selName(f["Subscription Model"]);
  const pubStatus = p && publicStatusLabel[p.status] ? p.status : "unset";
  const cur = (p && p.currency) || "USD";
  const cheap = cheapestPaid(p);
  return {
    _subscription: pricingType(sub, p),
    _contract: status,
    _public: pubStatus,
    _annual: Number(annual) || 0,
    "App Name": f["App Name"] || "",
    "Vendor": (c && c.vendor) || f["Vendor"] || "",
    "Category": selName(f["Category"]),
    "Entities": (f["Entity"] || []).join("\n"),
    "Subscription Model": sub,
    "Pricing Type": pricingTypeLabel[pricingType(sub, p)],
    "License Reclamation Policy": f["License Reclamation Policy"] || "",
    "Contract Status": contractStatusLabel[status],
    "Contract Start": (c && c.start) || "",
    "Contract End": (c && c.end) || "",
    "Days Left": c && c.end && status !== "expired" ? String(daysBetween(today, c.end)) : "",
    "Billing": c ? (monthly ? "Monthly" : "Yearly") : "",
    "Annual Value": moneyText(annual, c && c.currency),
    "Monthly Cost": monthly && annual != null ? moneyText(Number(annual) / 12, c.currency) : "",
    "Total Contract Value": moneyText(c && c.total, c && c.currency),
    "Contract Currency": (c && c.currency) || "",
    "Contract Admin Note": (c && c.adminNote) || "",
    "Contract Note for Users": (c && c.userNote) || "",
    "Contract Source": (c && c.source) || "",
    "Contract Updated At": (c && c.updatedAt) || "",
    "Contract Updated By": (c && c.updatedBy) || "",
    "Earlier Contract Terms": ((c && c.history) || []).map(h => `${h.start || "?"} – ${h.end || "?"}: ${moneyText(h.yearly != null ? h.yearly : h.total, c.currency)}${h.yearly != null ? "/yr" : " total"}`).join("\n"),
    "Public Pricing Status": publicStatusLabel[pubStatus],
    "Free Plan": p ? (p.freePlan ? "Yes" : "No") : "",
    "Cheapest Paid Plan (per month)": cheap != null ? moneyText(cheap, cur) : "",
    "Public Plans": ((p && p.tiers) || []).map(t => tierLine(t, cur)).join("\n"),
    "Enterprise Option": enterpriseText(p && p.enterprise, cur),
    "API Usage Rates": usageText(p && p.usage, cur),
    "Public Pricing Currency": p ? cur : "",
    "Pricing Page": (p && p.sourceUrl) || "",
    "Pricing Entered By Hand": p ? (p.manual ? "Yes" : "No") : "",
    "Pricing Checked At": checkedText(p && p.checkedAt)
  };
}

function matchesPricingFilters(row, f, from, to) {
  const inGroup = (vals, v) => !vals.length || vals.includes(v);
  if (!inGroup(f.subscription, row._subscription)) return false;
  if (!inGroup(f.contract, row._contract)) return false;
  if (!inGroup(f.public, row._public)) return false;
  // The date range is on the contract's end date, so an app with no contract can't match one.
  if (from || to) {
    const end = row["Contract End"];
    if (!end || (from && end < from) || (to && end > to)) return false;
  }
  return true;
}

function pricingCounts(rows) {
  const c = { withContract: 0, active: 0, soon: 0, expired: 0, annual: 0, published: 0, quote: 0, manualNeeded: 0 };
  for (const r of rows) {
    if (r._contract !== "none") c.withContract++;
    if (r._contract === "active" || r._contract === "soon") c.annual += r._annual;
    if (c[r._contract] != null && r._contract !== "none") c[r._contract]++;
    if (r._public === "found") c.published++;
    else if (r._public === "quote") c.quote++;
    else if (r._public === "blocked") c.manualNeeded++;
  }
  c.annual = Math.round(c.annual * 100) / 100;
  return c;
}

/** Appended to the apps summary, e.g. "Pricing: 12 with a contract (10 Active, 2 Expired), $120,000/yr in live contracts; 30 with published prices, 8 quote only." */
function buildPricingSummary(rows, from, to) {
  const suffix = (from || to) ? ` — contracts ending${rangeSuffix(from, to)}` : "";
  if (!rows.length) return "";
  const c = pricingCounts(rows);
  const terms = ["active", "soon", "expired"].filter(k => c[k]).map(k => `${c[k]} ${contractStatusLabel[k]}`);
  const contract = c.withContract ? `${c.withContract} with a contract (${terms.join(", ")})${c.annual ? `, ${moneyText(c.annual)}/yr in live contracts` : ""}` : "none with a contract";
  const pub = [c.published && `${c.published} with published prices`, c.quote && `${c.quote} quote only`, c.manualNeeded && `${c.manualNeeded} needing manual pricing`].filter(Boolean);
  return `Pricing: ${contract}${pub.length ? `; ${pub.join(", ")}` : ""}${suffix}.`;
}

// Added after APP_COLUMNS when pricing is included (App Name, Vendor, Category, Entities and
// Subscription Model are already there).
const PRICING_COLUMNS = ["Pricing Type", "License Reclamation Policy",
  "Contract Status", "Contract Start", "Contract End", "Days Left", "Billing", "Annual Value", "Monthly Cost",
  "Total Contract Value", "Contract Currency", "Contract Admin Note", "Contract Note for Users", "Contract Source",
  "Contract Updated At", "Contract Updated By", "Earlier Contract Terms",
  "Public Pricing Status", "Free Plan", "Cheapest Paid Plan (per month)", "Public Plans", "Enterprise Option",
  "API Usage Rates", "Public Pricing Currency", "Pricing Page", "Pricing Entered By Hand", "Pricing Checked At"];

// A pricing-only export is for someone who just wants the contract: which app, what Northwind's
// contract is, whether there's a free or public plan, and when the public price was last checked.
const PRICING_ONLY_COLUMNS = ["App Name", "Vendor", "Subscription Model",
  "Contract Status", "Contract Start", "Contract End", "Billing", "Total Contract Value", "Contract Currency",
  "Free Plan", "Public Plans", "Pricing Checked At"];

// ── File generation ─────────────────────────────────────────────────────────
const EXPORT_COLUMNS = ["Logged At", "Action", "Area", "Item", "Requestor", "Actor Name", "Actor Email", "Details"];

// What an empty cell shows in every export format, so a blank reads as "nothing recorded" rather
// than a gap that looks like a rendering fault. Whitespace-only values count as empty.
const EMPTY_CELL = "—";
const cellText = v => {
  const s = v == null ? "" : String(v);
  return s.trim() ? s : EMPTY_CELL;
};

function toCsvCell(v) {
  const s = String(v == null ? "" : v);
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

// A leading UTF-8 BOM so Excel actually reads this as UTF-8 — without it, Excel guesses the
// system codepage (Windows-1252) instead, and every non-ASCII character (the "→" in a diff
// like "Last Reviewed by InfoSec: (empty) → 2025-08-12") comes out as mangled bytes. Other CSV
// readers (Numbers, Sheets, Node itself) ignore a BOM they don't need, so this is safe everywhere.
const UTF8_BOM = Buffer.from([0xef, 0xbb, 0xbf]);

// Every export is one table — { title, columns, rows, summary, pdfEntry } — so the three file
// writers below don't need to know whether it's activity or apps.
function generateCsv(sec) {
  const lines = [sec.columns.map(toCsvCell).join(",")];
  // One line per cell: a CSV can't say "align to the top", so a multi-line cell (public plans, API
  // rates) made Excel draw a tall row with every other cell's text pushed to the bottom.
  const oneLine = v => cellText(v).split(/\s*\n\s*/).filter(Boolean).join("; ");
  // A money cell ("$19,397.00", "1,200.00 EUR") goes in as a text formula. Opened as-is, Excel and
  // Numbers read "$19,397.00" as the number 19397 and drop the $ and the decimals.
  const keepMoney = s => (/^-?\$[\d,]+(?:\.\d+)?$|^-?[\d,]+\.\d+ [A-Z]{3}$/.test(s) ? `="${s}"` : s);
  for (const f of sec.rows) lines.push(sec.columns.map(c => toCsvCell(keepMoney(oneLine(f[c])))).join(","));
  return Buffer.concat([UTF8_BOM, Buffer.from(lines.join("\n"), "utf8")]);
}

// Excel column widths are in characters. Each column fits its longest line (header included), so
// short columns stay tight and none are clipped — but capped, because one long description would
// otherwise make its column several screens wide; past the cap the text wraps.
const XLSX_MIN_WIDTH = 8;
const XLSX_MAX_WIDTH = 60;
function xlsxColumnWidth(values) {
  const longest = Math.max(0, ...values.flatMap(v => String(v == null ? "" : v).split("\n")).map(line => line.length));
  return Math.min(XLSX_MAX_WIDTH, Math.max(XLSX_MIN_WIDTH, longest + 2));
}

async function generateXlsx(sec) {
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet(sec.title);
  const header = ws.addRow(sec.columns);
  header.font = { bold: true };
  for (const f of sec.rows) ws.addRow(sec.columns.map(c => cellText(f[c])));
  ws.columns.forEach((col, i) => {
    col.width = xlsxColumnWidth([sec.columns[i], ...sec.rows.map(f => f[sec.columns[i]])]);
  });
  // Wrap everywhere: multi-entity cells are line-broken on purpose, and anything longer than
  // XLSX_MAX_WIDTH (a description, a diff) wraps inside its capped column instead of running on.
  ws.eachRow((row, n) => {
    if (n === 1) return;
    row.eachCell(cell => { cell.alignment = { wrapText: true, vertical: "top" }; });
  });
  ws.views = [{ state: "frozen", ySplit: 1 }];
  return wb.xlsx.writeBuffer();
}

// Letter page, 40pt margins all round.
const PDF_LEFT = 40, PDF_WIDTH = 532, PDF_BOTTOM = 792 - 40;
const PDF_COL_GAP = 10;

function generatePdf(sec) {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({ margin: 40, size: "LETTER" });
    const chunks = [];
    doc.on("data", c => chunks.push(c));
    doc.on("end", () => resolve(Buffer.concat(chunks)));
    doc.on("error", reject);

    // sec.pdfColumns ([[label, width]], widths summing to PDF_WIDTH) lays each entry's details out
    // in fixed columns under its heading, so the same field lines up from one entry to the next
    // instead of drifting along a " · " run. Without it, entries fall back to a single meta line.
    const cols = sec.pdfColumns || null;
    const colX = cols ? cols.reduce((xs, [, w], i) => [...xs, i ? xs[i - 1] + cols[i - 1][1] : PDF_LEFT], []) : [];
    const colTextWidth = w => w - PDF_COL_GAP;
    const columnHeader = () => {
      if (!cols) return;
      const y = doc.y;
      doc.font("Helvetica-Bold").fontSize(7.5).fillColor("#888");
      cols.forEach(([label, w], i) => doc.text(label.toUpperCase(), colX[i], y, { width: colTextWidth(w), characterSpacing: 0.4 }));
      const ruleY = doc.y + 3;
      doc.moveTo(PDF_LEFT, ruleY).lineTo(PDF_LEFT + PDF_WIDTH, ruleY).lineWidth(0.5).strokeColor("#ccc").stroke();
      doc.x = PDF_LEFT; doc.y = ruleY + 8;
    };
    // Measured before drawing, so an entry is never split across a page break.
    const entryHeight = ({ heading, cells, meta, body }) => {
      doc.font("Helvetica-Bold").fontSize(10);
      let h = doc.heightOfString(heading, { width: PDF_WIDTH }) + 3;
      doc.font("Helvetica").fontSize(9);
      if (cells) h += Math.max(...cells.map((v, i) => doc.heightOfString(cellText(v), { width: colTextWidth(cols[i][1]) })));
      else if (meta) h += doc.heightOfString(meta, { width: PDF_WIDTH });
      if (body) h += 4 + doc.heightOfString(body, { width: PDF_WIDTH });
      return h + 14;
    };

    doc.fontSize(16).font("Helvetica-Bold").text(`${sec.title} Snapshot`);
    doc.moveDown(0.3);
    doc.fontSize(10).font("Helvetica").fillColor("#555").text(sec.summary, { width: PDF_WIDTH });
    doc.moveDown();
    columnHeader();
    for (const f of sec.rows) {
      const entry = sec.pdfEntry(f);
      if (doc.y + entryHeight(entry) > PDF_BOTTOM) { doc.addPage(); columnHeader(); }
      const { heading, cells, meta, body } = entry;
      doc.fillColor("#000").fontSize(10).font("Helvetica-Bold").text(heading, PDF_LEFT, doc.y, { width: PDF_WIDTH });
      doc.y += 3;
      doc.font("Helvetica").fontSize(9).fillColor("#333");
      if (cells) {
        const top = doc.y; let bottom = top;
        cells.forEach((v, i) => {
          doc.fillColor(cellText(v) === EMPTY_CELL ? "#aaa" : "#333").text(cellText(v), colX[i], top, { width: colTextWidth(cols[i][1]) });
          bottom = Math.max(bottom, doc.y);
        });
        doc.x = PDF_LEFT; doc.y = bottom;
      } else if (meta) doc.text(meta, PDF_LEFT, doc.y, { width: PDF_WIDTH });
      if (body) { doc.y += 4; doc.fillColor("#555").text(body, PDF_LEFT, doc.y, { width: PDF_WIDTH }); }
      doc.y += 10;
    }
    doc.end();
  });
}

// PDFKit's built-in Helvetica only covers WinAnsi, so the "→" the activity log writes in every
// diff ("Category: (empty) → Productivity") prints as "!'". Spell it out for the PDF only; CSV and
// Excel are real UTF-8 and keep the arrow.
const pdfSafe = s => String(s || "").replace(/→/g, "->");

const activityPdfEntry = f => ({
  heading: `${cellText(f["Logged At"])}  ·  ${cellText(f.Action)}  ·  ${cellText(f.Item)}`,
  // Always all three, in a fixed order, so a blank shows as "—" in its slot instead of the others
  // sliding over and leaving no way to tell which one was missing.
  meta: [f.Area, f.Requestor, f["Actor Name"]].map(cellText).join(" · "),
  body: pdfSafe(f.Details)
});
const APP_PDF_COLUMNS = [["Category", 150], ["Approval", 82], ["Okta", 72], ["Entities", 118], ["InfoSec review", 110]];
const appPdfEntry = f => ({
  heading: `${f["App Name"]}${f.Vendor ? `  ·  ${f.Vendor}` : ""}`,
  // Same order as APP_PDF_COLUMNS. Entities keep their one-per-line stacking, as in the spreadsheet.
  cells: [f.Category, f.Approval, f.Okta, f.Entities,
    `${f["Last Reviewed by InfoSec"] || "Never"} (${f["InfoSec Status"]})`],
  body: pdfSafe(f["Admin Notes"])
});

// The apps PDF layout when pricing is included: the pricing columns replace Okta / entities /
// InfoSec, which don't fit beside them on a letter page.
const PRICING_PDF_COLUMNS = [["Category", 110], ["Approval", 72], ["Contract", 130], ["Northwind pays", 95], ["Public pricing", 125]];
const pricingPdfEntry = f => ({
  heading: `${f["App Name"]}${f.Vendor ? `  ·  ${f.Vendor}` : ""}  ·  ${f["Pricing Type"]}${f["Core Group"] ? "  ·  Core app" : ""}`,
  cells: [f.Category, f.Approval,
    f["Contract End"] ? `${f["Contract Status"]}\n${f["Contract Start"] || "?"} – ${f["Contract End"]}` : f["Contract Status"],
    f["Annual Value"] ? `${f["Annual Value"]}/yr${f.Billing === "Monthly" ? `\n(${f["Monthly Cost"]}/mo)` : ""}` : "",
    [f["Public Pricing Status"], f["Cheapest Paid Plan (per month)"] && `from ${f["Cheapest Paid Plan (per month)"]}/mo`].filter(Boolean).join("\n")],
  body: pdfSafe([f["Admin Notes"], f["Public Plans"], f["Enterprise Option"] && `Enterprise: ${f["Enterprise Option"]}`,
    f["Contract Admin Note"] && `Admin note: ${f["Contract Admin Note"]}`, f["Contract Note for Users"] && `Note for users: ${f["Contract Note for Users"]}`]
    .filter(Boolean).join("\n"))
});

// Pricing only: the same short list as PRICING_ONLY_COLUMNS — no app details, notes or enterprise
// and API extras.
const PRICING_ONLY_PDF_COLUMNS = [["Subscription", 110], ["Contract", 150], ["Total value", 112], ["Public pricing", 160]];
const pricingOnlyPdfEntry = f => ({
  heading: `${f["App Name"]}${f.Vendor ? `  ·  ${f.Vendor}` : ""}`,
  cells: [f["Subscription Model"],
    f["Contract End"] ? `${f["Contract Status"]}\n${f["Contract Start"] || "?"} – ${f["Contract End"]}` : f["Contract Status"],
    f["Total Contract Value"] ? `${f["Total Contract Value"]}${f.Billing ? `\n(billed ${f.Billing.toLowerCase()})` : ""}` : "",
    [f["Free Plan"] && `Free plan: ${f["Free Plan"]}`, f["Pricing Checked At"] && `Checked ${f["Pricing Checked At"]}`].filter(Boolean).join("\n")],
  body: pdfSafe(f["Public Plans"])
});

async function generateFile(format, kind, sec) {
  const base = `${kind === "actions" ? "activity" : kind}-export`;
  if (format === "csv") return { buffer: generateCsv(sec), contentType: "text/csv", filename: `${base}.csv` };
  if (format === "xlsx") {
    return {
      buffer: await generateXlsx(sec),
      contentType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      filename: `${base}.xlsx`
    };
  }
  if (format === "pdf") return { buffer: await generatePdf(sec), contentType: "application/pdf", filename: `${base}.pdf` };
  throw new Error(`unsupported export format: ${format}`);
}

/**
 * buildSnapshot({kind, format, categories, appFilters, from, to}, me) → the manifest written to
 * Cloud Storage.
 *
 * Both kinds require an explicit choice — at least one activity category for actions, at least
 * one app label for apps — so a snapshot's scope is always something someone
 * deliberately picked (the UI's "All" quick-select, not a silent default). Best-effort
 * logActivity() at the end never blocks the export itself, same convention as every other call
 * site.
 */
async function buildSnapshot({ kind = "actions", format, categories, appFilters, includePricing, pricingOnly, pricingFilters, from, to }, me) {
  if (!KINDS.includes(kind)) throw new Error(`kind must be one of: ${KINDS.join(", ")}`);
  const withPricing = kind === "apps" && includePricing === true;
  const onlyPricing = withPricing && pricingOnly === true;
  // An apps export is the library as it is now, so dates only apply there as the pricing
  // filter's range on contract end dates; otherwise they filter the activity log.
  if (kind === "apps" && !withPricing) { from = ""; to = ""; }

  const cats = (Array.isArray(categories) ? categories : []).filter(c => CATEGORIES[c]);
  if (kind === "actions" && !cats.length) throw new Error("at least one activity category must be selected");
  const filters = cleanAppFilters(appFilters);
  if (kind === "apps" && !filters.categories.length) throw new Error("at least one category must be selected");
  if (kind === "apps" && !filters.entities.length) throw new Error("at least one entity must be selected");
  const pFilters = cleanPricingFilters(pricingFilters);

  // The activity log is read for apps too — it's where an app's "added to directory" date lives.
  const activity = (await listActivity()).map(r => r.fields || {});
  const manifest = {
    id: `${new Date().toISOString().replace(/[:.]/g, "-")}-${randomUUID().slice(0, 8)}`,
    kind,
    requestedAt: new Date().toISOString(),
    requestedBy: { email: me.email, name: me.name || "" },
    format,
    from: from || null,
    to: to || null
  };

  let sec;
  if (kind === "actions") {
    const rows = activity
      .filter(f => inRange(f["Logged At"], from, to))
      .filter(f => cats.some(c => matchesCategory(f, c)))
      .sort((a, b) => String(b["Logged At"] || "").localeCompare(String(a["Logged At"] || "")));
    const counts = { ok: 0, no: 0, warn: 0, neutral: 0 };
    for (const f of rows) counts[colorFor(f)]++;
    sec = { title: "Activity", columns: EXPORT_COLUMNS, rows, summary: buildSummary(rows, from, to), pdfEntry: activityPdfEntry };
    Object.assign(manifest, { categories: cats, rowCount: rows.length, counts });
  } else {
    const added = addedDates(activity);
    const records = await withEntityNames(await listRecords({ fresh: true }));
    const today = isoToday();
    // The app's own fields win where both rows have one (Vendor, Entities).
    const rows = records.map(r => withPricing ? { ...pricingRow(r, today), ...appRow(r, added) } : appRow(r, added))
      .filter(r => matchesAppFilters(r, filters) && (!withPricing || matchesPricingFilters(r, pFilters, from, to)))
      .sort((a, b) => a["App Name"].localeCompare(b["App Name"], undefined, { sensitivity: "base" }));
    // Pricing only leaves out the approval tally too: it's about the app, not its price.
    const appSummary = onlyPricing ? (rows.length ? `${rows.length} ${rows.length === 1 ? "app" : "apps"}.` : "No matching apps.") : buildAppSummary(rows);
    const summary = [appSummary, withPricing && buildPricingSummary(rows, from, to)].filter(Boolean).join(" ");
    sec = onlyPricing
      ? { title: "Pricing", columns: PRICING_ONLY_COLUMNS, rows, summary, pdfEntry: pricingOnlyPdfEntry, pdfColumns: PRICING_ONLY_PDF_COLUMNS }
      : withPricing
      ? { title: "Apps", columns: [...APP_COLUMNS, ...PRICING_COLUMNS], rows, summary, pdfEntry: pricingPdfEntry, pdfColumns: PRICING_PDF_COLUMNS }
      : { title: "Apps", columns: APP_COLUMNS, rows, summary, pdfEntry: appPdfEntry, pdfColumns: APP_PDF_COLUMNS };
    Object.assign(manifest, { appFilters: filters, appRowCount: rows.length, appCounts: appCounts(rows) },
      withPricing ? { includePricing: true, pricingFilters: pFilters, pricingCounts: pricingCounts(rows) } : {},
      onlyPricing ? { pricingOnly: true } : {});
  }

  manifest.summary = sec.summary;
  const { buffer, contentType, filename } = await generateFile(format, onlyPricing ? "pricing" : withPricing ? "apps-pricing" : kind, sec);
  manifest.filename = filename;

  await uploadSnapshot(manifest.id, { exportFilename: filename, exportBuffer: buffer, exportContentType: contentType, manifest });

  await logActivity({
    action: ACTIONS.SNAPSHOT_REQUESTED,
    area: AREAS.EXPORTS,
    item: `${format.toUpperCase()} ${kind === "actions" ? "activity" : onlyPricing ? "pricing only" : withPricing ? "apps + pricing" : "apps"} snapshot`,
    recordId: manifest.id,
    actorEmail: me.email,
    actorName: me.name || "",
    details: manifest.summary
  });

  return manifest;
}

module.exports = { buildSnapshot, CATEGORIES, APP_LABELS, PRICING_LABELS, KINDS };
