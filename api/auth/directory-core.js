/**
 * SaaS Directory (demo) — staff directory lookups (name, title, manager) from a fixed list of
 * fictional people instead of the Google Admin SDK.
 */
const SCOPE = "";
const DOMAIN = "northwind.example";
const PEOPLE = {
  "admin": ["Demo Admin", "IT Operations Lead", "jordan.lee"],
  "jordan.lee": ["Jordan Lee", "VP Operations", ""],
  "priya.shah": ["Priya Shah", "Product Designer", "jordan.lee"],
  "marcus.chen": ["Marcus Chen", "People Partner", "jordan.lee"],
  "elena.rossi": ["Elena Rossi", "Fleet Coordinator", "jordan.lee"],
  "sam.okafor": ["Sam Okafor", "Recruiter", "jordan.lee"],
  "avery.kim": ["Avery Kim", "Data Engineer", "jordan.lee"],
  "user": ["Demo User", "Analyst", "jordan.lee"]
};
const configured = () => true;
async function profileFor(email) {
  const handle = String(email || "").toLowerCase().replace("@" + DOMAIN, "");
  const p = PEOPLE[handle], m = p && PEOPLE[p[2]];
  if (!p) return { found: false, name: "", title: "", managerEmail: "", managerName: "", managerTitle: "" };
  return { found: true, name: p[0], title: p[1], managerEmail: p[2] ? `${p[2]}@${DOMAIN}` : "", managerName: m ? m[0] : "", managerTitle: m ? m[1] : "" };
}
module.exports = { profileFor, configured, SCOPE };
