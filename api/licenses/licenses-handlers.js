/**
 * Cloud App Directory — license (seat) request workflow (shared, dependency-free)
 * ------------------------------------------------------------------------------
 * Same shape as api/requests/requests-handlers.js — plain (me, input) → { status, body }
 * functions called by the Cloud Run server. Differences from the new-app workflow:
 *
 *   - the requested app must already be an APPROVED entry in the directory (if it isn't,
 *     the person wants a new-app request instead)
 *   - there's no Add App handoff, since the app already exists
 *
 * There is no on-site approve/reject workflow, and filing a request is a complete handoff to Slack:
 * handleCreate hands the requestor a Helpdesk bot prompt (see licenseHandoffPrompt in
 * notify-core.js) rather than emailing the helpdesk or opening a ticket itself. Everything after
 * that — the ticket, the approval, the outcome — is decided and communicated entirely through
 * Helpdesk bot and the Jira ticket thread it opens; this app's only remaining part is linking
 * that ticket back to the record once it exists (see handleTicket, handleManagerApproved and
 * handleResolved below, all Jira-driven).
 *
 * Authorization (all enforced here, never in the browser):
 *   - non-admins only read their OWN requests, with internal fields stripped
 */
const {
  STATUS, ValidationError,
  listLicenses, getLicense, createLicense, updateLicense,
  ownedBy, toSafeLicenses, buildHandoffFields, requestorOf, statusOf, text,
  peopleFrom, buildLicenseFields
} = require("./licenses-core");
const { findByName, isApprovedRec, isNotApprovedRec, requiresManagerApproval } = require("../apps/apps-core");
const {
  licenseHandoffPrompt, licenseFormHandoffPrompt, emailHelpdeskLicenseRequest
} = require("../notify/notify-core");
const { activeEntityNames } = require("../entities/entities-core");
const directory = require("../auth/directory-core");
const { logActivity, ACTIONS, AREAS } = require("../activity/activity-core");
const crypto = require("crypto");   // timing-safe compare for the webhook secret

const ok = body => ({ status: 200, body });
const fail = (status, error) => ({ status, body: { error } });

const isAdmin = me => me.role === "admin";
const today = () => new Date().toISOString().slice(0, 10);

function gate(me) {
  if (!me || !me.email) return fail(401, "not authenticated");
  if (me.role === "blocked") return fail(403, "not authorized to use this directory");
  return null;
}

/**
 * Resolve an app name to the directory's own spelling. A seat request only makes sense for something
 * already approved and listed, so anything else is refused. One filtered lookup rather than paging
 * the whole Apps table.
 */
async function resolveApp(name) { return (await resolveAppDetail(name)).name; }

async function resolveAppDetail(name) {
  const wanted = String(name == null ? "" : name).trim();
  const hit = await findByName(wanted);
  if (hit && isNotApprovedRec(hit)) {
    const canonical = String((hit.fields || {})["App Name"] || wanted).trim();
    throw new ValidationError(
      `A license can't be requested for ${canonical}. This software is not approved. `
      + `Contact helpdesk@northwind.example for more information.`
    );
  }
  if (!hit || !isApprovedRec(hit)) {
    throw new ValidationError(`"${name}" isn't an approved app in the directory — request it as a new app instead`);
  }
  return {
    name: String((hit.fields || {})["App Name"]).trim(),
    needsManagerApproval: requiresManagerApproval(hit)
  };
}

// A day is generous enough that a normal delay pasting into Slack never trips it, but short enough
// that a request nobody ever handed to Helpdesk bot doesn't sit "Pending" forever.
const EXPIRE_AFTER_MS = 24 * 60 * 60 * 1000;

/**
 * Filing a seat request is a complete handoff now (see handleCreate): this app never creates the
 * ticket itself, so a request with no ticket a day after filing almost certainly means the
 * requestor never pasted the compiled prompt into Helpdesk bot at all — nothing else would ever
 * notice that, since ticket linkage (handleTicket) is the only signal this app gets back.
 *
 * Swept lazily on every list read rather than by a scheduled job — this repo deliberately has no
 * cron/scheduler infrastructure (a similar poller was built and reverted for exactly that reason on
 * 2026-08-11/14). Whoever next loads My Requests or the admin queue corrects the record, which is
 * close enough to real-time for a fact this unimportant to be timely about.
 */
