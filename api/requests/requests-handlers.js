/**
 * Cloud App Directory — software request workflow (shared, dependency-free)
 * --------------------------------------------------------------------------
 * The whole request lifecycle in one place, as plain (me, input) → { status, body }
 * functions called by the Cloud Run server.
 *
 * Lifecycle:
 *   user submits            → Status "Pending", requestor emailed, helpdesk ticket filed
 *
 * A requestor's outcome is decided and communicated entirely through the helpdesk/Jira ticket
 * thread. The only on-site decision is an admin's on a Pending app (handlePatch), which records
 * whether it goes into the directory as approved or not; requestors never see it.
 *
 * Authorization (all enforced here, never in the browser):
 *   - non-admins only ever read their OWN requests, with internal fields stripped
 */
const {
  STATUS, ValidationError,
  listRequests, createRequest,
  ownedBy, toSafeRequests, buildRequestFields,
  buildHandoffFields, getRequest, updateRequest, requestorOf, statusOf,
  HANDOFF_PLACEHOLDER_NAME, text, TEXT_LIMIT, LINE_LIMIT
} = require("./requests-core");
const { authorizeJira, jiraPayload, ticketFields } = require("../licenses/licenses-handlers");
const {
  notifyNewRequest, emailHelpdeskNewAppRequest
} = require("../notify/notify-core");
const { activeEntityNames } = require("../entities/entities-core");

const ok = body => ({ status: 200, body });
const fail = (status, error) => ({ status, body: { error } });

const isAdmin = me => me.role === "admin";

// Every endpoint needs a signed-in, non-blocked caller. Returns an error response, or null to proceed.
function gate(me) {
  if (!me || !me.email) return fail(401, "not authenticated");
  if (me.role === "blocked") return fail(403, "not authorized to use this directory");
  return null;
}

// Same one-day window and lazy sweep as licenses (see expirePendingWithNoTicket there). Only handoff
// rows qualify — recognised by their placeholder title — because older form-filed requests are
// legitimately Pending with their ticket recorded in Admin Notes rather than Ticket Key.
const EXPIRE_AFTER_MS = 24 * 60 * 60 * 1000;

async function expirePendingWithNoTicket(records) {
  const cutoff = Date.now() - EXPIRE_AFTER_MS;
  const stale = records.filter(rec => {
    const f = rec.fields || {};
    if (f["Vendor Name"] !== HANDOFF_PLACEHOLDER_NAME) return false;
    if (statusOf(rec) !== STATUS.PENDING) return false;
    if (f["Ticket Key"] || f["Ticket URL"]) return false;
    const submitted = Date.parse(f["Submitted At"] || "");
    return Number.isFinite(submitted) && submitted < cutoff;
  });
  if (!stale.length) return records;

  const byId = new Map();
  await Promise.all(stale.map(async rec => {
    try { byId.set(rec.id, await updateRequest(rec.id, { "Status": STATUS.EXPIRED })); }
    catch (e) { console.error(`[requests] failed to expire ${rec.id}: ${e.message}`); }
  }));
  return records.map(rec => byId.get(rec.id) || rec);
}

/** GET /api/requests — admins see the whole queue, everyone else sees only their own. */
async function handleList(me) {
  const denied = gate(me);
  if (denied) return denied;

  const all = await expirePendingWithNoTicket(await listRequests());
  const mine = isAdmin(me) ? all : ownedBy(all, me.email);
  return ok({ records: toSafeRequests(mine, isAdmin(me)), role: me.role, privileged: isAdmin(me) });
}

