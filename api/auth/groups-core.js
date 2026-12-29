/**
 * SaaS Directory (demo) — who is an admin.
 * The real app checks Google Groups membership on every request. The demo has no Google account,
 * so roles come from email address instead:
 *   admin@northwind.example (or anyone in DEMO_ADMINS)   → admin
 *   anyone else @northwind.example                        → end user
 *   any other address                                     → blocked (shows the access-denied screen)
 */
const DOMAIN = "northwind.example";
const ADMIN_GROUPS = (process.env.DEMO_ADMINS || `admin@${DOMAIN}`).split(",").map(s => s.trim().toLowerCase()).filter(Boolean);
const ADMIN_GROUP = "it-admins@" + DOMAIN;
const ACCESS_GROUPS = ["everyone@" + DOMAIN];

async function isGroupMember({ email, group } = {}) {
  const role = await roleFor(email);
  return group === ADMIN_GROUP ? role === "admin" : role !== "blocked";
}

async function roleFor(email) {
  email = String(email || "").trim().toLowerCase();
  if (ADMIN_GROUPS.includes(email)) return "admin";
  if (email.endsWith("@" + DOMAIN)) return "user";
  return "blocked";
}

module.exports = { isGroupMember, roleFor, ADMIN_GROUPS, ADMIN_GROUP, ACCESS_GROUPS };