async function expirePendingWithNoTicket(records) {
  const cutoff = Date.now() - EXPIRE_AFTER_MS;
  const stale = records.filter(rec => {
    const f = rec.fields || {};
    if (statusOf(rec) !== STATUS.PENDING) return false;
    if (f["Ticket Key"] || f["Ticket URL"]) return false;
    const submitted = Date.parse(f["Submitted At"] || "");
    return Number.isFinite(submitted) && submitted < cutoff;
  });
  if (!stale.length) return records;

  const byId = new Map();
  await Promise.all(stale.map(async rec => {
    try { byId.set(rec.id, await updateLicense(rec.id, { "Status": STATUS.EXPIRED })); }
    catch (e) { console.error(`[licenses] failed to expire ${rec.id}: ${e.message}`); }
  }));
  return records.map(rec => byId.get(rec.id) || rec);
}

/** GET /api/licenses — admins see the whole queue, everyone else only their own. */
async function handleList(me) {
  const denied = gate(me);
  if (denied) return denied;

  const all = await expirePendingWithNoTicket(await listLicenses());
  const mine = isAdmin(me) ? all : ownedBy(all, me.email);
  return ok({ records: toSafeLicenses(mine, isAdmin(me)), role: me.role, privileged: isAdmin(me) });
}

/**
 * POST /api/licenses   { requestedApp? } — any signed-in user.
 *
 * Called when the requestor clicks "Copy & open Slack" on the Helpdesk bot screen. There is no
 * form: this records that they asked (so it shows in My Requests and the ticket Helpdesk bot files
 * can link back to it) and returns the note they paste into Slack. Helpdesk bot collects the seat
 * holder, entity, reason and approval in the conversation.
 *
 * `requestedApp` is required and must be an approved directory app: the screen asks for it before
 * the Slack link, and it is how handleTicket recognises the ticket Helpdesk files.
 */
async function handleHandoff(me, payload) {
  const denied = gate(me);
  if (denied) return denied;

  let appName = "";
  try {
    // Required: the app is what handleTicket matches the ticket Helpdesk files against.
    const wanted = String((payload || {}).requestedApp || "").trim();
    if (!wanted) throw new ValidationError("Pick the app you need a license for");
    appName = await resolveApp(wanted);
  } catch (e) {
    if (e instanceof ValidationError) return fail(400, e.message);
    throw e;
  }

  const rec = await createLicense(buildHandoffFields(me.email, appName));
  // `sent: false` is honest, not a failure: nothing here emails anyone or opens a ticket.
  const helpdesk = { sent: false, handoff: true, prompt: licenseHandoffPrompt(rec.fields, rec.id) };
  return ok({ record: { id: rec.id, fields: rec.fields }, helpdesk });
}

/**
 * POST /api/licenses — submit a seat request through the form, for one person or several.
 *
 * Emails helpdesk@northwind.example from the requestor's mailbox; Jira turns that email into a ticket
 * and its Automation rule posts back to /api/licenses/ticket, which links it to the record. The
 * email subject carries the record id in brackets and the body a Reference row, which is how that
 * webhook finds the record.
 *
 * One record and one email per person: a seat is provisioned, approved and resolved per person.
 * Everything is validated before anything is written, so a bad row four can't leave three filed.
 *
 * `{ handoff: true }` instead selects the parked Helpdesk bot path — see handleHandoff.
 *
 * `{ delivery: "helpdesk" }` keeps the form but hands it to Helpdesk bot instead of emailing: the records
 * are validated and created exactly as above, no email is sent, and the response carries the note the
 * requestor pastes into Helpdesk (licenseFormHandoffPrompt). Helpdesk files the ticket, so emailing as well
 * would open a second one.
 */