/** POST /api/requests — submit a new VSAQ. Any signed-in user. */
async function handleCreate(me, payload) {
  const denied = gate(me);
  if (denied) return denied;

  // "Copy & open Slack" on the /vsaq screen: record that they asked, nothing else.
  if (payload && payload.handoff === true) {
    const rec = await createRequest(buildHandoffFields(me.email));
    return ok({ record: { id: rec.id, fields: rec.fields }, helpdesk: { sent: false, handoff: true } });
  }

  let fields;
  try {
    fields = buildRequestFields(payload, me.email, await activeEntityNames());
  } catch (e) {
    if (e instanceof ValidationError) return fail(400, e.message);
    throw e;
  }
  fields["Status"] = STATUS.PENDING;
  fields["Submission Count"] = 1;
  fields["Decision Seen"] = true;   // nothing decided yet, so there's nothing unread

  const rec = await createRequest(fields);
  const { emailed } = await notifyNewRequest({ fields, isAppeal: false, recordId: rec.id });
  // The helpdesk works this in its own queue, with the manager on Cc to approve — replying to the
  // thread IS the approval, since this app has no sign-off button of its own. An appeal
  // deliberately doesn't re-send: the thread already exists.
  const helpdesk = await emailHelpdeskNewAppRequest({ fields, recordId: rec.id });
  return ok({ record: { id: rec.id, fields: rec.fields }, emailed, helpdesk });
}

/**
 * A SecBot SEC ticket with no request to link to: the person ran /vsaq in Slack without starting on
 * the site. Record the request from the ticket, already linked, so it shows in their My Requests
 * the same as one started here. Only the explicit requestorEmail (the ticket's "Email:" line) names
 * the owner — never reporterEmail, which is always support@northwind.example on SEC tickets, nor an
 * address scanned from the ticket text, which could be the vendor rep's.
 */
async function createFromSecBotTicket(parsed) {
  const b = parsed.b || {};
  const email = text(b.requestorEmail, 200).toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    return fail(404, "no open /vsaq request without a ticket for that requestor");
  }
  const rec = await createRequest({
    ...buildHandoffFields(email),
    ...(text(b.vendorName, 200) ? { "Vendor Name": text(b.vendorName, 200) } : {}),
    ...(text(b.vendorWebsite, 500) ? { "Vendor Website": text(b.vendorWebsite, 500) } : {}),
    ...ticketFields(parsed)
  });
  console.log(`[requests] ${rec.id} created from ${parsed.ticket} for ${email} (filed in SecBot)`);
  return ok({ created: true, recordId: rec.id, ticket: parsed.ticket, record: { id: rec.id, fields: rec.fields } });
}

/**
 * POST /api/requests/ticket — Jira Automation reports the ticket Infosec opened for a /vsaq request.
 *
 * Body shape modelled on licenses' /ticket webhook, with the same x-webhook-secret auth:
 *   { issueKey, issueUrl?, requestorEmail?, reporterEmail?, recordId?, vendorName?, vendorWebsite? }
 * The /vsaq command can't carry a Reference, so unlike a license request the ticket usually can't
 * name its record. Linking is therefore recordId when present, else the request already holding
 * this ticket key, else the requestor's most recent Pending (then Expired) row with no ticket yet.
 * With none of those, the ticket becomes a new request (createFromSecBotTicket).
 * Confirmed working end to end with SEC-48732 on 2026-10-22.
 */
