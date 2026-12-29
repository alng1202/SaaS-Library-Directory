/**
 * Outbound notification transports.
 *
 * This module knows how to deliver a message, but nothing about request workflow wording.
 * Keeping transport here leaves notify-core.js responsible only for composing app and licence
 * notifications.
 */
const gmail = require("../gmail/gmail-core");

const origin = () => (process.env.APP_ORIGIN || "").replace(/\/+$/, "");
const link = path => (origin() ? origin() + path : path);
const requestLink = (kind, id) => link(`/my-requests?open=${encodeURIComponent(id)}&kind=${kind}`);

// Every network call is best-effort. Notification failure must not undo the workflow action.
async function attempt(label, fn) {
  try { return await fn(); }
  catch (e) {
    console.error(`[notify] ${label} failed: ${e && e.message ? e.message : e}`);
    return null;
  }
}

async function postJson(url, body, headers) {
  const r = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...(headers || {}) },
    body: JSON.stringify(body)
  });
  const raw = await r.text().catch(() => "");
  if (!r.ok) throw new Error(`${r.status} ${raw.slice(0, 200)}`);
  return raw;
}

/** Gmail is primary; Resend and SendGrid remain optional fallbacks for other installations. */
async function sendEmail({ to, subject, text }) {
  if (!to) return null;

  if (gmail.configured()) {
    return attempt(`email to ${to}`, async () => {
      await gmail.sendMail({ to, subject, text });
      return true;
    });
  }

  const from = process.env.MAIL_FROM;
  if (!from) return null;

  if (process.env.RESEND_API_KEY) {
    return attempt(`email to ${to}`, async () => {
      await postJson("https://api.resend.com/emails", { from, to: [to], subject, text },
        { Authorization: `Bearer ${process.env.RESEND_API_KEY}` });
      return true;
    });
  }
  if (process.env.SENDGRID_API_KEY) {
    return attempt(`email to ${to}`, async () => {
      await postJson("https://api.sendgrid.com/v3/mail/send", {
        personalizations: [{ to: [{ email: to }] }],
        from: parseFrom(from),
        subject,
        content: [{ type: "text/plain", value: text }]
      }, { Authorization: `Bearer ${process.env.SENDGRID_API_KEY}` });
      return true;
    });
  }
  return null;
}

function parseFrom(value) {
  const m = String(value).match(/^\s*(.*?)\s*<([^>]+)>\s*$/);
  return m ? { email: m[2], name: m[1] } : { email: String(value).trim() };
}

const configured = () => ({
  email: !!(gmail.configured()
    || (process.env.MAIL_FROM && (process.env.RESEND_API_KEY || process.env.SENDGRID_API_KEY))),
  helpdesk: gmail.configured() ? gmail.helpdeskAddress() : null
});

module.exports = {
  link, requestLink, sendEmail, configured
};