async function handleCreate(me, payload) {
  if (payload && payload.handoff === true) return handleHandoff(me, payload);
  const denied = gate(me);
  if (denied) return denied;

  let everyFields;
  try {
    const people = peopleFrom(payload);
    const wanted = String((payload || {}).requestedApp || "").trim();
    if (!wanted) throw new ValidationError("App is required");
    const [app, entities] = await Promise.all([resolveAppDetail(wanted), activeEntityNames()]);
    everyFields = people.map((person, i) => {
      try {
        const fields = buildLicenseFields({ ...payload, ...person }, me.email, entities, app.needsManagerApproval);
        fields["Requested App"] = app.name;
        fields["Status"] = STATUS.PENDING;
        fields["Submission Count"] = 1;
        fields["Decision Seen"] = true;
        return fields;
      } catch (e) {
        if (e instanceof ValidationError && people.length > 1) {
          throw new ValidationError(`${person.oktaFullName || person.oktaEmail || `person ${i + 1}`}: ${e.message}`);
        }
        throw e;
      }
    });
  } catch (e) {
    if (e instanceof ValidationError) return fail(400, e.message);
    throw e;
  }

  const viaHelpdesk = payload.delivery === "helpdesk";
  const created = [];
  for (const fields of everyFields) {
    let rec;
    try {
      rec = await createLicense(fields);
    } catch (e) {
      console.error(`[licenses] seat ${created.length + 1}/${everyFields.length} failed for ${fields["Okta Email"]}: ${e.message}`);
      if (!created.length) throw e;
      const filedRecs = created.map(c => ({ id: c.rec.id, fields: c.rec.fields }));
      return { status: 207, body: {
        ...(viaHelpdesk ? { helpdesk: { sent: false, handoff: true, prompt: licenseFormHandoffPrompt(filedRecs) } } : {}),
        error: `Filed ${created.length} of ${everyFields.length} seats, then failed on ${fields["Okta Email"]}: ${e.message}`,
        records: created.map(c => ({ id: c.rec.id, fields: c.rec.fields })),
        record: { id: created[0].rec.id, fields: created[0].rec.fields },
        created: created.length, requested: everyFields.length
      } };
    }
    if (viaHelpdesk) { created.push({ rec, helpdesk: null }); continue; }
    // Looked up on the seat holder, not the filer. Best-effort: empty when the directory scope isn't granted.
    const profile = await directory.profileFor(fields["Okta Email"]);
    const helpdesk = await emailHelpdeskLicenseRequest({ fields, recordId: rec.id, profile });
    created.push({ rec, helpdesk });
  }

  const first = created[0];
  if (viaHelpdesk) {
    const records = created.map(c => ({ id: c.rec.id, fields: c.rec.fields }));
    return ok({
      record: records[0], records, created: records.length, emailed: false,
      helpdesk: { sent: false, handoff: true, prompt: licenseFormHandoffPrompt(records) }
    });
  }
  return ok({
    record: { id: first.rec.id, fields: first.rec.fields },
    records: created.map(c => ({ id: c.rec.id, fields: c.rec.fields })),
    created: created.length,
    emailed: created.every(c => c.helpdesk && c.helpdesk.sent),
    helpdesk: first.helpdesk
  });
}

/**
 * POST /api/licenses/ticket — Jira created/updated a ticket, so link it to the request.
 * POST /api/licenses/resolved — the ticket was resolved, so link it and tell the requestor.
 *
 * The callers are Jira Automation "Send web request" actions. They post a small flat JSON body
 * ({issueKey, summary, description, resolution}) and authenticates with the x-webhook-secret header.
 * This endpoint never calls Jira, so it needs no Jira API token or instance configuration.
 *
 * AUTHENTICATION IS THE SHARED SECRET AND NOTHING ELSE. Jira cannot hold a session, so this route has
 * no signed-in user. Unset means the endpoint refuses everything rather than falling open: an
 * unauthenticated version of this would let anyone on the internet mark requests approved and mail
 * staff about it.
 *
 */
function authorizeJira(headers) {
  const secret = String(process.env.JIRA_WEBHOOK_SECRET || "");
  if (!secret) {
    console.error("[licenses] Jira webhook refused: JIRA_WEBHOOK_SECRET is not set");
    return fail(503, "webhook is not configured");
  }
  // Length-checked first because timingSafeEqual throws on a mismatch, and compared with it rather
  // than === so the answer does not leak the secret one character at a time.
  const matches = offered =>
    !!offered && offered.length === secret.length
    && crypto.timingSafeEqual(Buffer.from(offered), Buffer.from(secret));

  const viaHeader = String((headers || {})["x-webhook-secret"] || "");
  if (!matches(viaHeader)) {
    console.warn("[licenses] Jira webhook refused: bad or missing x-webhook-secret header");
    return fail(401, "unauthorized");
  }
  return null;
}

