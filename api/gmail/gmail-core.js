/**
 * SaaS Directory (demo) — email, delivered to a local outbox instead of Gmail.
 * Every message the app would send is appended to data/outbox.log and printed in the terminal,
 * so you can show the notification flow without a mail account. Same exports as the Gmail version.
 */
const fs = require("fs");
const path = require("path");

const SCOPE = "";
const OUTBOX = path.join(__dirname, "..", "..", "data", "outbox.log");
const DOMAIN = "northwind.example";

const defaultSender = () => (process.env.GMAIL_SENDER || `apps@${DOMAIN}`).trim();
const helpdeskAddress = () => (process.env.HELPDESK_EMAIL || `helpdesk@${DOMAIN}`).trim();
const configured = () => true;
const headerSafe = s => String(s == null ? "" : s).replace(/[\r\n]+/g, " ").trim();

function buildMime({ from, to, cc, subject, text }) {
  return [`From: ${from}`, `To: ${to}`, cc ? `Cc: ${cc}` : null, `Subject: ${headerSafe(subject)}`, "", text || ""]
    .filter(l => l !== null).join("\n");
}

async function sendMail({ to, cc, subject, text, html, as }) {
  if (!to) throw new Error("a recipient is required");
  const from = headerSafe(as) || defaultSender();
  const entry = `===== ${new Date().toISOString()} =====\n${buildMime({ from, to, cc, subject, text: text || html })}\n\n`;
  fs.mkdirSync(path.dirname(OUTBOX), { recursive: true });
  fs.appendFileSync(OUTBOX, entry);
  console.log(`[demo mail] to ${to}: ${subject} (saved in data/outbox.log)`);
  return { id: "demo-" + Date.now(), sentAs: from };
}

function messageIdFor(kind, recordId) {
  return `<cad-${kind}-${headerSafe(recordId).replace(/[^A-Za-z0-9_-]/g, "")}@${DOMAIN}>`;
}

module.exports = { sendMail, configured, helpdeskAddress, defaultSender, messageIdFor, buildMime, SCOPE };
