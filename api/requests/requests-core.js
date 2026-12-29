/**
 * Cloud App Directory — software request (VSAQ) data access (shared, dependency-free)
 * -----------------------------------------------------------------------------------
 * New-app (VSAQ) requests live in the "New App Requests" table in BigQuery, alongside Apps.
 * Seat requests for apps already in the directory used to be a second workflow here; they are now
 * their own table and module (api/licenses/), so this is the only request table
 * the app writes. See bigquery/schema.sql for the field list.
 *
 * Data lives in BigQuery — table name and field mapping come from field-maps.js's
 * `new_app_requests` table config, not env vars.
 *
 *   GOOGLE_CLOUD_PROJECT — the GCP project holding the dataset
 *   GOOGLE_SA_KEY_FILE / GOOGLE_SA_KEY — same service-account key apps-core uses
 *
 * Unlike /api/apps (admin-only writes, so raw fields are safe), ANY authenticated user can
 * submit here. So the browser never sends raw field objects: it sends a plain payload
 * and buildRequestFields() rebuilds the record from a whitelist, coercing every value and
 * rejecting anything outside the known option sets.
 *
 * Node 18+ (global fetch). No dependencies.
 */

// EXPIRED: a /vsaq handoff row still Pending with no linked ticket a day after the click — see
// expirePendingWithNoTicket() in requests-handlers.js. Means the requestor never ran the command (or
// no ticket ever came back), not that anything was reviewed and refused.
const STATUS = { PENDING: "Pending", APPROVED: "Approved", REJECTED: "Rejected", EXPIRED: "Expired" };

// Option sets mirror the VSAQ form. Values not in these lists are dropped, so a tampered
// payload can't invent a select option that isn't real.
const DATA_TYPES = ["Public", "Internal", "Confidential Sensitive", "Confidential Restricted", "ITAR", "CUI"];
const ACCESS_SCOPES = ["Only me", "My immediate team", "My department", "The entire organization/entity", "External users or partners", "Other"];
const OKTA_ANSWERS = ["Yes", "No", "Not sure"];
const AI_ANSWERS = ["Yes", "No", "Other"];
const AI_SYSTEMS = ["ChatGPT", "Claude", "Airtable", "Other"];

// Internal-only columns; stripped server-side for everyone who isn't an admin. The last three carry
// an admin's Pending-apps decision (handlePatch in requests-handlers.js), which requestors don't see.
const RESTRICTED_FIELDS = ["Admin Notes", "Reviewed By", "Reviewed At", "Rejection Reason", "Linked App"];
// "Total Cost" doesn't exist on the live table at all (never write it). "Submitted At" is now
// app-set on creation (see buildRequestFields below); "Last Updated" is auto-stamped by
// bigqueryTableClient's update() — both kept here too as a harmless belt-and-suspenders drop.
const COMPUTED_FIELDS = ["Total Cost", "Last Updated"];

const TEXT_LIMIT = 2000;      // long-text answers
const LINE_LIMIT = 200;       // single-line answers

const { bigqueryTableClient } = require("../bigquery/bigquery-table");

const table = bigqueryTableClient("new_app_requests", COMPUTED_FIELDS);

const listRequests = () => table.list();
const getRequest = id => table.get(id);
const updateRequest = (id, fields) => table.update(id, fields);
// The old data source never had a real "Submitted At"/"Last Updated" field on this table — a
// pre-existing gap that silently broke the request queue's sort order. Fixed as
// part of the BigQuery migration by app-setting "Submitted At" here, in createRequest() itself
// rather than in buildRequestFields() — this is the one place every creation path goes through,
// including api/jira/jira-app-import.js's automated VSAQ-approval import, which builds its own
// fields object and calls createRequest() directly without ever going through buildRequestFields().
const createRequest = fields => table.create({ ...fields, "Submitted At": new Date().toISOString() });

// ── Response shaping ─────────────────────────────────────────────────────────
const requestorOf = rec => String((rec.fields || {})["Requestor Email"] || "").toLowerCase();
const statusOf = rec => {
  const v = (rec.fields || {})["Status"];
  return (v && typeof v === "object" ? v.name : v) || STATUS.PENDING;
};

// A non-admin may only ever see their own submissions. Enforced here, not in the UI.
const ownedBy = (records, email) => records.filter(r => requestorOf(r) === String(email || "").toLowerCase());

function toSafeRequests(records, privileged) {
  return records.map(rec => {
    const fields = { ...(rec.fields || {}) };
    if (!privileged) for (const f of RESTRICTED_FIELDS) delete fields[f];
    return { id: rec.id, fields };
  });
}

// ── Payload validation ───────────────────────────────────────────────────────
class ValidationError extends Error {
  constructor(message) { super(message); this.name = "ValidationError"; }
}

const text = (v, limit) => String(v == null ? "" : v).trim().slice(0, limit);

function requiredText(payload, key, label, limit = LINE_LIMIT) {
  const v = text(payload[key], limit);
  if (!v) throw new ValidationError(`${label} is required`);
  return v;
}

// Select answers: must be one of the known options (case-insensitive match, canonical casing out).
function oneOf(value, options, label, { required = true } = {}) {
  const v = text(value, LINE_LIMIT);
  if (!v) {
    if (required) throw new ValidationError(`${label} is required`);
    return "";
  }
  const hit = options.find(o => o.toLowerCase() === v.toLowerCase());
  if (!hit) throw new ValidationError(`${label} has an unrecognized value`);
  return hit;
}

