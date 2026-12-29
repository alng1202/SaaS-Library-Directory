/**
 * Native Google OAuth for the Node server (no third-party packages).
 *
 * Security properties:
 * - authorization-code flow with state, nonce, and PKCE
 * - Google ID-token signature verification against cached Google JWKS
 * - audience, issuer, expiration, nonce, and verified-email validation
 * - signed HttpOnly SameSite=Lax session cookies
 */
const crypto = require("crypto");

const AUTH_URL = "https://accounts.google.com/o/oauth2/v2/auth";
const TOKEN_URL = "https://oauth2.googleapis.com/token";
const JWKS_URL = "https://www.googleapis.com/oauth2/v3/certs";
const COOKIE = "appdir_session";
const STATE_TTL_MS = 10 * 60 * 1000;
const SESSION_TTL_SEC = Math.max(300, parseInt(process.env.SESSION_TTL_SEC, 10) || 8 * 60 * 60);
const ephemeralSecret = crypto.randomBytes(32).toString("base64url");
const pendingStates = new Map();
let jwksCache = { keys: [], expiresAt: 0 };

const b64url = value => Buffer.from(value).toString("base64url");
const random = bytes => crypto.randomBytes(bytes).toString("base64url");
const sha256 = value => crypto.createHash("sha256").update(value).digest();

function configured() {
  return Boolean(process.env.GOOGLE_CLIENT_ID && process.env.GOOGLE_CLIENT_SECRET);
}

function appOrigin(req) {
  if (process.env.APP_ORIGIN) return process.env.APP_ORIGIN.replace(/\/+$/, "");
  const host = String(req.headers.host || "");
  let hostname = "";
  try { hostname = new URL(`http://${host}`).hostname.replace(/^\[|\]$/g, "").toLowerCase(); } catch (_) {}
  if (!["localhost", "127.0.0.1", "::1"].includes(hostname)) {
    throw new Error("APP_ORIGIN must be set outside localhost");
  }
  return `http://${host}`;
}

function redirectUri(req) {
  return `${appOrigin(req)}/auth/google/callback`;
}

/**
 * Where the callback is allowed to send the browser after a successful sign-in.
 *
 * An allowlist, because this value arrives in a query parameter and a redirect that will forward to
 * anything is a phishing primitive: the link genuinely starts on our own domain, so it survives the
 * inspection people are told to perform. Nothing here may relax that — in particular no "starts
 * with /" shortcut, since "//evil.com" satisfies it and is a protocol-relative absolute URL.
 *
 * Must list every client route in ROUTES (index.html), same as the page handler in server.js.
 */
const RETURN_PATHS = ["/", "/dashboard", "/my-requests", "/entities", "/activity"];

// Deep-link parameters the page acts on: ?open=&kind= to jump straight to a request in
// /my-requests, and ?new=license&app= from the /new-app pre-check. Carried through sign-in
// because the hand-off is useless without them — such a link lands on the sign-in page first for
// most people, and dropping the query there drops them on a view with no idea why. Named
// individually so a return path cannot smuggle anything else back into the page.
const RETURN_PARAMS = ["open", "kind", "new", "app"];

function safeReturnTo(value) {
  const raw = String(value == null ? "" : value);
  // Resolved against a throwaway origin purely to parse it. A value that is already absolute keeps
  // its own origin and fails the check below, which is what we want.
  let url;
  try { url = new URL(raw, "http://return.invalid"); } catch (e) { return "/"; }
  if (url.origin !== "http://return.invalid") return "/";
  if (!RETURN_PATHS.includes(url.pathname)) return "/";

  const keep = new URLSearchParams();
  for (const key of RETURN_PARAMS) {
    const v = url.searchParams.get(key);
    if (v) keep.set(key, v);
  }
  const qs = keep.toString();
  return url.pathname + (qs ? `?${qs}` : "");
}

function begin(req, returnTo) {
  if (!configured()) throw new Error("GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET are not configured");
  const state = random(24), nonce = random(24), verifier = random(48);
  pendingStates.set(state, { nonce, verifier, returnTo: safeReturnTo(returnTo), expiresAt: Date.now() + STATE_TTL_MS });
  for (const [key, value] of pendingStates) if (value.expiresAt < Date.now()) pendingStates.delete(key);

  const params = new URLSearchParams({
    client_id: process.env.GOOGLE_CLIENT_ID,
    redirect_uri: redirectUri(req),
    response_type: "code",
    scope: "openid email profile",
    state,
    nonce,
    code_challenge: b64url(sha256(verifier)),
    code_challenge_method: "S256",
    prompt: "select_account"
  });
  // No `hd` hint: it makes Google offer only northwind.example accounts, but outside people in an
  // ACCESS_GROUPS group are allowed in too. Group membership (groups-core) is the gate.
  return `${AUTH_URL}?${params}`;
}

async function googleKeys() {
  if (jwksCache.keys.length && jwksCache.expiresAt > Date.now()) return jwksCache.keys;
  const response = await fetch(JWKS_URL);
  if (!response.ok) throw new Error(`Google signing-key request failed (${response.status})`);
  const body = await response.json();
  const maxAge = parseInt((response.headers.get("cache-control") || "").match(/max-age=(\d+)/)?.[1], 10) || 3600;
  jwksCache = { keys: body.keys || [], expiresAt: Date.now() + maxAge * 1000 };
  return jwksCache.keys;
}

