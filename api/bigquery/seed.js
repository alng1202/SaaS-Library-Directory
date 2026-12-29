/**
 * SaaS Directory (demo) — builds data/demo.db and fills it with made-up sample data.
 * Runs automatically the first time the server starts (no database yet), or on `npm run reset`.
 * Every company, person and email address here is fictional.
 */
const { TABLES } = require("./field-maps");

const COMPANY = "Northwind Group";
const DOMAIN = "northwind.example";

const ENTITIES = [
  ["ent_northwind", "Northwind Group", "Active", "Parent company"],
  ["ent_contoso", "Contoso Labs", "Active", "R&D subsidiary"],
  ["ent_fabrikam", "Fabrikam Marine", "Active", "Marine operations"],
  ["ent_tailspin", "Tailspin Aviation", "Active", "Flight operations"],
  ["ent_wingtip", "Wingtip Foundation", "Active", "Nonprofit arm"],
  ["ent_adatum", "Adatum Ventures", "Archived", "Wound down in 2025"]
];

const CATEGORIES = [
  "Productivity & Collaboration", "Communication & Meetings", "IT & Security", "Finance & Accounting",
  "Sales & Marketing", "HR & People", "Design & Creative", "Developer Tools & Data", "AI & Automation",
  "Legal & Compliance", "Websites & Hosting"
];

const FOLDERS = ["Google", "Microsoft", "Atlassian"];

