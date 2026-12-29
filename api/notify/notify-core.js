/**
 * Cloud App Library — workflow notification messages.
 *
 * This module composes request and decision messages. Delivery belongs to
 * notify-transports.js; helpdesk email rendering remains here because its structure is part of
 * the request workflow and Jira ticket contract.
 */
const gmail = require("../gmail/gmail-core");
const {
  link, requestLink, sendEmail, configured
} = require("./notify-transports");

// ── Workflow messages ────────────────────────────────────────────────────────
const money = n => `$${Number(n || 0).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

/**
 * A user submitted (or re-appealed) a request. Confirms to the requestor by email. Returns
 * { emailed } so the UI can tailor its confirmation copy.
 */
async function notifyNewRequest({ fields, isAppeal, appealReason, recordId }) {
  const vendor = fields["Vendor Name"] || "Untitled request";
  const total = money((fields["License Cost"] || 0) + (fields["Implementation Cost"] || 0) + (fields["Support Cost"] || 0));

  const emailed = await sendEmail({
    to: fields["Requestor Email"],
    subject: `Request received: ${vendor}`,
    text: [
      `Thanks — your request for ${vendor} has been ${isAppeal ? "re-submitted" : "received"}.`,
      ``,
      `It's now pending review by IT/InfoSec. You'll be notified once a decision is made.`,
      `Track its status here: ${link("/my-requests")}`,
      ``,
      `Estimated total cost: ${total}`
    ].join("\n")
  });

  return { emailed: !!emailed };
}


// ── Helpdesk hand-off ────────────────────────────────────────────────────────
// The helpdesk email is the request. It carries every answer from the form, so the queue
// never needs the directory open beside it, and it is addressed to two
// audiences at once: the helpdesk (who provisions) and the manager on Cc (who approves).
// Both a plain-text and an HTML rendering are built from the same rows — see buildMime().

const htmlEsc = s => String(s == null ? "" : s)
  .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

const given = v => {
  const s = String(v == null ? "" : v).trim();
  return s || null;
};

/**
 * The new-app table keeps its approver as one free-text "Manager" field
 * ("Ada Lovelace (ada@x.com)"), which resolves to { name, email } here so the email builders
 * never parse it themselves. An unparseable value still yields a name — the request reaches the
 * helpdesk without a Cc rather than not at all.
 *
 * The separate Manager Name / Manager Email columns are still read first. Those belonged to the
 * license table and nothing writes them now, but the branch costs one comparison and means a
 * record created before the license workflow was removed still renders with its approver.
 */
function managerOf(fields) {
  const split = given(fields["Manager Name"]) || given(fields["Manager Email"]);
  if (split) return { name: given(fields["Manager Name"]), email: given(fields["Manager Email"]) };

  const raw = String(fields["Manager"] == null ? "" : fields["Manager"]).trim();
  const paired = raw.match(/^(.*)\s\(([^()\s]+@[^()\s]+)\)\s*$/);
  if (paired) return { name: paired[1].trim(), email: paired[2].trim() };
  if (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(raw)) return { name: null, email: raw };
  return { name: raw || null, email: null };
}

/**
 * The one line that makes this email actionable rather than informational: the manager is
 * named, told they are on Cc, and told what "approved" looks like. Kept identical in both
 * renderings and echoed in the subject, because approval is what gates the work.
 *
 * `closing` is what the helpdesk should do meanwhile, which differs by workflow — a seat is
 * provisioned, a new app has to clear a security assessment first.
 */
function approvalAsk(manager, closing) {
  const who = manager.name || "the manager copied here";
  return `ACTION REQUIRED — ${who}${manager.email ? ` (${manager.email})` : ""} is copied on this email `
    + `and must approve this request. Manager: reply to this email with your approval or rejection — `
    + `a plain Reply reaches the helpdesk, so there is no need to Reply All. ${closing}`;
}


/**
 * Every fact from the licence form, grouped, as [heading, [[label, value], …]]. One structure drives
 * both the plain-text and the HTML rendering, so the two cannot drift apart.
 *
 * Shorter than newAppRequestSections below, and deliberately so: a seat request is not a security
 * assessment. The app was assessed on the way into the directory, so what the helpdesk needs here is
 * who the seat is for, who approves it, and whether the reclamation terms were acknowledged.
 *
 * The Reference row matters beyond being readable: it puts the record id into the ticket
 * description, which is what /api/licenses/resolved digs back out to know which seat a resolved
 * ticket belongs to. Removing it would break that webhook silently.
 */
function licenseRequestSections(fields, recordId) {
  const { name: manager, email: managerEmail } = managerOf(fields);
  const additionalNotes = given(fields["Additional Notes"]);
  return [
    ["Requested access", [
      ["App", given(fields["Requested App"])],
      ["Entity", given(fields["Entity"])]
    ]],
    // The seat holder and the person filing are separate fields on purpose — someone may file for a
    // report — so both are shown rather than collapsed into one "requestor" row.
    ["Who the seat is for", [
      ["Name (Okta)", given(fields["Okta Full Name"])],
      ["Email (Okta)", given(fields["Okta Email"])],
      ["Submitted by", given(fields["Requestor Email"])]
    ]],
    // textRows() drops empty values and a section with none left prints only its heading, so the
    // no-approval case states the fact rather than rendering an empty "Approval" block.
    ["Approval", managerEmail || manager
      ? [
          ["Manager", manager && managerEmail ? `${manager} <${managerEmail}>` : manager || managerEmail],
          ["Status", "Awaiting the manager's email reply"]
        ]
      : [
          ["Required", "No — this app is marked as not needing manager approval"],
          ["Status", "Nothing to wait for"]
        ]],
    ["Business justification", [
      ["Reason", given(fields["Business Reason"])],
      // Optional means absent, not a receipt row saying "(none)". The form keeps the box, but every
      // rendered receipt drops this row unless the requestor actually wrote something in it.
      ...(additionalNotes ? [["Additional notes", additionalNotes]] : [])
    ]],
    // Spelled out either way. "NOT acknowledged" should never reach the helpdesk — acknowledged() in
    // licenses-core refuses the write without it — so if it ever appears, that is the finding.
    ["Compliance", [
      ["Reclamation policy", fields["Policy Acknowledged"] ? "Acknowledged by the requestor" : "NOT acknowledged"]
    ]],
    referenceSection("license", recordId)
  ];
}

/**
 * The new-app questionnaire, in the order it's asked. This is the security assessment's input, so
 * the reviewer needs the data classification, the access scope and the cost in front of them to
 * triage it.
 */
function newAppRequestSections(fields, recordId) {
  const { name: manager, email: managerEmail } = managerOf(fields);
  const list = v => (Array.isArray(v) ? v.filter(Boolean).join(", ") : given(v));
  // "Other" answers are free text captured in a sibling column; fold them into the answer
  // rather than showing an empty "Other" row the reviewer has to cross-reference.
  const withOther = (v, other) => {
    const base = list(v);
    const extra = given(other);
    return base && extra ? `${base} — ${extra}` : base || extra;
  };
  const total = (fields["License Cost"] || 0) + (fields["Implementation Cost"] || 0) + (fields["Support Cost"] || 0);

  return [
    ["Requested software", [
      ["Vendor", given(fields["Vendor Name"])],
      ["Website", given(fields["Vendor Website"])],
      ["Tool owner", given(fields["Tool Owner"])],
      ["Vendor account rep", given(fields["Vendor Account Rep"]) || "(none given)"]
    ]],
    ["Who is asking", [
      ["Name", given(fields["Full Name"])],
      ["Submitted by", given(fields["Requestor Email"])],
      ["Entity", given(fields["Entity"])],
      ["Department", given(fields["Department"])]
    ]],
    ["Approval", [
      ["Manager", manager && managerEmail ? `${manager} <${managerEmail}>` : manager || managerEmail],
      ["Status", "Awaiting the manager's reply on this thread"]
    ]],
    ["Business purpose", [
      ["Purpose", given(fields["Business Purpose"])]
    ]],
    ["Security profile", [
      ["Data involved", list(fields["Data Types"])],
      ["Who needs access", withOther(fields["Access Scope"], fields["Access Scope Other"])],
      ["Okta sign-in", given(fields["Okta Sign-In"])],
      ["AI automation", withOther(fields["AI Automation"], fields["AI Automation Other"])],
      ["Connected AI systems", withOther(fields["AI Systems"], fields["AI Systems Other"]) || "(none)"]
    ]],
    ["Estimated cost", [
      ["License", money(fields["License Cost"])],
      ["Implementation", money(fields["Implementation Cost"])],
      ["Support", money(fields["Support Cost"])],
      ["Total", money(total)]
    ]],
    referenceSection("app", recordId)
  ];
}

// One row, not two. The raw record id and the full URL were redundant — the link already
// carries the id in ?open= — and between them they put a line of machine noise in front of
// the requestor and their manager. HTML gets a plain hyperlink; plain text still spells the
// id and URL out, since it has no anchors to hide them behind.
function referenceSection(kind, recordId) {
  return ["Reference", [
    ["Request", recordId ? {
      href: requestLink(kind, recordId),
      text: "Open this request in the directory",
      plain: `${recordId} · ${requestLink(kind, recordId)}`
    } : null]
  ]];
}

// Plain-text mail is read in fixed-width windows, so prose is hard-wrapped near 78 columns
// rather than left to the client — an unwrapped paragraph is what makes a text email look
// like machine output. The tabular rows below are deliberately left unwrapped.
function wrap(s, width = 78) {
  const out = [];
  let line = "";
  for (const word of String(s).split(/\s+/)) {
    if (line && (line + " " + word).length > width) { out.push(line); line = word; }
    else line = line ? `${line} ${word}` : word;
  }
  if (line) out.push(line);
  return out.join("\n");
}

// A value is either a string or a link — { href, text, plain } — so one section list can feed
// an anchor in HTML and something readable in plain text, where there are no anchors.
const plainValue = v => (v && typeof v === "object" ? (v.plain || v.href) : v);

// Column width is derived per section rather than fixed, so a label longer than the guess
// can't run into its own value — and a wrapped value keeps lining up under the column.
function textRows(rows) {
  const width = Math.max(...rows.map(([label]) => label.length)) + 3;
  return rows.map(([label, value]) =>
    `  ${(label + ":").padEnd(width)}${String(plainValue(value)).replace(/\n/g, "\n" + " ".repeat(width + 2))}`);
}

/**
 * The plain-text rendering. `intro` is prose; `sections` is the shared structure, so this and
 * the HTML below can't drift apart no matter which workflow is calling.
 */
function requestEmailText({ intro, ask, sections, signedBy }) {
  const out = ["Hi Helpdesk,", "", wrap(intro), "", wrap(ask), ""];
  for (const [heading, rows] of sections) {
    const present = rows.filter(([, v]) => v);
    if (!present.length) continue;
    out.push(heading.toUpperCase(), ...textRows(present), "");
  }
  out.push("Thanks,", signedBy || "the requestor", "",
    "— Sent by the Cloud App Library on submission. BigQuery remains the system of record.");
  return out.join("\n");
}

/**
 * ONE flat two-column table, and every label/value pair is a real <td> pair.
 *
 * This is not a stylistic choice. The helpdesk runs a ticketing system that re-renders
 * inbound HTML through a sanitizer, and sanitizers drop layout CSS — an earlier version
 * used `display:inline-block; min-width:160px` on a label span to fake a column, and the
 * ticket came out reading "AppAdobe" and "Reasonfor work" because both declarations were
 * stripped and nothing separated the label from its value. Table cells survive; CSS-faked
 * columns don't. Nested tables get flattened into stray empty cells, so there is exactly
 * one table here and prose spans it with colspan="2".
 *
 * Keep to what every mail client and sanitizer understands: table cells, width attributes,
 * colors, font/padding. No flex, no grid, no display overrides, no positioning.
 */
const FONT = "-apple-system,Segoe UI,Helvetica,Arial,sans-serif";

// The banner above the ask. Defaults to the manager-approval notice, which is right for a new-app
// request and for a seat on an app that needs sign-off. Callers with no approver on the thread must
// override it — a banner demanding an approval nobody was asked for leaves the helpdesk waiting.
const DEFAULT_ASK_TITLE = "ACTION REQUIRED — MANAGER APPROVAL";

function requestEmailHtml({ introHtml, ask, sections, signedBy, askTitle }) {
  const prose = (content, pad = "0 0 14px 0") =>
    `<tr><td colspan="2" style="padding:${pad};font:14px/1.6 ${FONT};color:#111827">${content}</td></tr>`;

  const section = ([heading, rows]) => {
    const present = rows.filter(([, v]) => v);
    if (!present.length) return "";
    return `<tr><td colspan="2" style="padding:20px 0 7px 0;border-bottom:1px solid #e5e7eb;`
      + `font:bold 12px/1.4 ${FONT};letter-spacing:.06em;color:#6b7280">${htmlEsc(heading).toUpperCase()}</td></tr>`
      + present.map(([label, value]) => {
        const v = value && typeof value === "object"
          ? `<a href="${htmlEsc(value.href)}" style="color:#1a56db">${htmlEsc(value.text || value.href)}</a>`
          : htmlEsc(value).replace(/\n/g, "<br>");
        return `<tr>`
          + `<td width="170" valign="top" style="padding:9px 16px 0 0;font:14px/1.5 ${FONT};color:#6b7280;white-space:nowrap">${htmlEsc(label)}</td>`
          + `<td valign="top" style="padding:9px 0 0 0;font:14px/1.5 ${FONT};color:#111827">${v}</td>`
          + `</tr>`;
      }).join("");
  };

  return `<table cellpadding="0" cellspacing="0" border="0" width="100%" style="max-width:640px;font:14px/1.6 ${FONT};color:#111827">
  ${prose("Hi Helpdesk,")}
  ${prose(introHtml, "0 0 16px 0")}
  <tr><td colspan="2" style="padding:13px 16px;background:#fffbeb;border:1px solid #fcd34d;font:14px/1.6 ${FONT};color:#78350f">
    <strong>${htmlEsc(askTitle || DEFAULT_ASK_TITLE)}</strong><br>
    ${htmlEsc(ask.replace(/^ACTION REQUIRED — /, ""))}
  </td></tr>
  ${sections.map(section).join("\n  ")}
  ${prose(`Thanks,<br>${htmlEsc(signedBy || "the requestor")}`, "26px 0 0 0")}
  <tr><td colspan="2" style="padding:14px 0 0 0;border-top:1px solid #e5e7eb;font:12px/1.5 ${FONT};color:#6b7280">
    Sent by the Cloud App Library on submission. BigQuery remains the system of record.
  </td></tr>
</table>`;
}

