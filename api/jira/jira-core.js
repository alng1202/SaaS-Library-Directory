/** Local helpers for a Jira issue key/link — no Jira API calls, nothing here needs credentials. */

const cleanBase = () => String(process.env.JIRA_BASE_URL || "").trim().replace(/\/+$/, "");

function issueKey(value) {
  const key = String(value || "").trim().toUpperCase();
  return /^[A-Z][A-Z0-9_]*-\d+$/.test(key) ? key : "";
}

/** The browse URL for an issue, or "" when the key is invalid or JIRA_BASE_URL isn't set. */
function ticketUrl(value) {
  const key = issueKey(value);
  const base = cleanBase();
  return key && base ? `${base}/browse/${encodeURIComponent(key)}` : "";
}

module.exports = { issueKey, ticketUrl };