/** Flatten the Automation and native-webhook payloads into the values this app needs. */
function jiraPayload(body) {
  const b = body && typeof body === "object" ? body : {};
  const issue = b.issue && typeof b.issue === "object" ? b.issue : {};
  const issueFields = issue.fields && typeof issue.fields === "object" ? issue.fields : {};

  const asText = v => (v == null ? "" : typeof v === "string" ? v : JSON.stringify(v));
  const haystack = [b.description, b.summary, issueFields.description, issueFields.summary].map(asText).join(" ");

  // Record ids are bq_-prefixed (generateId() in bq-core.js); legacy Airtable ids were migrated away.
  const explicit = String(b.recordId || b.reference || "").trim();
  const scanned = /\b(bq_[A-Za-z0-9_-]{16})\b/.exec(haystack);
  const recordId = /^bq_[A-Za-z0-9_-]{16}$/.test(explicit) ? explicit : (scanned ? scanned[1] : "");
  const ticket = text(b.issueKey || b.key || issue.key, 100);
  const explicitUrl = text(b.issueUrl || b.ticketUrl || b.url, 1000);
  const configuredBase = String(process.env.JIRA_BASE_URL || "").trim().replace(/\/+$/, "");
  const base = /^https?:\/\/\S+$/i.test(configuredBase) ? configuredBase : "";
  const ticketUrl = /^https?:\/\/\S+$/i.test(explicitUrl)
    ? explicitUrl
    : (base && ticket ? `${base}/browse/${encodeURIComponent(ticket)}` : "");
  // Addresses named in the ticket (or sent explicitly) — used to find the record when no Reference
  // came through, see locateRecordId().
  const emails = [...new Set([b.requestorEmail, b.reporterEmail, ...(haystack.match(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g) || [])]
    .map(e => String(e || "").trim().toLowerCase()).filter(Boolean))];
  return { b, recordId, ticket, ticketUrl, issueFields, emails, haystack };
}

/**
 * The note pasted into Helpdesk bot is just one line now (no Reference), so a ticket usually can't
 * name its record. Resolve it in order of certainty: an explicit/embedded id; a record already linked
 * to this ticket key (covers /resolved and /manager-approved after /ticket ran); else
 * matchingRecord(). Returns "" when nothing matches.
 */
async function locateRecordId(parsed) {
  if (parsed.recordId) return parsed.recordId;
  const all = await listLicenses();
  const linked = parsed.ticket && all.find(r => (r.fields || {})["Ticket Key"] === parsed.ticket);
  if (linked) return linked.id;
  return (matchingRecord(all, parsed) || {}).id || "";
}

/**
 * The app a Helpdesk bot ticket asks for, from its "Software Request - <App> [Helpdesk/U…]" summary,
 * without Helpdesk's tags: "Software Request - Perimeter 81 [For-Profit] [Helpdesk/U0BF9PHFJUB]" gives
 * "Perimeter 81". "" for any other ticket.
 */
function helpdeskTicketApp(text) {
  const app = (/Software Request - (.+?)\s*\[Helpdesk\//i.exec(String(text || "")) || [])[1] || "";
  return app.replace(/\s*(\[[^\]]*\]|\([^)]*\))\s*/g, " ").replace(/\s+/g, " ").trim();
}

/**
 * The open request a new ticket belongs to: Pending/Expired, no ticket yet, filed by someone the
 * ticket names (its reporter, or an address in its text), and asking for the app the ticket names.
 * Newest first, so a second request for the same app gets the second ticket.
 *
 * Helpdesk bot titles its tickets "Software Request - <App> [Helpdesk/U…]", and its app name can be
 * longer or shorter than the directory's ("ChatGPT Enterprise" for ChatGPT, "Adobe Acrobat Pro
 * (For-Profit)" for Adobe Acrobat Pro), so either containing the other counts. A ticket that names
 * no app of theirs is usually something else from the same person (a laptop problem), so only a
 * request with no app on it — an older generic handoff — may be matched on the person alone.
 */
function matchingRecord(records, parsed) {
  const hay = String(parsed.haystack || "").toLowerCase();
  const ticketApp = helpdeskTicketApp(parsed.haystack).toLowerCase();
  const appOf = r => String((r.fields || {})["Requested App"] || "").toLowerCase().trim();
  const open = (records || [])
    .filter(r => [STATUS.PENDING, STATUS.EXPIRED].includes(statusOf(r)) && !(r.fields || {})["Ticket Key"] && !(r.fields || {})["Ticket URL"])
    .filter(r => parsed.emails.includes(requestorOf(r)))
    .sort((a, b) => String((b.fields || {})["Submitted At"] || "").localeCompare(String((a.fields || {})["Submitted At"] || "")));
  return open.find(r => { const a = appOf(r); return a && (hay.includes(a) || (ticketApp && a.includes(ticketApp))); })
    || open.find(r => !appOf(r))
    || null;
}

