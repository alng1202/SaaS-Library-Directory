/**
 * Cloud App Directory — activity log (shared, dependency-free)
 * -------------------------------------------------------------
 * An append-only record of every administrative action, one row per event: approvals and
 * rejections on both request queues, and every add, edit and delete in the directory itself.
 *
 * WHY IT EXISTS. Two reasons, and the second is the stronger one:
 *
 *   1. The request rows carry "Reviewed By" and "Reviewed At", but those are mutable and hold
 *      only the LAST decision. A request rejected by one admin, appealed, then approved by
 *      another shows only the second — the rejection, and who made it, is gone.
 *
 *   2. Every BigQuery write in this app goes through one shared service-account identity, so
 *      BigQuery has no per-record revision history that attributes a change to a person. It can
 *      say a field changed; it can never say which person changed it. For directory edits and
 *      deletes, this table is the only place a human name is recorded at all.
 *
 * Writes are best-effort everywhere. The action being logged has already happened and already
 * been reported to whoever asked for it, so a logging failure must never turn a completed
 * operation into an error. It goes to stderr and nothing else.
 *
 * Data lives in BigQuery — table name and field mapping come from field-maps.js's
 * `activity_log` table config, not env vars.
 *
 *   GOOGLE_CLOUD_PROJECT — the GCP project holding the dataset
 *   GOOGLE_SA_KEY_FILE / GOOGLE_SA_KEY — same service-account key every other Google API here uses
 *
 * Node 18+ (global fetch). No dependencies.
 */
const { bigqueryTableClient } = require("../bigquery/bigquery-table");
const { messageIdFor } = require("../gmail/gmail-core");

const table = bigqueryTableClient("activity_log");

const listActivity = () => table.list();

// Action is a plain STRING column, so a new value writes fine without a schema change — but
// listing them here keeps the callers honest about what the vocabulary actually is.
const ACTIONS = {
  APPROVED: "Approved",
  REJECTED: "Rejected",
  MANAGER_APPROVED: "Manager approved",
  MANAGER_REJECTED: "Manager rejected",
  APP_ADDED: "App added",
  APP_EDITED: "App edited",
  APP_DELETED: "App deleted",
  ENTITY_ADDED: "Entity added",
  ENTITY_EDITED: "Entity edited",
  CATEGORY_ADDED: "Category added",
  CATEGORY_DELETED: "Category deleted",
  FOLDER_ADDED: "Folder added",
  FOLDER_EDITED: "Folder edited",
  FOLDER_DELETED: "Folder deleted",
  // Kept short like every other action label ("Approved", "App deleted") — the activity table's
  // Action column is a fixed width, and "Snapshot requested" was long enough to overflow into the
  // adjacent When column.
  SNAPSHOT_REQUESTED: "Snapshot",
  SNAPSHOT_DOWNLOADED: "Snapshot downloaded",
  SNAPSHOT_DELETED: "Snapshot deleted"
};

const AREAS = {
  LICENSE: "License request",
  NEW_APP: "New app request",
  DIRECTORY: "Directory",
  ENTITIES: "Entities",
  CATEGORIES: "Categories",
  FOLDERS: "Folders",
  EXPORTS: "Exports"
};

/**
 * A Gmail deep link to a request's email thread, built from the Message-ID its opening email
 * was sent under. Gmail's own threadId would be useless here — it is scoped to one mailbox —
 * whereas an RFC Message-ID is global, so rfc822msgid: finds the conversation in whichever
 * mailbox the reader has open. Only requests have threads; directory events pass no kind.
 */
function threadLink(kind, recordId) {
  if (!kind || !recordId) return "";
  return `https://mail.google.com/mail/u/0/#search/${encodeURIComponent("rfc822msgid:" + messageIdFor(kind, recordId))}`;
}

// Values worth not copying into a permanent log: internal-only commentary, and anything the
// app treats as restricted elsewhere. Diffs name the field but not the text. Pricing is here for
// a different reason: it is a JSON blob, so a truncated before/after would be unreadable noise.
const OPAQUE_FIELDS = new Set(["Admin Notes", "Notes", "Pricing", "Contract Pricing"]);