// [name, vendor, domain, category, model, approved, entities, folder, core group, blurb]
const APPS = [
  ["Slack", "Salesforce", "slack.com", "Communication & Meetings", "Paid - Business", "Yes", ["ent_northwind", "ent_contoso", "ent_fabrikam", "ent_tailspin"], null, "productivity", "Team messaging with channels, direct messages, huddles and integrations."],
  ["Zoom", "Zoom Video Communications", "zoom.us", "Communication & Meetings", "Paid - Business", "Yes", ["ent_northwind", "ent_tailspin"], null, "productivity", "Video meetings, webinars and phone for distributed teams."],
  ["Google Workspace", "Google", "workspace.google.com", "Productivity & Collaboration", "Paid - Enterprise", "Yes", ["ent_northwind", "ent_contoso", "ent_fabrikam", "ent_tailspin", "ent_wingtip"], "Google", "productivity", "Gmail, Calendar, Drive, Docs, Sheets and Meet in one suite."],
  ["Google Analytics", "Google", "analytics.google.com", "Sales & Marketing", "Free", "Yes", ["ent_northwind", "ent_wingtip"], "Google", null, "Website and app traffic analytics."],
  ["Looker Studio", "Google", "lookerstudio.google.com", "Developer Tools & Data", "Free", "Yes", ["ent_contoso"], "Google", null, "Build shareable dashboards and reports from many data sources."],
  ["Microsoft 365", "Microsoft", "microsoft.com", "Productivity & Collaboration", "Paid - Business", "Yes", ["ent_fabrikam"], "Microsoft", null, "Word, Excel, PowerPoint, Outlook and Teams."],
  ["Visual Studio Code", "Microsoft", "code.visualstudio.com", "Developer Tools & Data", "Free", "Yes", ["ent_contoso"], "Microsoft", null, "A free, extensible code editor."],
  ["Power BI", "Microsoft", "powerbi.microsoft.com", "Developer Tools & Data", "Paid - Business", "Pending", ["ent_fabrikam"], "Microsoft", null, "Business intelligence and interactive data visualisation."],
  ["Jira", "Atlassian", "atlassian.com", "Productivity & Collaboration", "Paid - Business", "Yes", ["ent_northwind", "ent_contoso"], "Atlassian", null, "Plan, track and ship work with boards, backlogs and workflows."],
  ["Confluence", "Atlassian", "atlassian.com", "Productivity & Collaboration", "Paid - Business", "Yes", ["ent_northwind", "ent_contoso"], "Atlassian", null, "A shared wiki for team documentation and knowledge."],
  ["Okta", "Okta", "okta.com", "IT & Security", "Paid - Enterprise", "Yes", ["ent_northwind", "ent_contoso", "ent_fabrikam", "ent_tailspin", "ent_wingtip"], null, "identity", "Single sign-on, MFA and lifecycle management for every app."],
  ["1Password", "AgileBits", "1password.com", "IT & Security", "Paid - Business", "Yes", ["ent_northwind", "ent_contoso", "ent_tailspin"], null, "security", "Team password manager with shared vaults and secrets automation."],
  ["CrowdStrike Falcon", "CrowdStrike", "crowdstrike.com", "IT & Security", "Paid - Enterprise", "Yes", ["ent_northwind", "ent_fabrikam", "ent_tailspin"], null, "security", "Endpoint detection and response."],
  ["NetSuite", "Oracle", "netsuite.com", "Finance & Accounting", "Paid - Enterprise", "Yes", ["ent_northwind", "ent_fabrikam"], null, "business", "Cloud ERP for accounting, inventory and financial planning."],
  ["Expensify", "Expensify", "expensify.com", "Finance & Accounting", "Paid - Business", "Yes", ["ent_northwind", "ent_tailspin"], null, "business", "Receipt scanning, expense reports and reimbursements."],
  ["Bill.com", "BILL", "bill.com", "Finance & Accounting", "Paid - Business", "Yes", ["ent_northwind"], null, null, "Accounts payable and receivable automation."],
  ["HubSpot", "HubSpot", "hubspot.com", "Sales & Marketing", "Paid - Team", "Yes", ["ent_wingtip"], null, null, "CRM, marketing email and landing pages."],
  ["Mailchimp", "Intuit", "mailchimp.com", "Sales & Marketing", "Paid - Business", "No", [], null, null, "Email marketing and newsletters."],
  ["Workday", "Workday", "workday.com", "HR & People", "Paid - Enterprise", "Yes", ["ent_northwind", "ent_contoso", "ent_fabrikam", "ent_tailspin"], null, "business", "HR, payroll and workforce planning."],
  ["Lattice", "Lattice", "lattice.com", "HR & People", "Paid - Business", "Pending", ["ent_contoso"], null, null, "Performance reviews, goals and engagement surveys."],
  ["Figma", "Figma", "figma.com", "Design & Creative", "Paid - Business", "Yes", ["ent_contoso", "ent_wingtip"], null, null, "Collaborative interface design and prototyping."],
  ["Canva", "Canva", "canva.com", "Design & Creative", "Paid - Team", "Yes", ["ent_wingtip", "ent_northwind"], null, null, "Easy graphic design for social posts, decks and print."],
  ["Adobe Creative Cloud", "Adobe", "adobe.com", "Design & Creative", "Paid - Business", "Yes", ["ent_northwind"], null, null, "Photoshop, Illustrator, Premiere Pro and more."],
  ["GitHub", "Microsoft", "github.com", "Developer Tools & Data", "Paid - Enterprise", "Yes", ["ent_contoso"], "Microsoft", null, "Code hosting, pull requests, Actions CI and Copilot."],
  ["Snowflake", "Snowflake", "snowflake.com", "Developer Tools & Data", "Paid - Enterprise", "Pending", ["ent_contoso"], null, null, "Cloud data warehouse."],
  ["Notion", "Notion Labs", "notion.so", "Productivity & Collaboration", "Paid - Team", "Yes", ["ent_contoso", "ent_wingtip"], null, null, "Docs, wikis and project tracking in one workspace."],
  ["Asana", "Asana", "asana.com", "Productivity & Collaboration", "Paid - Business", "No", [], null, null, "Work management for teams."],
  ["DocuSign", "DocuSign", "docusign.com", "Legal & Compliance", "Paid - Business", "Yes", ["ent_northwind", "ent_fabrikam"], null, "business", "Electronic signatures and agreement workflows."],
  ["Vanta", "Vanta", "vanta.com", "Legal & Compliance", "Paid - Business", "Yes", ["ent_contoso"], null, null, "Automated SOC 2 and ISO 27001 compliance."],
  ["Webflow", "Webflow", "webflow.com", "Websites & Hosting", "Paid - Team", "Yes", ["ent_wingtip"], null, null, "Visual website builder and CMS."],
  ["Zapier", "Zapier", "zapier.com", "AI & Automation", "Paid - Team", "Pending", ["ent_northwind"], null, null, "Connect apps and automate workflows without code."],
  ["ChatGPT Enterprise", "OpenAI", "openai.com", "AI & Automation", "Paid - Enterprise", "Pending", ["ent_contoso"], null, null, "AI assistant for writing, analysis and coding."]
];

const POLICY = "60 days inactive\nThe license is flagged for review. You and your manager are notified by email.\n\n90 days inactive\nIT may reclaim the license if there is no documented business need.";

const PEOPLE = [
  ["Jordan Lee", "jordan.lee"], ["Priya Shah", "priya.shah"], ["Marcus Chen", "marcus.chen"],
  ["Elena Rossi", "elena.rossi"], ["Sam Okafor", "sam.okafor"], ["Avery Kim", "avery.kim"]
];
const email = handle => `${handle}@${DOMAIN}`;

const daysAgo = n => new Date(Date.now() - n * 864e5);
const iso = n => daysAgo(n).toISOString();
const day = n => iso(n).slice(0, 10);