function someOf(value, options, label, { required = true } = {}) {
  const raw = Array.isArray(value) ? value : value ? [value] : [];
  const picked = [];
  for (const entry of raw) {
    const v = text(entry, LINE_LIMIT);
    const hit = options.find(o => o.toLowerCase() === v.toLowerCase());
    if (hit && !picked.includes(hit)) picked.push(hit);
  }
  // Distinguish "you picked nothing" from "you sent something we don't recognise" — the
  // second only happens with a tampered or stale payload, and "is required" would mislead.
  if (!picked.length && raw.length) throw new ValidationError(`${label} has an unrecognized value`);
  if (required && !picked.length) throw new ValidationError(`${label} is required`);
  return picked;
}

// Costs are free-text-ish on the Google form ("$40/seat x 12"), but a numeric column is what
// makes Total Cost add up. Accept the sloppy input and pull a number out of it.
function money(value, label) {
  const raw = String(value == null ? "" : value).replace(/[$,\s]/g, "");
  if (!raw) throw new ValidationError(`${label} is required (enter 0 if there is no cost)`);
  const n = Number(raw);
  if (!Number.isFinite(n) || n < 0) throw new ValidationError(`${label} must be a number of 0 or more`);
  return Math.round(n * 100) / 100;
}

function normalizedUrl(value, label) {
  let v = requiredText({ v: value }, "v", label, 500);
  if (!/^https?:\/\//i.test(v)) v = `https://${v}`;
  try { new URL(v); } catch (e) { throw new ValidationError(`${label} must be a valid web address`); }
  return v;
}

/**
 * Rebuild a full legacy-shaped field set from a browser payload. Throws ValidationError on bad
 * input. `Requestor Email` always comes from the verified session, never from the payload.
 */
function buildRequestFields(payload, sessionEmail, validEntities) {
  const p = payload || {};

  // Validate in the order the questions appear on the form, so the single error we report
  // back is the first one the person would see if they scrolled from the top.
  const requestor = {
    "Full Name": requiredText(p, "fullName", "Full name"),
    "Entity": oneOf(p.entity, validEntities || [], "Entity"),
    "Department": requiredText(p, "department", "Department"),
    "Manager": requiredText(p, "manager", "Manager's name & email")
  };
  const vendor = {
    "Vendor Name": requiredText(p, "vendorName", "Vendor name"),
    "Vendor Website": normalizedUrl(p.vendorWebsite, "Vendor website"),
    "Business Purpose": requiredText(p, "businessPurpose", "Business purpose", TEXT_LIMIT),
    "Tool Owner": requiredText(p, "toolOwner", "Vendor/tool owner"),
    "Vendor Account Rep": text(p.vendorRep, LINE_LIMIT)
  };

  const dataTypes = someOf(p.dataTypes, DATA_TYPES, "Data type involved");
  const accessScope = someOf(p.accessScope, ACCESS_SCOPES, "Who will need access");
  const aiAutomation = oneOf(p.aiAutomation, AI_ANSWERS, "AI automation platform");
  // The AI-systems question only applies when the answer to the previous one was "Yes".
  const aiSystems = someOf(p.aiSystems, AI_SYSTEMS, "Connected AI systems", { required: aiAutomation === "Yes" });

  const fields = {
    "Requestor Email": String(sessionEmail || "").toLowerCase(),
    ...requestor,
    ...vendor,

    "Data Types": dataTypes,
    "Access Scope": accessScope,
    "Access Scope Other": accessScope.includes("Other") ? requiredText(p, "accessScopeOther", "Who will need access — please describe") : "",
    "Okta Sign-In": oneOf(p.oktaSignIn, OKTA_ANSWERS, "Okta sign-in"),
    "AI Automation": aiAutomation,
    "AI Automation Other": aiAutomation === "Other" ? requiredText(p, "aiAutomationOther", "AI automation — please describe") : "",
    "AI Systems": aiSystems,
    "AI Systems Other": aiSystems.includes("Other") ? requiredText(p, "aiSystemsOther", "Connected AI systems — please describe") : "",

    "License Cost": money(p.licenseCost, "License cost"),
    "Implementation Cost": money(p.implementationCost, "Implementation cost"),
    "Support Cost": money(p.supportCost, "Support cost")
  };

  return fields;
}

// Stand-in title for a /vsaq handoff row until the ticket says which vendor it was for.
const HANDOFF_PLACEHOLDER_NAME = "New app request (via SecBot)";

/**
 * The record a /vsaq Slack handoff creates. The command carries only a domain the requestor types
 * in Slack, so all we know at click time is who asked. `Requestor Email` comes from the verified
 * session. Vendor fields are filled in later by handleTicket() once Infosec's ticket exists.
 */
function buildHandoffFields(sessionEmail) {
  return {
    "Requestor Email": String(sessionEmail || "").toLowerCase(),
    "Vendor Name": HANDOFF_PLACEHOLDER_NAME,
    "Status": STATUS.PENDING,
    "Submission Count": 1,
    "Decision Seen": true,
    "Submitted At": new Date().toISOString()
  };
}

module.exports = {
  HANDOFF_PLACEHOLDER_NAME, buildHandoffFields, getRequest, updateRequest,
  STATUS, DATA_TYPES, ACCESS_SCOPES, OKTA_ANSWERS, AI_ANSWERS, AI_SYSTEMS,
  RESTRICTED_FIELDS, ValidationError,
  listRequests, createRequest,
  ownedBy, toSafeRequests, buildRequestFields, requestorOf, statusOf, text, TEXT_LIMIT, LINE_LIMIT
};