const short = (v, limit = 120) => {
  const s = Array.isArray(v) ? v.join(", ") : String(v == null ? "" : v);
  const clean = s.replace(/\s+/g, " ").trim();
  return clean.length > limit ? clean.slice(0, limit - 1) + "…" : clean;
};

/**
 * A human-readable diff of what an edit actually changed, as "Field: before → after".
 *
 * Only fields present in the incoming patch are considered, so untouched columns never appear.
 * This doesn't need to be lossless — it needs to be skimmable a year later by someone asking
 * "who changed this, and roughly to what".
 */
function describeChanges(before, after) {
  const b = before || {}, lines = [];
  for (const [key, next] of Object.entries(after || {})) {
    const prev = b[key];
    const same = Array.isArray(prev) && Array.isArray(next)
      ? prev.length === next.length && prev.every((v, i) => v === next[i])
      : String(prev == null ? "" : prev) === String(next == null ? "" : next);
    if (same) continue;
    // A cleared opaque field says so ("Pricing: cleared"), so a removal isn't mistaken for an edit.
    if (OPAQUE_FIELDS.has(key)) { lines.push(`${key}: ${next == null || next === "" ? "cleared" : "changed"}`); continue; }
    const from = short(prev) || "(empty)", to = short(next) || "(empty)";
    lines.push(`${key}: ${from} → ${to}`);
  }
  return lines.join("\n");
}

// A deleted app's log entry is the only trace left of it, but that's an argument for keeping the
// record's *identity* (who it was, roughly what it was for), not for dumping every field —
// descriptions, contact info, icon URLs and the rest are noise nobody re-reads a deletion log to
// see. App Name is skipped since it's already the row's Item.
const RECORD_SUMMARY_FIELDS = ["Vendor", "Category", "Subscription Model", "Approved", "Added to Okta", "Last Reviewed by InfoSec"];

/** A compact identity summary of a record about to be destroyed, so a delete leaves something behind. */
function describeRecord(fields) {
  const f = fields || {};
  return RECORD_SUMMARY_FIELDS
    .filter(key => f[key] !== "" && f[key] != null && !(Array.isArray(f[key]) && !f[key].length))
    .map(key => `${key}: ${short(f[key])}`)
    .join("\n");
}

/**
 * Append one event. Everything is copied as it stood at the moment it happened, so the log
 * stays readable even if the underlying record is later edited, renamed or deleted.
 */
async function logActivity({ action, area, item, recordId, kind, actorEmail, actorName, requestor, details, reason }) {
  // Keep one legacy field name for backward compatibility, but give reasons a stable line prefix
  // so the admin UI can present them separately from a record snapshot or field-by-field diff.
  const detailText = String(details || "").trim();
  const reasonText = String(reason || "").trim();
  const row = {
    "Logged At": new Date().toISOString(),
    "Action": action,
    "Area": area,
    "Item": String(item == null ? "" : item).trim(),
    "Record ID": String(recordId || ""),
    "Requestor": String(requestor || "").toLowerCase(),
    "Actor Email": String(actorEmail || "").toLowerCase(),
    "Actor Name": String(actorName || "").trim(),
    "Details": [detailText, reasonText ? `Reason: ${reasonText}` : ""].filter(Boolean).join("\n"),
    "Email Thread": threadLink(kind, recordId)
  };

  try {
    // Action and Area are plain STRING columns, so a new value writes fine as-is —
    // adding an event type later is a code change, not a schema migration.
    const rec = await table.create(row, { readBack: false });
    return { logged: true, id: rec.id };
  } catch (e) {
    const why = (e && e.message) || String(e);
    // A missing table and a permissions problem can both surface as a "not found"-shaped
    // BigQuery error, so don't claim to know which one it is — name both possibilities.
    const setup = /NOT_FOUND|could not be found/i.test(why);
    console.error(`[activity] ${setup ? "log table missing or not visible to this token — skipping" : "could not log"} `
      + `(${action} ${item || recordId}): ${why}`);
    return { logged: false, reason: why };
  }
}

module.exports = { logActivity, listActivity, threadLink, describeChanges, describeRecord, ACTIONS, AREAS };
