/**
 * Cloud App Directory — license (seat) request data access (shared, dependency-free)
 * ---------------------------------------------------------------------------------
 * Seat requests for apps ALREADY in the directory. Kept in its own "License Requests"
 * table rather than mixed in with the VSAQ queue, so each workflow keeps a clean
 * historical record of what went in and out.
 *
 * Data lives in BigQuery (see api/bigquery/bq-core.js and field-maps.js's `license_requests`
 * table config); the table name and field mapping are defined there, not via env vars.
 *
 *   GOOGLE_CLOUD_PROJECT — the GCP project holding the dataset
 *   GOOGLE_SA_KEY_FILE / GOOGLE_SA_KEY — same service-account key every other Google API here uses
 *
 * There is no request form: a record is created when the requestor hands off to Helpdesk bot in
 * Slack, and holds only who asked and (optionally) which app — see buildHandoffFields(). Helpdesk
 * Helpdesk collects everything else in the conversation.
 *
 * Node 18+ (global fetch). No dependencies.
 */
const { bigqueryTableClient } = require("../bigquery/bigquery-table");

// EXPIRED: a Pending request with no linked ticket a day after filing — see
// expirePendingWithNoTicket() in licenses-handlers.js. Means the requestor never actually pasted
// the compiled prompt into Helpdesk bot (or Helpdesk bot never filed the ticket), not that
// anything was reviewed and refused.
// CANCELLED: the requestor withdrew it themselves — see cancel() in licenses-handlers.js. Only
// offered while Pending/Expired with no ticket yet; once Helpdesk bot has filed a real ticket,
// cancelling here wouldn't cancel that ticket, so the action is withdrawn along with the option.
const STATUS = { PENDING: "Pending", APPROVED: "Approved", REJECTED: "Rejected", EXPIRED: "Expired", CANCELLED: "Cancelled" };

// Internal-only columns; stripped server-side for everyone who isn't an admin. Ticket linkage is
// intentionally not in this list: handleList() limits non-admins to their own records, and letting a
// requestor see the key/URL gives them a direct route to the Jira issue they opened.
const RESTRICTED_FIELDS = ["Admin Notes", "Reviewed By"];
// "Last Updated" is auto-stamped by bigqueryTableClient's update() itself now — kept here too as
// a harmless belt-and-suspenders drop of any caller-supplied value.
// (Submitted At is manually set on creation, in buildHandoffFields() below.)
const COMPUTED_FIELDS = ["Last Updated"];

const TEXT_LIMIT = 2000;
const LINE_LIMIT = 200;

const table = bigqueryTableClient("license_requests", COMPUTED_FIELDS);

const listLicenses = () => table.list();
const getLicense = id => table.get(id);
const createLicense = fields => table.create(fields);
const updateLicense = (id, fields) => table.update(id, fields);

// ── Response shaping ─────────────────────────────────────────────────────────
const requestorOf = rec => String((rec.fields || {})["Requestor Email"] || "").toLowerCase();
const statusOf = rec => {
  const v = (rec.fields || {})["Status"];
  return (v && typeof v === "object" ? v.name : v) || STATUS.PENDING;
};

const ownedBy = (records, email) => records.filter(r => requestorOf(r) === String(email || "").toLowerCase());

function toSafeLicenses(records, privileged) {
  return records.map(rec => {
    const fields = { ...(rec.fields || {}) };
    if (!privileged) for (const f of RESTRICTED_FIELDS) delete fields[f];
    return { id: rec.id, fields };
  });
}

// ── Validation ───────────────────────────────────────────────────────────────
class ValidationError extends Error {
  constructor(message) { super(message); this.name = "ValidationError"; }
}

const text = (v, limit) => String(v == null ? "" : v).trim().slice(0, limit);

/**
 * The record a Helpdesk bot handoff creates. `Requestor Email` always comes from the verified
 * session, never the payload; `appName` is the directory's canonical spelling (resolved by the
 * caller) or empty when the requestor didn't start from a specific app.
 */
function buildHandoffFields(sessionEmail, appName) {
  return {
    "Requestor Email": String(sessionEmail || "").toLowerCase(),
    "Requested App": text(appName, LINE_LIMIT),
    "Status": STATUS.PENDING,
    "Submission Count": 1,
    "Decision Seen": true,   // nothing decided yet, so nothing unread
    "Submitted At": new Date().toISOString()
  };
}

// ── Form submission (email-to-helpdesk flow) ─────────────────────────────────
// Ported from the pre-Helpdesk request form. Helpdesk bot's handoff (buildHandoffFields above) is
// parked until that agent is finished — see docs/helpdesk-helpdesk-backlog.md.
function requiredText(value, label, limit = LINE_LIMIT) {
  const v = text(value, limit);
  if (!v) throw new ValidationError(`${label} is required`);
  return v;
}

function requiredEmail(value, label) {
  const v = requiredText(value, label, LINE_LIMIT).toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v)) throw new ValidationError(`${label} must be a valid email address`);
  return v;
}

function requiredEntity(value, validEntities) {
  const v = requiredText(value, "Entity");
  const hit = (validEntities || []).find(e => e.toLowerCase() === v.toLowerCase());
  if (!hit) throw new ValidationError("Entity has an unrecognized value");
  return hit;
}