const ticketFields = ({ ticket, ticketUrl }) => ({
  ...(ticket ? { "Ticket Key": ticket } : {}),
  ...(ticketUrl ? { "Ticket URL": ticketUrl } : {})
});

/**
 * A Helpdesk bot ticket with no request to link to: the person went straight to Helpdesk in Slack
 * instead of starting on the site. Record the request from the ticket, already linked, so it shows
 * in their My Requests the same as one started here. The seat holder is the ticket's reporter
 * (Helpdesk files on their behalf), and the app is stored in the directory's spelling when the
 * directory has it, Helpdesk's otherwise — My Requests should match what they asked Helpdesk for.
 *
 * Any other ticket is the normal "nothing to do": the rule only sends Helpdesk's Software Request
 * tickets, but a 400 for anything else would still fill its audit log with failures.
 */
async function createFromHelpdeskTicket(parsed) {
  const app = helpdeskTicketApp(parsed.haystack);
  const email = String(parsed.b.reporterEmail || parsed.b.requestorEmail || "").trim().toLowerCase();
  if (!app || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    return ok({ linked: false, reason: "no pending license request matches this ticket" });
  }
  const hit = await findByName(app).catch(() => null);
  const appName = String((hit && (hit.fields || {})["App Name"]) || app).trim();
  const rec = await createLicense({ ...buildHandoffFields(email, appName), ...ticketFields(parsed) });
  console.log(`[licenses] ${rec.id} created from ${parsed.ticket} (${appName} for ${email}, filed in Helpdesk)`);
  return ok({ created: true, recordId: rec.id, ticket: parsed.ticket, ticketUrl: parsed.ticketUrl,
    record: { id: rec.id, fields: rec.fields } });
}

/** Called by an Issue created/updated Jira Automation rule. It links (or records a
 * request filed straight in Helpdesk); it never approves. */
async function handleTicket(headers, body) {
  const denied = authorizeJira(headers);
  if (denied) return denied;
  const parsed = jiraPayload(body);
  if (!parsed.ticket) return fail(400, "issueKey is required");
  parsed.recordId = await locateRecordId(parsed);
  if (!parsed.recordId) return createFromHelpdeskTicket(parsed);

  let rec;
  try { rec = await getLicense(parsed.recordId); }
  catch (e) { return fail(404, "licence request not found"); }

  // A ticket can legitimately show up after expirePendingWithNoTicket already gave up on this
  // record — the requestor pasted the prompt into Helpdesk bot a day late, say. Its arrival is
  // proof the request is active after all, so revive it rather than leaving "Expired" plastered
  // over a request that now has a real ticket linked to it.
  const fields = {
    ...ticketFields(parsed),
    ...(statusOf(rec) === STATUS.EXPIRED ? { "Status": STATUS.PENDING } : {})
  };
  const updated = await updateLicense(rec.id, fields);
  console.log(`[licenses] ${rec.id} linked to ${parsed.ticket}`);
  return ok({ recordId: rec.id, ticket: parsed.ticket, ticketUrl: parsed.ticketUrl,
    record: { id: updated.id, fields: updated.fields } });
}

/**
 * Called by Jira Automation when a comment is added to a license-request ticket. The rule sends
 * the comment author's email; approval is recorded only when it exactly matches the manager named
 * on the request. A reply from anyone else, including the requestor or helpdesk, is a no-op.
 */
async function handleManagerApproved(headers, body) {
  const denied = authorizeJira(headers);
  if (denied) return denied;
  const parsed = jiraPayload(body);
  parsed.recordId = await locateRecordId(parsed);
  if (!parsed.recordId) return fail(400, "no licence record reference found — send recordId, or the ticket description containing \"Reference rec…\"");

  let rec;
  try { rec = await getLicense(parsed.recordId); }
  catch (e) { return fail(404, "licence request not found"); }

  const expected = String((rec.fields || {})["Manager Email"] || "").trim().toLowerCase();
  const commenter = String((parsed.b || {}).approverEmail || (parsed.b || {}).commenterEmail || "").trim().toLowerCase();
  if (!expected) return ok({ recordId: rec.id, changed: false, reason: "manager approval is not required" });
  if (!commenter) return fail(400, "approverEmail is required");
  if (commenter !== expected) {
    console.warn(`[licenses] manager approval ignored for ${rec.id}: ${commenter} is not the named manager`);
    return ok({ recordId: rec.id, changed: false, reason: "commenter is not the named manager" });
  }
  if (String((rec.fields || {})["Manager Approval Status"] || "") === "Approved") {
    return ok({ recordId: rec.id, changed: false, status: "Approved" });
  }

  const updated = await updateLicense(rec.id, {
    "Manager Approval Status": "Approved",
    "Manager Decision By": expected,
    "Manager Decision At": new Date().toISOString(),
    "Manager Rejection Reason": ""
  });
  console.log(`[licenses] ${rec.id} manager approved via ${parsed.ticket || "Jira ticket"}`);
  return ok({ recordId: rec.id, changed: true, status: "Approved", record: { id: updated.id, fields: updated.fields } });
}