/**
 * File the request with the helpdesk by email, so IT works it in the mailbox it already
 * lives in while BigQuery stays the system of record.
 *
 *   From:  the requestor  — the Gmail API impersonates their mailbox, so this is a real
 *          email from the person who wants the seat, not a robot notice about them. Replies
 *          reach them, and it lands in their Sent folder as their own paper trail.
 *   Cc:    their manager  — the approval has to happen in the same thread the helpdesk is
 *          reading, otherwise IT is waiting on a conversation it can't see.
 *
 * Best-effort by design: the requestor's submission already succeeded, so a Gmail outage
 * must not fail it. The failure is logged and reported back in the response instead.
 */
/**
 */
async function sendHelpdeskEmail({ label, recordId, requestor, subject, intro, introHtml, ask, sections, cc, messageId, askTitle }) {
  const to = gmail.helpdeskAddress();
  if (!gmail.configured()) return { sent: false, to, cc, reason: "Gmail is not configured" };

  const body = { intro, introHtml, ask, sections, signedBy: requestor, askTitle };
  // The manager's approval is worthless if the helpdesk can't see it, and the first real test
  // of this had a manager press Reply — the default button — which sent the approval to the
  // requestor alone. Reply-To makes plain Reply do the right thing, so the flow no longer
  // depends on everyone choosing Reply All every time.
  const replyTo = [to, requestor].filter(Boolean).join(", ");
  try {
    const { sentAs } = await gmail.sendMail({
      as: requestor, to, cc, subject, messageId, replyTo,
      text: requestEmailText(body),
      html: requestEmailHtml(body)
    });
    return { sent: true, to, cc, sentAs };
  } catch (e) {
    console.error(`[notify] helpdesk email failed for ${label} ${recordId}: ${e && e.message ? e.message : e}`);
    return { sent: false, to, cc, reason: String((e && e.message) || e) };
  }
}


