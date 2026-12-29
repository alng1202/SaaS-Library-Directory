/** Import an approved VSAQ Jira issue into the New App Requests admin queue. */

const crypto = require("crypto");
const jira = require("./jira-core");
const requests = require("../requests/requests-core");

// Every ticket title the importer accepts. Jira has used both: the older long form, and the shorter
// "Approved - VSAQ Request - <App>" seen from PSA-2187 (TES) onward. Add new forms here.
const EXPECTED_SUMMARIES = [
  "SaaS Review Completed - Approved - VSAQ Request",
  "Approved - VSAQ Request"
];
const EXPECTED_SUMMARY = EXPECTED_SUMMARIES[0];
const locks = new Map();

const ok = body => ({ status: 200, body });
const fail = (status, error) => ({ status, body: { error } });

function authorize(headers) {
  const expected = String(process.env.JIRA_WEBHOOK_SECRET || "");
  if (!expected) return fail(503, "webhook is not configured");
  const offered = String((headers || {})["x-webhook-secret"] || "");
  const matches = offered.length === expected.length && offered.length > 0
    && crypto.timingSafeEqual(Buffer.from(offered), Buffer.from(expected));
  return matches ? null : fail(401, "unauthorized");
}

function labelKey(value) {
  return String(value || "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
}

function plainText(value) {
  return String(value || "")
    .replace(/\\r\\n|\\n|\\r/g, "\n")
    .replace(/<br\s*\/?>|<\/p>|<\/div>|<\/li>|<\/h[1-6]>/gi, "\n")
    .replace(/<[^>]+>/g, "")
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&#(?:39|x27);/gi, "'");
}

/** Parse the stable two-column plain-text format Jira receives from the VSAQ email. */
function labeledValues(text) {
  const values = new Map();
  for (const rawLine of plainText(text).split(/\r?\n/)) {
    const line = rawLine.trim();
    const match = /^([^:]{2,200}):\s*(.+)$/.exec(line);
    if (!match) continue;
    const key = labelKey(match[1]);
    if (key && !values.has(key)) values.set(key, match[2].trim());
  }
  return values;
}

const first = (values, labels) => {
  for (const label of labels) {
    const value = values.get(labelKey(label));
    if (value) return value;
  }
  return "";
};

const normalizedWords = value =>
  String(value || "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim().replace(/\s+/g, " ");

function appNameFromSummary(summary) {
  const match = /(?:^|[^a-z0-9])approved[^a-z0-9]+vsaq\s+request[^a-z0-9]*(.+)$/i
    .exec(String(summary || "").trim());
  return match ? match[1].trim() : "";
}

function safeUrl(value) {
  const raw = String(value || "").trim();
  if (!raw) return "";
  try {
    const url = new URL(/^https?:\/\//i.test(raw) ? raw : `https://${raw}`);
    return /^https?:$/.test(url.protocol) ? url.href : "";
  } catch (e) { return ""; }
}

// The ticket link the Automation rule sent, or one built from JIRA_BASE_URL. An empty {{baseUrl}}
// smart value arrives as "/browse/IO-123", which safeUrl() would turn into "https://browse/IO-123";
// a URL whose host has no dot is that kind of leftover, not a real Jira site.
function jiraTicketUrl(issueUrl, key) {
  const sent = safeUrl(issueUrl);
  if (sent && new URL(sent).hostname.includes(".")) return sent;
  return jira.ticketUrl(key);
}

function urlFromText(value) {
  const text = String(value || "");
  const cleanMatch = match => match
    ? safeUrl(match[0].replace(/\\\//g, "/").replace(/[),.;]+$/, ""))
    : "";
  // Jira rich text may put markup or ADF JSON between the label and linked URL.
  const labeled = /(?:vendor\s+website|app\s+url|website)[\s\S]{0,1000}?https?:\\?\/\\?\/[^\s<>"']+/i.exec(text);
  if (labeled) {
    const url = /https?:\\?\/\\?\/[^\s<>"']+/i.exec(labeled[0]);
    if (url) return cleanMatch(url);
  }
  const anywhere = /https?:\\?\/\\?\/[^\s<>"']+/i.exec(text);
  return cleanMatch(anywhere);
}

function canonicalOne(value, options, fallback = "") {
  const normalized = normalizedWords(value);
  return options.find(option => normalizedWords(option) === normalized) || fallback;
}

function selections(value, options) {
  const raw = String(value || "").split(/[,;]|\band\b|\//i).map(item => item.trim()).filter(Boolean);
  const picked = [];
  for (const item of raw) {
    const exact = canonicalOne(item, options);
    const contained = options.find(option => normalizedWords(item).includes(normalizedWords(option)));
    const match = exact || contained;
    if (match && !picked.includes(match)) picked.push(match);
  }
  return picked;
}

function costFromText(value) {
  const raw = String(value || "").trim();
  if (!raw || /^(included|free|none|n\/a|not applicable)$/i.test(raw)) return 0;
  const match = /\$?\s*([\d,.]+)\s*([km])?/i.exec(raw);
  if (!match) return 0;
  const amount = Number(match[1].replace(/,/g, ""));
  const multiplier = /^k$/i.test(match[2] || "") ? 1000 : /^m$/i.test(match[2] || "") ? 1000000 : 1;
  return Number.isFinite(amount) ? amount * multiplier : 0;
}

function buildFields(bundle) {
  const fields = bundle.fields || {};
  const comments = Array.isArray(bundle.comments) ? bundle.comments : [];
  const combined = [bundle.description, ...comments.map(comment => comment.body)].filter(Boolean).join("\n");
  const values = labeledValues(combined);
  const name = first(values, ["App", "App Name", "Application", "Requested App", "Vendor Name", "Vendor"])
    || appNameFromSummary(fields.summary);
  const appUrl = safeUrl(first(values, ["App URL", "Website", "Vendor Website", "URL"]))
    || urlFromText(bundle.description)
    || urlFromText(comments.map(comment => comment.body).join("\n"));
  if (!name) {
    const error = new Error("No app name was found in the Jira description or comments (expected a label such as Vendor: or App:)");
    error.status = 422;
    throw error;
  }
  if (!appUrl) {
    const error = new Error("No valid app website was found in the Jira description or comments (expected Website: or App URL:)");
    error.status = 422;
    throw error;
  }

  const ticketUrl = jiraTicketUrl(bundle.issueUrl, bundle.key);
  const oktaRaw = first(values, [
    "Okta Sign-In", "Added to Okta",
    "Will users sign in with their Okta credentials to use this tool?"
  ]);
  const dataTypes = selections(first(values, ["Data Type Involved", "Data Types"]), requests.DATA_TYPES);
  const accessRaw = first(values, ["Who will need access to this tool?", "Access Scope"]);
  const accessScope = selections(accessRaw, requests.ACCESS_SCOPES);
  if (!accessScope.length && accessRaw) accessScope.push("Other");
  const aiRaw = first(values, ["Do you plan to connect this tool with any AI automation platform?", "AI Automation"]);
  const aiAutomation = canonicalOne(aiRaw, requests.AI_ANSWERS, aiRaw ? "Other" : "No");
  const aiSystemsRaw = first(values, ["If yes, which systems or applications will it connect to?", "AI Systems"]);
  const aiSystems = selections(aiSystemsRaw, requests.AI_SYSTEMS.filter(option => option !== "Other"));
  if (aiAutomation === "Yes" && aiSystemsRaw && !aiSystems.length) aiSystems.push("Other");
  const licenseRaw = first(values, ["License Cost"]);
  const implementationRaw = first(values, ["Implementation Cost"]);
  const supportRaw = first(values, ["Support Cost"]);
  const context = [
    `Imported automatically from ${bundle.key} after the VSAQ approval ticket resolved.`,
    ...(ticketUrl ? [`Jira ticket: ${ticketUrl}`] : [`Jira ticket: ${bundle.key}`]),
    "",
    "JIRA DESCRIPTION",
    bundle.description || "(empty)",
    ...comments.flatMap(comment => ["", `COMMENT — ${comment.author}${comment.created ? ` — ${comment.created}` : ""}`, comment.body])
  ].join("\n").slice(0, 50000);

  return {
    "Vendor Name": name.slice(0, 500),
    "Status": requests.STATUS.PENDING,
    "Requestor Email": first(values, ["Email", "Requestor Email"]).toLowerCase().slice(0, 500),
    "Full Name": first(values, ["Name", "Full Name"]).slice(0, 500),
    "Entity": first(values, ["Entity"]).slice(0, 500),
    "Department": first(values, ["Department"]).slice(0, 500),
    "Manager": first(values, ["Manager"]).slice(0, 500),
    "Vendor Website": appUrl,
    "Business Purpose": first(values, ["Business Purpose", "Purpose"]).slice(0, 2000),
    "Tool Owner": first(values, ["Vendor/Tool Owner", "Tool Owner"]).slice(0, 500),
    "Vendor Account Rep": first(values, ["Vendor Account Representative", "Vendor Account Rep"]).slice(0, 500),
    "Data Types": dataTypes,
    "Access Scope": accessScope,
    "Access Scope Other": accessScope.includes("Other") ? accessRaw.slice(0, 500) : "",
    "Okta Sign-In": canonicalOne(oktaRaw, requests.OKTA_ANSWERS, "Not sure"),
    "AI Automation": aiAutomation,
    "AI Automation Other": aiAutomation === "Other" ? aiRaw.slice(0, 500) : "",
    "AI Systems": aiSystems,
    "AI Systems Other": aiSystems.includes("Other") ? aiSystemsRaw.slice(0, 500) : "",
    "License Cost": costFromText(licenseRaw),
    "Implementation Cost": costFromText(implementationRaw),
    "Support Cost": costFromText(supportRaw),
    "Submission Count": 1,
    "Decision Seen": true,
    "Admin Notes": context
  };
}

function resolved(fields) {
  const resolution = fields && fields.resolution;
  const status = fields && fields.status;
  const statusName = status && typeof status === "object" ? status.name : status;
  const statusCategory = status && typeof status === "object" ? status.statusCategory : null;
  return Boolean(
    (resolution && (resolution.name || resolution))
    || (statusCategory && statusCategory.key === "done")
    || /^(resolved|done|closed)$/i.test(String(statusName || "").trim())
  );
}

/** Normalize the flat JSON body emitted by Jira Automation. No Jira API call is made. */
function bundleFromWebhook(body) {
  const b = body && typeof body === "object" ? body : {};
  const issue = b.issue && typeof b.issue === "object" ? b.issue : {};
  const issueFields = issue.fields && typeof issue.fields === "object" ? issue.fields : {};
  const key = jira.issueKey(b.issueKey || b.key || issue.key);
  const comments = Array.isArray(b.comments)
    ? b.comments.map(comment => typeof comment === "string"
      ? { author: "Jira", created: "", body: comment }
      : {
          author: String((comment || {}).author || "Jira"),
          created: String((comment || {}).created || ""),
          body: String((comment || {}).body || "")
        }).filter(comment => comment.body.trim())
    : (b.comments ? [{ author: "Jira", created: "", body: String(b.comments) }] : []);

  return {
    key,
    issueUrl: String(b.issueUrl || b.ticketUrl || b.url || ""),
    description: String(b.description || issueFields.description || ""),
    comments,
    fields: {
      summary: b.summary || issueFields.summary || "",
      resolution: b.resolution || issueFields.resolution || null,
      resolutiondate: b.resolutionDate || b.resolutiondate || issueFields.resolutiondate || "",
      status: b.status || issueFields.status || null
    }
  };
}

function sameTicket(record, key) {
  const notes = String(((record || {}).fields || {})["Admin Notes"] || "");
  return new RegExp(`(?:^|[^A-Z0-9_])${key.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?:$|[^0-9])`, "i").test(notes);
}

// Whole words only, and never after "not": the short form is a substring of "Not Approved - VSAQ
// Request", which must stay out.
const summaryMatches = summary => {
  const words = ` ${normalizedWords(summary)} `;
  return EXPECTED_SUMMARIES.some(expected => {
    const at = words.indexOf(` ${normalizedWords(expected)} `);
    return at >= 0 && !words.slice(0, at + 1).endsWith(" not ");
  });
};

async function importBundle(bundle) {
  const summary = String(bundle.fields.summary || "").trim();
  if (!summaryMatches(summary)) {
    return fail(409, `ignored: summary must contain one of ${EXPECTED_SUMMARIES.map(x => `"${x}"`).join(", ")}`);
  }
  if (!resolved(bundle.fields)) return fail(409, "ignored: Jira issue is not resolved");

  const existing = (await requests.listRequests()).find(record => sameTicket(record, bundle.key));
  if (existing) return ok({
    created: false, duplicate: true, issueKey: bundle.key,
    record: { id: existing.id, name: (existing.fields || {})["Vendor Name"] || "" }
  });

  const created = await requests.createRequest(buildFields(bundle));
  // Do not echo Admin Notes into Jira Automation's audit log response.
  return ok({
    created: true, duplicate: false, issueKey: bundle.key,
    record: { id: created.id, name: (created.fields || {})["Vendor Name"] || "" }
  });
}

async function handle(headers, body) {
  const denied = authorize(headers);
  if (denied) return denied;
  const bundle = bundleFromWebhook(body);
  const key = bundle.key;
  if (!key) return fail(400, "issueKey is required");

  // Serialize retries for the same issue within a running instance.
  if (locks.has(key)) return locks.get(key);
  const work = importBundle(bundle).finally(() => locks.delete(key));
  locks.set(key, work);
  return work;
}

module.exports = { EXPECTED_SUMMARY, EXPECTED_SUMMARIES, authorize, plainText, labeledValues, appNameFromSummary, urlFromText, costFromText, buildFields, resolved, sameTicket, summaryMatches, bundleFromWebhook, handle };