async function handleResolved(headers, body) {
  const denied = authorizeJira(headers);
  if (denied) return denied;
  const parsed = jiraPayload(body);
  parsed.recordId = await locateRecordId(parsed);
  const { b, recordId, ticket } = parsed;
  if (!recordId) return fail(400, "no licence record reference found — send recordId, or the ticket description containing \"Reference rec…\"");

  // WHY THIS GUARD EXISTS. Everything below marks a seat live, and until now it did that for ANY
  // resolution: a ticket closed "Won't Do" or "Duplicate" must never mark access as ready. Require
  // the field explicitly even though the Automation rule is scoped to Done; this makes a future rule
  // edit fail safely instead of silently approving the wrong transition.
  const resolutionName = v => (v && typeof v === "object" ? v.name : v);
  const resolution = String(resolutionName(b.resolution || parsed.issueFields.resolution) || "").trim();
  if (!/^done$/i.test(resolution)) {
    // 200, not an error: Jira Automation retries non-2xx, and this decision is final rather than a
    // failure to be attempted again. Left Pending, which IS the admin queue — the safe direction.
    console.warn(`[licenses] /resolved: ${recordId} left Pending — ${ticket || "ticket"} sent resolution "${resolution || "(missing)"}", not Done`);
    return ok({ recordId, status: STATUS.PENDING, changed: false, notified: false, resolution });
  }

  let rec;
  try {
    rec = await getLicense(recordId);
  } catch (e) {
    console.warn(`[licenses] /resolved: ${recordId} not found (${e.message})`);
    return fail(404, "licence request not found");
  }

  // Idempotent on purpose. Jira Automation retries, and an issue can be resolved, reopened and
  // resolved again — none of which should mail the requestor a second time or overwrite a rejection.
  const current = statusOf(rec);
  if (current !== STATUS.PENDING) {
    // A retried resolution webhook can backfill linkage for tickets that were completed before the
    // two ticket-link columns existed. Preserve the earlier decision; update only the ticket fields.
    const link = ticketFields(parsed);
    const changedLink = Object.entries(link).some(([name, value]) => (rec.fields || {})[name] !== value);
    const linked = changedLink ? await updateLicense(rec.id, link) : rec;
    console.log(`[licenses] /resolved: ${recordId} is already ${current}, ignoring`);
    return ok({ recordId, status: current, changed: false, linked: changedLink, notified: false,
      record: { id: linked.id, fields: linked.fields } });
  }

  const fields = {
    ...ticketFields(parsed),
    "Status": STATUS.APPROVED,
    "Rejection Reason": "",
    // Attributed to the ticket rather than to a person: nobody pressed a button in this app, and
    // recording an admin's name here would be inventing an actor.
    "Reviewed By": ticket ? `Jira ${ticket}` : "Jira",
    "Reviewed At": today(),
    "Decision Seen": false
  };
  const updated = await updateLicense(rec.id, fields);
  const merged = { ...(rec.fields || {}), ...fields };

  // "By" is left blank rather than "Jira IO-73888": nobody pressed a button in this app, so
  // naming an actor here — a person or a ticket — would overstate what happened. "Requested by"
  // already names the actual person (merged["Requestor Email"]), and the ticket that resolved it
  // still appears, linked, in Details (see withTicketLink in activity-handlers.js, which reads it
  // out of "Resolved in <key>" here).
  const logged = await logActivity({
    action: ACTIONS.APPROVED, area: AREAS.LICENSE, kind: "license", recordId: rec.id,
    item: merged["Requested App"], requestor: merged["Requestor Email"],
    details: ticket ? `Resolved in ${ticket}` : "Resolved in Jira"
  });

  console.log(`[licenses] ${rec.id} approved via ${ticket || "Jira"}`);
  return ok({ recordId: rec.id, status: STATUS.APPROVED, changed: true,
    record: { id: updated.id, fields: updated.fields }, logged: logged.logged });
}

