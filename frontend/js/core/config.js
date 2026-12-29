// ============================================================================
// CONFIG — how the app gets its data: a Google-auth-gated proxy that holds the
// service credentials server-side (server.js), never anything held in the browser.
// ============================================================================
const CONFIG = {
  proxyUrl: "/api/apps",
  scrapeUrl: "/api/scrape",  // web scraper (server-side; fetches & parses the app's website)
  localApiBase: "http://localhost:3000",  // only used when the page is opened via file:// — points /api calls at a locally-running `node server.js`
  allowEditing: true      // build-level kill switch for the Add / Edit / Delete controls. Who actually
                          // sees them is decided by admin POV at render time (see isAdminView).
};

// Resolve an /api path. When the page is served over http(s) (localhost:3000 or the
// deployed site) a relative path works. When opened straight off disk (file://) there's
// no origin to resolve against, so we point at the local server explicitly.
function apiUrl(path){ return (location.protocol === 'file:' ? CONFIG.localApiBase : '') + path; }

// Canonical subscription-model taxonomy (used for the dropdown defaults and to constrain AI generation).
const SUBSCRIPTION_MODELS = ["Free","Paid - Individual","Paid - Team","Paid - Business","Paid - Enterprise","Open Source","N/A","Unknown"];
// Entities come from the Entities table via /api/entities — the single source of truth, so
// an entity an admin adds or archives takes effect everywhere without a code change.
// Shape: [{ id, name, archived }]. Non-admins only ever receive active entities.
let ENTITY_LIST=[], entitiesError='';
const activeEntityNames=()=>ENTITY_LIST.filter(e=>!e.archived).map(e=>e.name);
// Only apps already in the directory can be requested a seat on — shared by the license
// form's App combobox and its submit-time validation, so both read the identical list.
// Admins receive every directory row so they can review pending/rejected apps, even while using the
// end-user view. Request forms must therefore filter on the row's approval value themselves rather
// than assuming everything in APPS is requestable.
const approvedAppNames=()=>[...new Set(APPS
  .filter(a=>approvalState(a.approved)==='yes')
  .map(a=>a.name).filter(Boolean))].sort((a,b)=>a.localeCompare(b));
// Category taxonomy for the Category dropdown and filter. Replaced by the live list from
// /api/categories (Manage categories) once it loads; this is only the fallback if that fails.
let CATEGORY_LIST=[], categoriesError='';
let CATEGORIES = ["Productivity & Collaboration","Communication & Meetings","IT & Security","Identity & Fraud Prevention",
  "Finance & Accounting","Sales & Marketing","HR & People","Design & Creative","Developer Tools & Data",
  "Engineering & CAD Software","AI & Automation","Aviation","Marine & Yacht Operations","Travel & Ground Transportation",
  "Events & Community","Legal & Compliance","Nonprofit & Grants Management","Websites & Hosting","Education & Learning"];