const newAppSubject = fields =>
  `New app request: ${given(fields["Vendor Name"]) || "a new app"} — manager approval needed`;

/**
 * A seat request is a complete handoff to Slack, through Helpdesk bot. There is no form any more:
 * the directory records only who asked (and which app, when they started from one), and Helpdesk
 * Helpdesk collects everything else — seat holder, entity, reason, approval — in the conversation.
 *
 * So the note is deliberately short: the ask and the Reference row. The Reference is
 * the part that matters — it is what lets POST /api/licenses/ticket link the ticket Helpdesk bot
 * eventually files back to this record, once Jira Automation on that side calls it.
 */
function licenseHandoffPrompt(fields, recordId) {
  const app = given(fields["Requested App"]);
  // First line only: the Requested by / Reference block used to follow, but it pasted as noise.
  return app ? `I'd like to request a ${app} license.` : "I'd like to request a software license.";
}

/**
 * The note a requestor pastes into Helpdesk bot after filling in the seat form, so Helpdesk starts with
 * everything the form asked instead of asking it all again. Plain text, one fact per line, because it
 * is pasted into a Slack DM and Helpdesk reads it like a message from a person.
 *
 * `records` is every seat the form filed (one per person, all sharing app, entity, reason and
 * approver). Each seat keeps its own Reference: that is how the ticket Helpdesk files is linked back to
 * its record (see locateRecordId in licenses-handlers.js).
 */
