/**
 * Cloud App Directory — identity + role resolver (shared, dependency-free)
 * ------------------------------------------------------------------------
 * resolveUser() answers "who is this request, and are they an admin?" in one place for the
 * Cloud Run site and local development:
 *
 *   • Production: the native Node Google OAuth session supplies the verified email, then the
 *     Google Groups check decides whether the caller has admin, user, or blocked access.
 *
 *   • Local dev (`node server.js`): there's no real login, so we accept a *simulated*
 *     identity via `x-dev-user` / `x-dev-role` headers (set by the LOCAL-DEV login bar).
 *       - `x-dev-role: admin|user` → use that role directly (test the UI with no Google setup).
 *       - `x-dev-user` only        → run the real Google group check for that email.
 *
 * The role is always derived server-side; the browser can't grant itself admin in prod
 * (dev headers are only honored when `allowDev` is true, which production leaves off).
 *
 * Returns: { email, role: "admin"|"user"|"anonymous", simulated, adminGroup }
 */
const { roleFor, ADMIN_GROUP } = require("./groups-core");

async function resolveUser({ sessionEmail, devUser, devRole, preferDev, allowDev } = {}) {
  let email = null, simulated = true;

  // A local demo may explicitly force its simulated point of view, even if a test
  // Google session exists. The request hint is ignored when local dev auth is off.
  const forceDev = !!(allowDev && preferDev && devUser);

  // 1. Native Node Google OAuth session.
  if (!forceDev && sessionEmail) { email = sessionEmail; simulated = false; }
  // 2. Local simulated identity (only when dev auth is allowed).
  if (!email && allowDev && devUser) { email = devUser; simulated = true; }

  if (!email) return { email: null, role: "anonymous", simulated: !!allowDev, adminGroup: ADMIN_GROUP };
  email = email.toLowerCase();

  // Google Groups are the single source of truth for role. The one exception is an explicit
  // `x-dev-role` in local dev, which pins the role so the UI can be exercised offline (no
  // service-account key, no network). Everything else — real sessions and simulated
  // identities alike — resolves live against ADMIN_GROUPS / ACCESS_GROUPS.
  const role = (simulated && (devRole === "admin" || devRole === "user" || devRole === "blocked"))
    ? devRole
    : await roleFor(email);

  return { email, role, simulated, adminGroup: ADMIN_GROUP };
}

module.exports = { resolveUser };
