/**
 * Cloud App Directory — has this app moved to a new domain?
 * ----------------------------------------------------------
 * Older apps get renamed or acquired and their site moves (Centriq is now Homer, at homer.co).
 * Pulling details or pricing from the old domain then reads a shutdown notice or a bot wall, so
 * before a pull the admin is told about the move and picks which domain to read. Nothing here
 * changes a saved app: it only answers "where did this site go?".
 *
 * Two ways to know:
 *   1. KNOWN_MOVES — moves a person confirmed. Needed when the old site still answers 200 with a
 *      "we've moved" page instead of redirecting (Centriq's does).
 *   2. A redirect to a different site name (oldbrand.com → newbrand.com). A redirect between two
 *      domains of the same name (mycentriq.app → mycentriq.co, example.com → www.example.com) is
 *      the same site, not a move.
 *
 * Node 18+. No dependencies.
 */
const { UA } = require("./scrape-core");
// The check runs before the admin's pull starts, so it gives up sooner than a scrape does.
const CHECK_TIMEOUT_MS = 5000;

// Old hosts (www. ignored) → where the app lives now.
const KNOWN_MOVES = [
  { hosts: ["mycentriq.app", "mycentriq.co", "centriq.com"], fromName: "Centriq", toName: "Homer", toUrl: "https://homer.co/",
    note: "Centriq shut down in January 2026 and directed its users to Homer." }
];

const hostOf = url => {
  try { return new URL(/^https?:\/\//i.test(String(url || "")) ? url : "https://" + url).hostname.toLowerCase().replace(/^www\./, ""); }
  catch (e) { return ""; }
};
// The site's own name: "mycentriq" for mycentriq.app and mycentriq.co, "example" for example.co.uk.
function siteName(host) {
  const parts = String(host || "").split(".");
  if (parts.length >= 3 && parts[parts.length - 1].length === 2 && parts[parts.length - 2].length <= 3) return parts[parts.length - 3];
  return parts.length >= 2 ? parts[parts.length - 2] : parts[0] || "";
}

// A sign-in wall in front of the app isn't where the app moved to.
const SIGN_IN_HOST = /(^|\.)(okta|oktapreview|auth0|onelogin|microsoftonline|cloudflareaccess)\.com$|^accounts\.google\.com$|^(login|signin|sso|auth|id)\./;

function knownMove(url) {
  const host = hostOf(url);
  const hit = host && KNOWN_MOVES.find(m => m.hosts.some(h => host === h || host.endsWith("." + h)));
  return hit ? { moved: true, source: "known", fromUrl: String(url), fromHost: host, toUrl: hit.toUrl, toHost: hostOf(hit.toUrl),
    fromName: hit.fromName, toName: hit.toName, note: hit.note } : null;
}

/**
 * Resolves to { moved: true, source, fromUrl, fromHost, toUrl, toHost, fromName?, toName?, note? }
 * or { moved: false }. Never throws: a site that can't be reached isn't evidence of a move.
 */
async function checkDomainMove(url) {
  const host = hostOf(url);
  if (!host) return { moved: false };
  const known = knownMove(url);
  if (known) return known;
  try {
    const r = await fetch(/^https?:\/\//i.test(url) ? url : "https://" + url,
      { redirect: "follow", headers: { "User-Agent": UA, "Accept": "text/html,*/*" }, signal: AbortSignal.timeout(CHECK_TIMEOUT_MS) });
    const finalHost = hostOf(r.url);
    if (r.ok && finalHost && !SIGN_IN_HOST.test(finalHost) && siteName(finalHost) !== siteName(host)) {
      const to = new URL(r.url);
      return { moved: true, source: "redirect", fromUrl: String(url), fromHost: host, toUrl: to.origin + "/", toHost: finalHost };
    }
  } catch (e) { /* unreachable is not moved */ }
  return { moved: false };
}

module.exports = { checkDomainMove, knownMove, siteName, KNOWN_MOVES };
