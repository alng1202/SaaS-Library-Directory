/**
 * Cloud App Directory — Google service-account access tokens (dependency-free)
 * ---------------------------------------------------------------------------
 * One place that turns the service-account JSON key into an OAuth access token via
 * domain-wide delegation, so every Google API the app talks to (Admin SDK for group
 * membership, Gmail for helpdesk mail) shares the same key loading, JWT signing, and
 * token caching instead of re-implementing it per caller.
 *
 * Env vars (server-side secrets — never shipped to the browser):
 *   GOOGLE_SA_KEY_FILE   path to the downloaded service-account JSON key, OR
 *   GOOGLE_SA_KEY        the JSON key contents inline (alternative to the file)
 *   GOOGLE_SA_SUBJECT    the Workspace user the SA impersonates. Defaults to the key's
 *                        client_email, but delegation almost always requires a real user.
 *
 * IMPORTANT: every scope used here must be authorized for the SA's client ID in the
 * Google Admin console (Security → API controls → Domain-wide delegation). A scope that
 * isn't listed there fails the token exchange with "unauthorized_client" — the key and the
 * subject can both be perfect and it will still fail until the scope is added.
 *
 * Node 18+ (global fetch, base64url, crypto). No dependencies.
 */
const crypto = require("crypto");
const fs = require("fs");

const TOKEN_URL = "https://oauth2.googleapis.com/token";

let _keyCache = null;             // parsed service-account key
const _tokens = new Map();        // `${subject}|${scope}` → { access_token, expEpoch }

function b64url(buf) {
  return Buffer.from(buf).toString("base64url");
}

// Load + parse the service-account JSON key from a file path or inline env var.
function loadKey() {
  if (_keyCache) return _keyCache;
  let raw = process.env.GOOGLE_SA_KEY;
  if (!raw && process.env.GOOGLE_SA_KEY_FILE) raw = fs.readFileSync(process.env.GOOGLE_SA_KEY_FILE, "utf8");
  if (!raw) throw new Error("service account key not set — set GOOGLE_SA_KEY_FILE (path to the JSON key) or GOOGLE_SA_KEY (inline JSON)");
  let key;
  try { key = JSON.parse(raw); } catch (e) { throw new Error("service account key is not valid JSON"); }
  if (!key.client_email || !key.private_key) throw new Error("service account key missing client_email / private_key");
  key.private_key = key.private_key.replace(/\\n/g, "\n"); // tolerate escaped newlines from env vars
  _keyCache = key;
  return key;
}

/** True when a service-account key is available at all — cheap, no network, no throw. */
function hasKey() {
  return Boolean(process.env.GOOGLE_SA_KEY || process.env.GOOGLE_SA_KEY_FILE);
}

/**
 * getAccessToken(scope, subject?) → Promise<string>
 *
 * Cached per (subject, scope) and refreshed ~1 min before expiry. Tokens are scope-bound,
 * so Gmail and the Directory API each hold their own — reusing one token across scopes
 * would 403 on whichever scope wasn't requested.
 */
async function getAccessToken(scope, subject) {
  if (!scope) throw new Error("scope is required");
  const key = loadKey();
  const sub = subject || process.env.GOOGLE_SA_SUBJECT || key.client_email;
  const cacheKey = `${sub}|${scope}`;

  const now = Math.floor(Date.now() / 1000);
  const cached = _tokens.get(cacheKey);
  if (cached && cached.expEpoch - 60 > now) return cached.access_token;

  const header = { alg: "RS256", typ: "JWT" };
  const claims = { iss: key.client_email, sub, scope, aud: TOKEN_URL, iat: now, exp: now + 3600 };
  const signingInput = `${b64url(JSON.stringify(header))}.${b64url(JSON.stringify(claims))}`;
  const signature = crypto.createSign("RSA-SHA256").update(signingInput).sign(key.private_key);
  const jwt = `${signingInput}.${b64url(signature)}`;

  const r = await fetch(TOKEN_URL, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer", assertion: jwt })
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok || !j.access_token) {
    throw new Error(`Google token exchange failed (${r.status}): ${j.error_description || j.error || "unknown"}. ` +
      `Check that domain-wide delegation is authorized for this service account with the scope ${scope}, ` +
      `and that ${sub} is a real Workspace user.`);
  }
  const token = { access_token: j.access_token, expEpoch: now + (j.expires_in || 3600) };
  _tokens.set(cacheKey, token);
  return token.access_token;
}

module.exports = { getAccessToken, loadKey, hasKey };