function schemaSql() {
  const sql = [];
  for (const t of Object.values(TABLES)) {
    const cols = Object.entries(t.columnTypes).filter(([c]) => c !== "stale_infosec_review");
    sql.push(`CREATE TABLE \`saas_directory.${t.bqTable}\` (\n  ${cols.map(([c, ty]) => `${c} ${ty}`).join(",\n  ")}\n)`);
  }
  sql.push(`CREATE TABLE \`saas_directory.vendor_information\` (
    vendor_id INT64, vendor_name STRING, vendor_website STRING, company_hq STRING, company_mission STRING,
    assessment_status STRING, sso_capability STRING, risk_rating STRING, data_hosting STRING, notes STRING,
    timestamp TIMESTAMP, last_updated TIMESTAMP)`);
  return sql;
}

function seed(bq) {
  const d = bq.db();
  for (const s of schemaSql()) d.exec(bq.translate(s));
  // Extra columns the request-tracking views may read.
  for (const [t, cols] of Object.entries({
    new_app_requests: ["psa_ticket_key TEXT", "psa_ticket_url TEXT", "io_ticket_key TEXT", "io_ticket_url TEXT", "eta DATE", "requestor_update_at TIMESTAMP", "requestor_seen_at TIMESTAMP"],
    license_requests: ["eta DATE", "requestor_update_at TIMESTAMP", "requestor_seen_at TIMESTAMP"]
  })) for (const c of cols) d.exec(`ALTER TABLE ${t} ADD COLUMN ${c}`);
  // The one computed column: InfoSec review is stale when missing or over a year old.
  d.exec(`CREATE VIEW v_apps AS SELECT a.*, CASE
      WHEN a.last_reviewed_by_infosec IS NULL THEN 1
      WHEN date('now') > date(a.last_reviewed_by_infosec, '+1 year') THEN 1 ELSE 0 END AS stale_infosec_review
    FROM apps a`);

  const insert = (table, row) => {
    const cols = Object.keys(row);
    d.prepare(`INSERT INTO ${table} (${cols.join(", ")}) VALUES (${cols.map(c => "@" + c).join(", ")})`)
      .run(Object.fromEntries(cols.map(c => {
        const v = row[c];
        return [c, Array.isArray(v) ? JSON.stringify(v) : typeof v === "boolean" ? (v ? 1 : 0) : v === undefined ? null : v];
      })));
  };

  const appIds = {};
  APPS.forEach(([name, vendor, domain, category, model, approved, ents, folder, core, blurb], i) => {
    const id = "bq_demo_app_" + String(i + 1).padStart(2, "0");
    appIds[name] = id;
    insert("apps", {
      record_id: id, app_name: name, vendor, app_description: blurb, homepage_app_description: blurb,
      subscription_model: model, category, approved, entity_ids: ents, folder, core_group: core,
      app_url: `https://${domain}`, vendor_url: `https://${domain}`,
      icon_url: `https://www.google.com/s2/favicons?domain=${domain}&sz=128`,
      vendor_contact_info: `Email: support@${domain}`,
      last_reviewed_by_infosec: approved === "Pending" ? null : day(30 + i * 23),
      added_to_okta: approved === "Yes" ? (i % 3 ? "Yes" : "No") : "N/A",
      ticket: approved === "Yes" ? `https://example.atlassian.net/browse/SEC-${100 + i}` : null,
      license_reclamation_policy: model.startsWith("Paid") ? POLICY : null,
      requires_manager_approval: i % 4 === 0, helpdesk_provisioning: i % 5 === 0,
      admin_notes: approved === "No" ? "Declined at InfoSec review: duplicate of an approved tool." : null,
      contract_status: model.startsWith("Paid") ? (i % 3 === 0 ? "available" : "unavailable") : null
    });
  });

  ENTITIES.forEach(([id, name, status, notes]) => insert("entities", {
    record_id: id, name, status, notes, archived_at: status === "Archived" ? day(200) : null,
    app_ids: APPS.filter(a => a[6].includes(id)).map(a => appIds[a[0]])
  }));
  CATEGORIES.forEach((name, i) => insert("categories", { record_id: `bq_demo_cat_${i}`, name, created_at: iso(300) }));
  FOLDERS.forEach((name, i) => insert("folders", { record_id: `bq_demo_fold_${i}`, name, created_at: iso(120) }));

  [
    ["Google", "google.com", "Mountain View, CA", "Organize the world's information and make it universally accessible and useful.", "Complete", "SAML, OIDC"],
    ["Microsoft", "microsoft.com", "Redmond, WA", "Empower every person and every organization on the planet to achieve more.", "Complete", "SAML, OIDC"],
    ["Atlassian", "atlassian.com", "Sydney, Australia", "Unleash the potential of every team.", "In review", "SAML via Atlassian Guard"]
  ].forEach(([vendor_name, vendor_website, company_hq, company_mission, assessment_status, sso_capability], i) => insert("vendor_information", {
    vendor_id: i + 1, vendor_name, vendor_website, company_hq, company_mission, assessment_status, sso_capability,
    risk_rating: ["Low", "Low", "Medium"][i], data_hosting: "US / EU regions", timestamp: iso(90), last_updated: iso(10 + i)
  }));

  // New-app requests in each state.
  [
    ["Miro", "miro.com", "Pending", 0, "Whiteboarding for design sprints with the product team.", 2],
    ["Loom", "loom.com", "Pending", 1, "Async video walkthroughs for onboarding new hires.", 5],
    ["Airtable", "airtable.com", "Approved", 2, "Tracking vessel maintenance schedules.", 20],
    ["Calendly", "calendly.com", "Rejected", 3, "Scheduling external interviews.", 34],
    ["Grammarly", "grammarly.com", "Pending", 4, "Writing assistance for grant applications.", 1]
  ].forEach(([vendor_name, domain, status, p, purpose, ago], i) => {
    const [full_name, handle] = PEOPLE[p];
    insert("new_app_requests", {
      record_id: `bq_demo_req_${i}`, vendor_name, status, requestor_email: email(handle), full_name,
      entity: ENTITIES[i % 5][1], department: ["Product", "People", "Operations", "Recruiting", "Development"][i],
      manager: "Jordan Lee", vendor_website: `https://${domain}`, business_purpose: purpose, tool_owner: full_name,
      data_types: ["Internal"], access_scope: ["My immediate team"], okta_sign_in: "Not sure", ai_automation: "No",
      ai_systems: [], license_cost: 1200 + i * 300, submission_count: 1, decision_seen: status !== "Pending" && i % 2 === 0,
      rejection_reason: status === "Rejected" ? "We already license an approved scheduling tool; please use Google Calendar booking pages." : null,
      reviewed_by: status === "Pending" ? null : "admin@" + DOMAIN, reviewed_at: status === "Pending" ? null : day(ago - 2),
      ticket_key: status === "Approved" ? "SEC-311" : null, ticket_url: status === "Approved" ? "https://example.atlassian.net/browse/SEC-311" : null,
      submitted_at: iso(ago), last_updated: iso(Math.max(0, ago - 2))
    });
  });

  [
    ["Figma", "Pending", 1, 1], ["Adobe Creative Cloud", "Approved", 2, 9], ["Snowflake", "Pending", 5, 3], ["Zoom", "Rejected", 3, 15]
  ].forEach(([app, status, p, ago], i) => {
    const [name, handle] = PEOPLE[p];
    insert("license_requests", {
      record_id: `bq_demo_lic_${i}`, requested_app: app, status, requestor_email: email(handle), okta_full_name: name,
      okta_email: email(handle), entity: ENTITIES[i][1], business_reason: `Need ${app} for day-to-day work.`,
      submission_count: 1, policy_acknowledged: true, manager_name: "Jordan Lee", manager_email: email("jordan.lee"),
      manager_approval: status === "Pending" ? "Pending" : "Approved", decision_seen: false,
      rejection_reason: status === "Rejected" ? "Your team already shares a Zoom account; ask your manager for access." : null,
      reviewed_by: status === "Pending" ? null : "admin@" + DOMAIN, reviewed_at: status === "Pending" ? null : day(ago - 1),
      // A pending request with no helpdesk ticket expires after a day, so the sample ones have one.
      ticket_key: status === "Rejected" ? null : `IO-${87 + i}`,
      submitted_at: iso(ago), last_updated: iso(Math.max(0, ago - 1))
    });
  });

  [
    ["Slack", "App edited", "Directory", 1, "Category: Productivity & Collaboration → Communication & Meetings"],
    ["Airtable", "Approved", "New app request", 18, "Approved for Fabrikam Marine"],
    ["Calendly", "Rejected", "New app request", 32, "Duplicate of approved tool"],
    ["Adobe Creative Cloud", "Approved", "License request", 8, "License assigned"],
    ["Vanta", "App added", "Directory", 40, "Added from vendor site"]
  ].forEach(([item, action, area, ago, details], i) => insert("activity_log", {
    record_id: `bq_demo_log_${i}`, item, logged_at: iso(ago), action, area, actor_email: "admin@" + DOMAIN,
    actor_name: "Demo Admin", details
  }));
}

module.exports = { seed, COMPANY, DOMAIN };
