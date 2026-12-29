/**
 * Cloud App Directory — activity log endpoint (shared, dependency-free)
 * ----------------------------------------------------------------------
 * GET /api/activity — the administrative history, newest first. Admins only.
 *
 * Read-only on purpose: there is no create, update or delete. Rows are written as a side
 * effect of the actions they describe, and an audit trail nobody can edit through the app is
 * worth more than one that is convenient to correct.
 */
const { listActivity } = require("./activity-core");
const { issueKey, ticketUrl } = require("../jira/jira-core");
const { DATASET } = require("../bigquery/bq-core");
const { TABLES } = require("../bigquery/field-maps");

// Where these rows actually live, so the page can link admins straight to the table in the
// BigQuery console. Admin-only like the rows themselves; project is absent if it isn't configured.
const storage = () => ({ project: process.env.GOOGLE_CLOUD_PROJECT || "", dataset: DATASET, table: TABLES.activity_log.bqTable });

const ok = body => ({ status: 200, body });
const fail = (status, error) => ({ status, body: { error } });

/** Newest first. `rec.createdTime` is a harmless leftover fallback from the pre-BigQuery record
 *  shape — current records never carry it, so this always resolves from "Logged At". */
const loggedAt = rec => String((rec.fields || {})["Logged At"] || rec.createdTime || "");

// Rows logged by the Jira resolution webhook (see licenses-handlers.js handleResolved) name the
// requestor as the actor, but the ticket that resolved it only appears as text — "Resolved in
// IO-73888" — in Details. Derive the browse URL from that text at read time, rather than storing
// it, so the link works for every row already in the table and needs no backfill or schema
// change. Older rows (written before "By" was the requestor) instead carried "Jira IO-73888" as
// the Actor Name itself; both are checked so history keeps its link too.
const JIRA_ACTOR_RE = /^Jira\s+(.+)$/i;
const JIRA_DETAILS_RE = /Resolved in\s+(\S+)/i;
function withTicketLink(fields) {
  const fromActor = JIRA_ACTOR_RE.exec(String(fields["Actor Name"] || "").trim());
  const fromDetails = JIRA_DETAILS_RE.exec(String(fields["Details"] || ""));
  const raw = fromActor ? fromActor[1] : fromDetails ? fromDetails[1] : "";
  const key = raw ? issueKey(raw) : "";
  const url = key ? ticketUrl(key) : "";
  return url ? { ...fields, "Ticket Key": key, "Ticket URL": url } : fields;
}

async function handleList(me) {
  if (!me || !me.email) return fail(401, "not authenticated");
  // Not merely "not blocked": this names who did what to whose request across the whole
  // company, which is admin-only reading even though each row concerns one person.
  if (me.role !== "admin") return fail(403, "only admins can read the activity log");

  let records;
  try {
    records = await listActivity();
  } catch (e) {
    const why = (e && e.message) || String(e);
    // The table not existing yet is a setup state, not a server fault — say so plainly so the
    // page can explain itself instead of showing a generic failure.
    if (/NOT_FOUND|could not be found/i.test(why)) return ok({ records: [], missing: true, storage: storage() });
    return fail(502, why);
  }

  records.sort((a, b) => loggedAt(b).localeCompare(loggedAt(a)));
  return ok({ records: records.map(r => ({ id: r.id, fields: withTicketLink(r.fields || {}) })), missing: false, storage: storage() });
}

module.exports = { handleList };