function licenseFormHandoffPrompt(records) {
  const list = (records || []).filter(r => r && r.fields);
  if (!list.length) return licenseHandoffPrompt({}, "");
  const f = list[0].fields;
  const app = given(f["Requested App"]) || "a software";
  const seat = r => {
    const name = given(r.fields["Okta Full Name"]), email = given(r.fields["Okta Email"]);
    return `${name && email ? `${name} (${email})` : name || email || "unknown"}, Reference ${r.id}`;
  };
  const manager = managerOf(f);
  const lines = [
    `I'd like to request ${list.length > 1 ? `${list.length} ${app} licenses` : `a ${app} license`}.`,
    "",
    ...(list.length > 1
      ? ["Seats for:", ...list.map(r => `- ${seat(r)}`)]
      : [`Seat for: ${seat(list[0])}`]),
    `Entity: ${given(f["Entity"]) || "not given"}`,
    `Business reason: ${given(f["Business Reason"]) || "not given"}`,
    ...(given(f["Additional Notes"]) ? [`Additional notes: ${given(f["Additional Notes"])}`] : []),
    manager.email
      ? `Manager approval: ${manager.name ? `${manager.name} (${manager.email})` : manager.email}`
      : "Manager approval: not required for this app",
    `Requested by: ${given(f["Requestor Email"]) || "unknown"}`
  ];
  return lines.join("\n");
}