async function verifyIdToken(token, expectedNonce) {
  const parts = String(token || "").split(".");
  if (parts.length !== 3) throw new Error("Google returned an invalid ID token");
  let header, claims;
  try {
    header = JSON.parse(Buffer.from(parts[0], "base64url").toString("utf8"));
    claims = JSON.parse(Buffer.from(parts[1], "base64url").toString("utf8"));
  } catch (_) { throw new Error("Google returned an unreadable ID token"); }
  if (header.alg !== "RS256" || !header.kid) throw new Error("Google ID token used an unsupported signature");
  const jwk = (await googleKeys()).find(key => key.kid === header.kid);
  if (!jwk) { jwksCache.expiresAt = 0; throw new Error("Google signing key was not found; try signing in again"); }
  const valid = crypto.verify("RSA-SHA256", Buffer.from(`${parts[0]}.${parts[1]}`), crypto.createPublicKey({ key: jwk, format: "jwk" }), Buffer.from(parts[2], "base64url"));
  if (!valid) throw new Error("Google ID token signature was invalid");

  const now = Math.floor(Date.now() / 1000), audience = claims.aud;
  if (!["accounts.google.com", "https://accounts.google.com"].includes(claims.iss)) throw new Error("Google ID token issuer was invalid");
  if (!(audience === process.env.GOOGLE_CLIENT_ID || (Array.isArray(audience) && audience.includes(process.env.GOOGLE_CLIENT_ID)))) throw new Error("Google ID token audience was invalid");
  if (!claims.exp || claims.exp < now - 60 || (claims.iat && claims.iat > now + 60)) throw new Error("Google ID token has expired or is not yet valid");
  if (claims.nonce !== expectedNonce) throw new Error("Google sign-in nonce did not match");
  if (!(claims.email_verified === true || claims.email_verified === "true") || !claims.email) throw new Error("Google email was not verified");
  // The "profile" scope is already requested, so the display name is sitting in this token —
  // taking it here means the decision log can name a person without a Directory API call or
  // another delegation scope. Callers that only want the address ignore the second field.
  return {
    email: String(claims.email).trim().toLowerCase(),
    name: String(claims.name || [claims.given_name, claims.family_name].filter(Boolean).join(" ") || "").trim()
  };
}

async function complete(req, query) {
  const state = String(query.get("state") || ""), code = String(query.get("code") || "");
  const pending = pendingStates.get(state);pendingStates.delete(state);
  if (!state || !pending || pending.expiresAt < Date.now()) throw new Error("Google sign-in state expired or did not match");
  if (!code) throw new Error(query.get("error") || "Google did not return an authorization code");

  const response = await fetch(TOKEN_URL, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      code,
      client_id: process.env.GOOGLE_CLIENT_ID,
      client_secret: process.env.GOOGLE_CLIENT_SECRET,
      redirect_uri: redirectUri(req),
      grant_type: "authorization_code",
      code_verifier: pending.verifier
    })
  });
  const body = await response.json().catch(() => ({}));
  if (!response.ok || !body.id_token) throw new Error(`Google token exchange failed (${response.status})`);
  const { email, name } = await verifyIdToken(body.id_token, pending.nonce);
  return { email, returnTo: pending.returnTo, cookie: sessionCookie(req, email, name) };
}

function signingSecret(req) {
  if (process.env.SESSION_SECRET) return process.env.SESSION_SECRET;
  if (!appOrigin(req).startsWith("http://localhost") && !appOrigin(req).startsWith("http://127.0.0.1")) {
    throw new Error("SESSION_SECRET must be set outside localhost");
  }
  return ephemeralSecret;
}

function signature(req, encoded) {
  return crypto.createHmac("sha256", signingSecret(req)).update(encoded).digest("base64url");
}

function sessionCookie(req, email, name) {
  // The name rides along in the signed payload — it is display data, and re-deriving it would
  // mean a Directory lookup on every request for something Google already told us at sign-in.
  const encoded = b64url(JSON.stringify({ email, name: name || "", exp: Math.floor(Date.now() / 1000) + SESSION_TTL_SEC }));
  const secure = appOrigin(req).startsWith("https://") ? "; Secure" : "";
  return `${COOKIE}=${encoded}.${signature(req, encoded)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${SESSION_TTL_SEC}${secure}`;
}

function sessionEmail(req) {
  const cookies = Object.fromEntries(String(req.headers.cookie || "").split(";").map(part => {
    const index = part.indexOf("=");
    return index < 0 ? ["", ""] : [part.slice(0, index).trim(), part.slice(index + 1).trim()];
  }));
  const parts = String(cookies[COOKIE] || "").split(".");
  if (parts.length !== 2) return null;
  const expected = signature(req, parts[0]), actual = parts[1];
  if (expected.length !== actual.length || !crypto.timingSafeEqual(Buffer.from(expected), Buffer.from(actual))) return null;
  try {
    const session = JSON.parse(Buffer.from(parts[0], "base64url").toString("utf8"));
    return session.exp > Math.floor(Date.now() / 1000) ? String(session.email || "").toLowerCase() || null : null;
  } catch (_) { return null; }
}

/** The display name from the same signed cookie, or "" — never trusted for authorization. */
function sessionName(req) {
  if (!sessionEmail(req)) return "";   // reuses the signature + expiry checks above
  const cookie = String(req.headers.cookie || "").split(";").map(p => p.trim()).find(p => p.startsWith(COOKIE + "="));
  try {
    return String(JSON.parse(Buffer.from(String(cookie).slice(COOKIE.length + 1).split(".")[0], "base64url").toString("utf8")).name || "").trim();
  } catch (_) { return ""; }
}

function clearCookie(req) {
  const secure = appOrigin(req).startsWith("https://") ? "; Secure" : "";
  return `${COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0${secure}`;
}

module.exports = { configured, begin, complete, sessionEmail, sessionName, clearCookie, verifyIdToken, safeReturnTo };