/**
 * GET /api/licenses/manager-lookup — prefills the request form's manager fields from Google
 * Workspace Directory, the same lookup already used to build the helpdesk ticket (see
 * directory.profileFor() above). Looked up on the CALLER's own email, not a client-supplied one:
 * the manager approval on this form is the filer's manager regardless of who the seats are for
 * (managerEmail() validates against the session email, not the seat holder — licenses-core.js:150).
 *
 * Best-effort by design — profileFor() never throws, so this never fails the form; an unresolved
 * lookup just means the requestor types it in themselves, same as before this existed.
 */
async function handleManagerLookup(me) {
  const denied = gate(me);
  if (denied) return denied;
  const profile = await directory.profileFor(me.email);
  return ok({ found: profile.found, managerName: profile.managerName, managerEmail: profile.managerEmail });
}

/**
 * PATCH /api/licenses/{id}   { action: "cancel" }   owner only
 *
 * The only write left on this side of the handoff: withdrawing a request that was never handed to
 * Helpdesk bot (or was, but no ticket has shown up yet). Once a real ticket is linked, cancelling
 * here would be a lie — the ticket would still exist on Helpdesk bot's side — so this refuses once
 * Ticket Key/URL are set; at that point the requestor has to deal with the ticket directly.
 */
async function cancel(rec, owner) {
  if (!owner) return fail(403, "you can only update your own requests");
  const status = statusOf(rec);
  if (status !== STATUS.PENDING && status !== STATUS.EXPIRED) {
    return fail(409, `only a ${STATUS.PENDING} or ${STATUS.EXPIRED} request can be cancelled`);
  }
  if ((rec.fields || {})["Ticket Key"] || (rec.fields || {})["Ticket URL"]) {
    return fail(409, "a ticket is already linked to this request — cancel it with Helpdesk bot instead");
  }
  const updated = await updateLicense(rec.id, { "Status": STATUS.CANCELLED });
  return ok({ record: { id: updated.id, fields: updated.fields } });
}

// How long after a handoff the browser keeps asking. Past this the request is left for the
// helpdesk to link by hand; the browser stops.
const TICKET_WAIT_MIN = 3 * 24 * 60;

/**
 * PATCH /api/licenses/{id}   { action: "ticket-status" }   owner only
 *
 * The requestor's browser polls this after handing off to Helpdesk bot, to learn when the ticket
 * Helpdesk filed has been linked. Nothing here calls Jira: the link is written by the Jira Automation
 * rule that posts every new IO ticket to /api/licenses/ticket (handleTicket), which finds this
 * record by the requestor's email and the app named in the ticket. This only reads the record back.
 *
 * `{ found: false, stop: true }` tells the browser to give up: the request is no longer pending or
 * the window has passed.
 */
function ticketStatus(rec, owner) {
  if (!owner) return fail(403, "only the requestor can check this request's ticket");
  const f = rec.fields || {};
  const record = { id: rec.id, fields: f };
  if (f["Ticket Key"]) return ok({ found: true, record });
  const minutes = (Date.now() - Date.parse(f["Submitted At"] || "")) / 60000;
  const stop = statusOf(rec) !== STATUS.PENDING || !(minutes <= TICKET_WAIT_MIN);
  return ok({ found: false, ...(stop ? { stop: true } : {}) });
}

async function handlePatch(me, id, body) {
  const denied = gate(me);
  if (denied) return denied;
  if (!id) return fail(400, "record id is required");

  let rec;
  try { rec = await getLicense(id); }
  catch (e) { return fail(404, "license request not found"); }

  const owner = requestorOf(rec) === me.email.toLowerCase();
  const action = (body || {}).action;
  if (action === "cancel") return cancel(rec, owner);
  if (action === "ticket-status") return ticketStatus(rec, owner);
  return fail(400, "unknown action");
}

module.exports = {
  handleList, handleCreate, handlePatch, handleTicket, handleManagerApproved, handleResolved, handleManagerLookup,
  authorizeJira, jiraPayload, ticketFields, matchingRecord, helpdeskTicketApp
};
