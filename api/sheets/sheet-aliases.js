/**
 * Cloud App Directory — legacy spreadsheet reconciliation tables (shared data)
 * ----------------------------------------------------------------------------
 * The entity labels and app names in "List of Cloud Apps v5" are free text written by many
 * hands over years: abbreviations (SOI, BCH, OEWS), typos (Northwind, Hillpire), department
 * names in the entity column, and apps whose sheet name is nothing like the directory's
 * ("Glint (Viva)" → "Viva Glint"). These tables are the reconciliation.
 *
 * They live here rather than inside the one-off migration script because the live pull
 * (sheets-core.js) needs exactly the same rulings — two copies would drift, and a drift here
 * silently files an app under the wrong entity. Data, not logic: a wrong call is a one-line fix.
 *
 * Extracted verbatim from scripts/tag-entities-from-spreadsheet.js, which now imports them.
 */

/**
 * sheet label (lowercased, trimmed) → one or more canonical Entities rows.
 *
 * [] means "deliberately no tag" — recorded so a blank is a decision rather than an oversight.
 * null means "not resolved yet"; those are reported and skipped, never guessed at.
 */
const ALIASES = {
  // Demo: example rulings for a free-text entity column.
  "northwind": ["Northwind Group"],
  "nw": ["Northwind Group"],
  "northwind it": ["Northwind Group"],
  "contoso": ["Contoso Labs"],
  "fabrikam": ["Fabrikam Marine"],
  "tailspin": ["Tailspin Aviation"],
  "wingtip": ["Wingtip Foundation"],
  "northwind, contoso": ["Northwind Group", "Contoso Labs"],
  "n/a": [],
  "(blank)": [],
  "all entities": ["All Entities"],
  "all": ["All Entities"],
  "entity wide": ["All Entities"],
  "confidential": null
};

const norm = s => String(s == null ? "" : s).trim().toLowerCase().replace(/\s+/g, " ");
const appKey = s => String(s || "").trim().toLowerCase()
  .replace(/\[\.\]/g, ".").replace(/\s*\(.*?\)\s*/g, " ")
  .replace(/\.(com|io|ai|dev|org|me|us|net|co|app|studio)\b/g, " ")
  .replace(/[^a-z0-9]+/g, " ")
  .replace(/\b(inc|llc|ltd|pty|co|corp|com|the|app|desktop|enterprise|business|edition|for|mac)\b/g, " ")
  .replace(/\s+/g, " ").trim();

// Written by the reconciliation: sheet name -> directory name, where they differ.
const NAME_ALIASES = {
  "glint (viva)": "Viva Glint", "gogo / flight deck freedom": "FlightDeck Freedom",
  "landing.ai": "LandingAI", "pan panorama": "Panorama",
  "parallel business edition for mac": "Parallels Desktop", "sightlineclimate.com": "Sightline Climate",
  "thomson reuters - legal tracker": "Legal Tracker", "tryrisotto.com": "Risotto",
  "wpengine": "WP Engine", "llamaindex.ai": "LlamaIndex", "pantheon.io": "Pantheon",
  "appahead.studio": "App ahead", "availswag": "Avail", "flyevo.com": "EVO Jet Services",
  "hellotilt.com": "Tilt", "mfp[.]us": "Marine Facilities Planning (MFP)",
  "own backup": "Salesforce Backup & Recover", "selenium.dev": "Selenium"
};

module.exports = { ALIASES, NAME_ALIASES, norm, appKey };