/**
 * Rebuild a full Airtable field set from a browser payload, in the order the questions
 * appear on the form so the one error we report is the first one the person would see.
 * `Requestor Email` always comes from the verified session, never the payload.
 */
// One seat per request. Multi-seat requests were removed: a ticket filed from one note for several
// people could only be linked back to the first seat's record. Someone needing seats for several
// people files one request each.
const SEATS_MAX = 1;

/**
 * The people a request covers, as [{ oktaFullName, oktaEmail }], deduped and in the order given.
 *
 * Accepts either shape: a `people` array, or the flat oktaFullName/oktaEmail pair a single-seat
 * request sends. The flat form is still what the Slack modal posts, and older payloads use it too, so
 * it stays supported rather than being migrated — one request for one person is the common case and
 * should not have to describe itself as a list.
 *
 * Deduped on email because the seats fan out into one record and one ticket each: the same address
 * twice would be two tickets to provision the same person, and the helpdesk would have to work out
 * which was the mistake.
 */
function peopleFrom(payload) {
  const p = payload || {};
  const raw = Array.isArray(p.people) && p.people.length
    ? p.people
    : [{ oktaFullName: p.oktaFullName, oktaEmail: p.oktaEmail }];

  const seen = new Set();
  const people = [];
  for (const person of raw) {
    const oktaEmail = String((person && person.oktaEmail) || "").trim();
    const oktaFullName = String((person && person.oktaFullName) || "").trim();
    // A wholly blank row is dropped, not refused: the form adds rows on demand and leaving a spare
    // one empty is an ordinary thing to do. A half-filled row still fails validation below, which is
    // where the message can name the field.
    if (!oktaEmail && !oktaFullName) continue;
    const key = oktaEmail.toLowerCase();
    if (key && seen.has(key)) continue;
    if (key) seen.add(key);
    people.push({ oktaFullName, oktaEmail });
  }

  if (!people.length) throw new ValidationError("Add at least one person to request a seat for");
  if (people.length > SEATS_MAX) {
    throw new ValidationError("A request covers one person. Submit a separate request for each person who needs a seat.");
  }
  return people;
}

/**
 * @param needsManagerApproval  Whether THIS app requires a manager to sign off, from
 *   requiresManagerApproval() in apps-core. Defaults to true so that a caller which forgets to pass
 *   it gets the stricter behaviour — an accidentally-skipped approval is the expensive mistake here,
 *   an unnecessary one is only friction.
 */
function buildLicenseFields(payload, sessionEmail, validEntities, needsManagerApproval = true) {
  const p = payload || {};
  const requestor = String(sessionEmail || "").toLowerCase();
  return {
    "Requestor Email": requestor,
    "Requested App": requiredText(p.requestedApp, "App"),
    "Okta Full Name": requiredText(p.oktaFullName, "Full name on Okta"),
    "Okta Email": requiredEmail(p.oktaEmail, "Okta email"),
    "Entity": requiredEntity(p.entity, validEntities),
    // Per-app. Where the app needs sign-off both are required, because a request that reaches the
    // queue with no route to approval cannot be actioned. Where it does not, they are dropped
    // rather than stored empty: a blank Manager Email on a record is indistinguishable from one
    // somebody failed to fill in, and the helpdesk would chase it.
    ...(needsManagerApproval ? {
      "Manager Name": requiredText(p.managerName, "Manager name"),
      "Manager Email": managerEmail(p.managerEmail, requestor)
    } : {}),
    "Business Reason": requiredText(p.businessReason, "Business reason", TEXT_LIMIT),
    "Additional Notes": text(p.additionalNotes, TEXT_LIMIT),
    // Recorded so there's proof the requestor saw the reclamation terms, which is the point
    // of showing them. Enforced here, not just in the browser.
    "Policy Acknowledged": acknowledged(p.policyAcknowledged),
    "Submitted At": new Date().toISOString()
  };
}

/**
 * The approver's address. Self-approval is rejected here rather than in the browser: the
 * whole control is that somebody other than the requestor signs off, and a form check alone
 * is trivially bypassed by posting to the API directly.
 */
function managerEmail(value, requestorEmail) {
  const v = requiredEmail(value, "Manager email");
  if (v === String(requestorEmail || "").toLowerCase()) {
    // Says which of the two things is wrong, because the obvious reading of "not you" is "you may
    // not request a seat for yourself" — which is not the rule, and is the wrong thing to conclude.
    // Requesting your own seat is the common case; approving it yourself is what is refused.
    throw new ValidationError(
      "This needs your manager's email, not your own — someone else has to approve the seat. "
      + "Asking for a seat for yourself is fine: your own details go under “Who is the seat for?”.");
  }
  return v;
}

function acknowledged(v) {
  if (v === true || v === "true" || v === "on" || v === 1) return true;
  throw new ValidationError("Please confirm you've read the license reclamation policy");
}

module.exports = {
  peopleFrom, SEATS_MAX, buildLicenseFields,
  STATUS, RESTRICTED_FIELDS, ValidationError,
  listLicenses, getLicense, createLicense, updateLicense,
  ownedBy, toSafeLicenses, buildHandoffFields, requestorOf, statusOf, text, TEXT_LIMIT
};
