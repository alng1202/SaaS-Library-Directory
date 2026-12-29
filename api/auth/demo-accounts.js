/**
 * SaaS Directory (demo) — sign-in with demo accounts.
 * -------------------------------------------------------------------------------------------
 * Stands in for Google sign-in. These are made-up accounts with made-up passwords, shown on the
 * sign-in screen so anyone trying the demo can use them. The role each one gets is decided
 * afterwards by groups-core.js from the email, exactly as the real app asks Google Groups.
 */
const crypto = require("crypto");

const ACCOUNTS = [
  { email: "admin@northwind.example", password: "admin123", name: "Demo Admin", label: "Admin", note: "Full access: review queues, dashboard, contracts" },
  { email: "priya.shah@northwind.example", password: "user123", name: "Priya Shah", label: "End user", note: "Browse the directory and request software" },
  { email: "visitor@example.com", password: "guest123", name: "Visitor", label: "Outsider", note: "Valid login, but not in a group with access" }
];

const same = (a, b) => {
  const x = crypto.createHash("sha256").update(String(a)).digest();
  const y = crypto.createHash("sha256").update(String(b)).digest();
  return crypto.timingSafeEqual(x, y);
};

/** The account for these credentials, or null. */
function checkLogin(email, password) {
  const wanted = String(email || "").trim().toLowerCase();
  const account = ACCOUNTS.find(a => a.email === wanted);
  return account && same(account.password, password || "") ? { email: account.email, name: account.name } : null;
}

/** What the sign-in screen lists. */
const publicAccounts = () => ACCOUNTS.map(({ email, password, label, note }) => ({ email, password, label, note }));

module.exports = { checkLogin, publicAccounts };