async function handleTicket(headers, body) {
  const denied = authorizeJira(headers);
  if (denied) return denied;
  const parsed = jiraPayload(body);
  if (!parsed.ticket) return fail(400, "issueKey is required");

  let rec = null;
  if (parsed.recordId) {
    try { rec = await getRequest(parsed.recordId); } catch (e) { return fail(404, "request not found"); }
  } else {
    // requestorEmail first, then reporterEmail, then any address in the ticket text — so a rule
    // that sends the licence webhook's shape (or Jira's native one) still finds the request.
    if (!parsed.emails.length) return fail(400, "send recordId or requestorEmail so the ticket can be matched to a request");
    const all = await listRequests();
    // A retried or double-fired rule must land on the request this ticket already linked, not
    // claim the requestor's next open one.
    rec = all.find(r => (r.fields || {})["Ticket Key"] === parsed.ticket);
    // Only a handoff still waiting on its ticket can claim one: Pending apps imported from IO
    // approval tickets (jira-app-import.js) share this table, status and requestor, but aren't
    // waiting on a SEC ticket. Expired handoffs count too: a ticket filed after the one-day sweep
    // revives its request below. Pending rows win over Expired ones, newest first within each.
    const rank = r => (statusOf(r) === STATUS.PENDING ? 0 : 1);
    for (const email of parsed.emails) {
      if (rec) break;
      rec = ownedBy(all, email)
        .filter(r => [STATUS.PENDING, STATUS.EXPIRED].includes(statusOf(r))
          && (r.fields || {})["Vendor Name"] === HANDOFF_PLACEHOLDER_NAME && !(r.fields || {})["Ticket Key"])
        .sort((a, b) => rank(a) - rank(b)
          || String((b.fields || {})["Submitted At"] || "").localeCompare(String((a.fields || {})["Submitted At"] || "")))[0];
    }
    if (!rec) return createFromSecBotTicket(parsed);
  }

  const b = parsed.b || {};
  const vendorName = text(b.vendorName, 200);
  const vendorWebsite = text(b.vendorWebsite, 500);
  const stillPlaceholder = (rec.fields || {})["Vendor Name"] === HANDOFF_PLACEHOLDER_NAME;
  // A ticket arriving after the sweep gave up (they ran the command a day late) proves the request
  // is live, so revive it instead of leaving "Expired" over a request with a real ticket.
  const updated = await updateRequest(rec.id, {
    ...ticketFields(parsed),
    ...(statusOf(rec) === STATUS.EXPIRED ? { "Status": STATUS.PENDING } : {}),
    ...(vendorName && stillPlaceholder ? { "Vendor Name": vendorName } : {}),
    ...(vendorWebsite && !(rec.fields || {})["Vendor Website"] ? { "Vendor Website": vendorWebsite } : {})
  });
  console.log(`[requests] ${rec.id} linked to ${parsed.ticket}`);
  return ok({ recordId: rec.id, ticket: parsed.ticket, record: { id: updated.id, fields: updated.fields } });
}

/**
 * PATCH /api/requests/:id — an admin's decision on a Pending app (an imported, approved VSAQ). Admin only.
 *   { action: "approve" }               → Approved; the admin goes on to add it to the directory
 *   { action: "unapprove", note }       → Rejected, with the admin's reason (required)
 *   { action: "undecide" }              → back to Pending (the admin changed their mind)
 *   { action: "link", appId }           → the directory app the admin finished adding; off the list
 * A decided request stays on Pending apps until it's linked, so an unfinished Add app is picked
 * back up rather than lost. Once linked, the decision is final.
 */
async function handlePatch(me, id, body) {
  const denied = gate(me);
  if (denied) return denied;
  if (!isAdmin(me)) return fail(403, "admins only");
  if (!id) return fail(400, "record id is required");

  let rec;
  try { rec = await getRequest(id); } catch (e) { return fail(404, "request not found"); }
  if ((rec.fields || {})["Linked App"]) return fail(409, "this request has already been added to the directory");

  const b = body || {};
  const decided = [STATUS.APPROVED, STATUS.REJECTED].includes(statusOf(rec));
  const reviewed = { "Reviewed By": me.email.toLowerCase(), "Reviewed At": new Date().toISOString().slice(0, 10) };
  let fields;
  if (b.action === "approve") {
    fields = { "Status": STATUS.APPROVED, "Rejection Reason": "", ...reviewed };
  } else if (b.action === "unapprove") {
    const note = text(b.note, TEXT_LIMIT);
    if (!note) return fail(400, "add a note saying why it isn't approved");
    fields = { "Status": STATUS.REJECTED, "Rejection Reason": note, ...reviewed };
  } else if (b.action === "undecide") {
    fields = { "Status": STATUS.PENDING, "Rejection Reason": "", "Reviewed By": "", "Reviewed At": null };
  } else if (b.action === "link") {
    if (!decided) return fail(409, "approve or unapprove this request first");
    const appId = text(b.appId, LINE_LIMIT);
    if (!appId) return fail(400, "appId is required");
    fields = { "Linked App": appId };
  } else {
    return fail(400, "unknown action");
  }
  const updated = await updateRequest(rec.id, fields);
  return ok({ record: { id: updated.id, fields: updated.fields } });
}

module.exports = { handleList, handleCreate, handlePatch, handleTicket };