/**
 * The subject line, which becomes the ticket SUMMARY once the helpdesk mailbox turns this into a
 * request:
 *
 *   Software Request - Anthropic [bq_EFYX1buVZ2AYaF0k]
 *
 * The app and the record reference, nothing else. Jira already records the seat holder's email and
 * the description names them, so repeating either in the summary is noise. The record reference is
 * enough to make every person's subject unique, preventing same-app messages from merging while also
 * giving Jira Automation a stable key for the one-ticket-to-one-seat mapping. No approval status
 * either: status belongs in the body where it cannot break an automation match.
 *
 * The reference is the exception to that rule, and it earns the exception: it is what lets a Jira
 * notification be traced back to a record at all. See subjectRef() below for why the body's copy of
 * it is not enough.
 *
 * Which makes the format load-bearing: the "Software Request - " prefix is what the automation rules
 * key on to set the request type and add the `access-request` label. Changing it stops both silently.
 */
const licenseSubject = (fields, recordId) =>
  `Software Request - ${given(fields["Requested App"]) || "an app"}${subjectRef(recordId)}`;

/**
 * The record reference appended to a licence subject, as ` [bq_XXXXXXXXXXXXXXXX]` — or "" when
 * there is no id to append, so a caller without one still gets a valid subject.
 *
 * WHY THE SUBJECT AND NOT THE BODY. The body already carries "Reference bq_XXXX." and Jira
 * keeps it in the ticket description. Keeping the same reference in the summary makes the Jira
 * Automation rule easy to inspect and lets it send the exact record id back in its webhook.
 *
 * ASCII ONLY, DELIBERATELY. A prettier separator ("· bq_XXXX") would push the subject outside
 * printable ASCII, and encodeHeader() in gmail-core then RFC 2047-encodes the WHOLE subject to
 * `=?UTF-8?B?...?=`. Jira's automation rules match on the "Software Request - " prefix, which
 * no longer appears literally once that happens — so a cosmetic choice would silently stop the
 * request typing and the access-request label. Square brackets keep it 7-bit and unencoded.
 *
 * The suffix goes AFTER the app name so the load-bearing prefix is untouched. See the
 * licenseSubject comment above for what depends on that prefix.
 */
// The shape generateId() in bq-core.js mints.
const RECORD_ID_RE = /^bq_[A-Za-z0-9_-]{16}$/;
const subjectRef = recordId => {
  const id = String(recordId == null ? "" : recordId).trim();
  return RECORD_ID_RE.test(id) ? ` [${id}]` : "";
};

/**
 * A seat on an app the directory already carries.
 *
 * The manager IS Cc'd here and the ask IS the approval notice, which is the difference from the
 * new-app hand-off below: a seat needs a named person to sign off, and licenses-core refuses a
 * manager address equal to the requestor's so that sign-off cannot be self-issued.
 */
function emailHelpdeskLicenseRequest({ fields, recordId, profile = {} }) {
  const app = given(fields["Requested App"]) || "an app";
  // The seat holder's name, preferring the form and falling back to the staff directory — the lookup
  // is what fills it in when the form was not asked for it.
  const seatFor = given(fields["Okta Full Name"]) || profile.name
    || given(fields["Okta Email"]) || "a user";
  const manager = managerOf(fields);
  // Per-app, from `Requires Manager Approval`. A record with no Manager Email was never asked for one
  // — licenses-core drops the fields rather than storing them blank — so their absence is the signal,
  // not a gap to paper over.
  const needsApproval = !!manager.email;

  return sendHelpdeskEmail({
    label: "license request",
    recordId,
    requestor: given(fields["Requestor Email"]),
    cc: needsApproval ? manager.email : undefined,
    messageId: gmail.messageIdFor("license", recordId),
    subject: licenseSubject(fields, recordId),
    intro: `I'd like to request a ${app} license for ${seatFor}, submitted through the Cloud App Library.`,
    introHtml: `I&rsquo;d like to request a <strong>${htmlEsc(app)}</strong> license for `
      + `<strong>${htmlEsc(seatFor)}</strong>, submitted through the Cloud App Library.`,
    ask: needsApproval
      ? approvalAsk(manager, "Helpdesk: please hold provisioning until that reply arrives on this thread.")
      : `Helpdesk: ${app} is marked as not needing manager approval.`,
    // The banner is the manager-approval notice by default. Nobody was asked to approve this one, so
    // heading it ACTION REQUIRED — MANAGER APPROVAL would send the helpdesk looking for a reply that
    // is never coming.
    ...(needsApproval ? {} : { askTitle: "SOFTWARE REQUEST — NO APPROVAL NEEDED" }),
    sections: licenseRequestSections(fields, recordId)
  });
}

/**
 * Software the directory doesn't carry yet. Same hand-off, different ask: nobody can be
 * provisioned until the app itself clears a security assessment, so the closing line points
 * at that rather than at a seat.
 */
function emailHelpdeskNewAppRequest({ fields, recordId }) {
  const vendor = given(fields["Vendor Name"]) || "a new app";
  const manager = managerOf(fields);
  return sendHelpdeskEmail({
    label: "new-app request",
    recordId,
    requestor: given(fields["Requestor Email"]),
    cc: manager.email || undefined,
    messageId: gmail.messageIdFor("app", recordId),
    subject: newAppSubject(fields),
    intro: `I'd like to request ${vendor}, which isn't in the Cloud App Library yet. `
      + `Submitted through the library, so the security assessment can start from the answers below.`,
    introHtml: `I&rsquo;d like to request <strong>${htmlEsc(vendor)}</strong>, which isn&rsquo;t in the `
      + `Cloud App Library yet. Submitted through the library, so the security assessment can start `
      + `from the answers below.`,
    ask: approvalAsk(manager, "Helpdesk: this is software we don't have yet, so it needs a security assessment before it can be approved."),
    sections: newAppRequestSections(fields, recordId)
  });
}

module.exports = {
  notifyNewRequest,
  emailHelpdeskLicenseRequest,
  licenseHandoffPrompt,
  licenseFormHandoffPrompt,
  licenseRequestSections,
  emailHelpdeskNewAppRequest,
  sendEmail, configured
};
