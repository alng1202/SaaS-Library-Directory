/**
 * Cloud App Directory — BigQuery table/field mapping (shared, dependency-free)
 * ------------------------------------------------------------------------------
 * Single source of truth for how each BigQuery table in `saas_directory` (see
 * bigquery/schema.sql) relates to the legacy field-name shape the rest of the app still
 * speaks on the wire (`{id, fields}` with keys like "App Name"). Used by:
 *
 *   - api/bigquery/bigquery-table.js (the generic tableClient()-compatible BigQuery client)
 *   - api/apps/apps-core.js          (bespoke Apps client, reads/writes the same field map)
 *
 * `fields`      legacy field name -> BigQuery column name.
 * `arrayCols`   BigQuery columns that are ARRAY<STRING> (legacy multi-select / linked-record
 *               fields). The old data source omitted an empty array field entirely rather than sending [].
 * `boolCols`    BigQuery columns that are BOOL (legacy checkboxes). The old data source omitted an
 *               unchecked checkbox entirely rather than sending false.
 * `columnTypes` BigQuery column -> declared type in schema.sql. Used both to parse query
 *               results (api/bigquery/bq-core.js) and to type DML query parameters correctly —
 *               BigQuery does not implicitly cast a bare STRING parameter into e.g. a DATE column.
 *
 * Node 18+. No dependencies.
 */

const TABLES = {
  apps: {
    bqTable: "apps",
    resolveTableName: () => process.env.BQ_TABLE_NAME || "Apps",
    fields: {
      "App Name": "app_name",
      "Vendor": "vendor",
      "App Description": "app_description",
      "Subscription Model": "subscription_model",
      "Vendor Contact Info": "vendor_contact_info",
      "Last Reviewed by InfoSec": "last_reviewed_by_infosec",
      "Ticket": "ticket",
      "Added to Okta": "added_to_okta",
      "Approved": "approved",
      "Icon URL": "icon_url",
      "App URL": "app_url",
      "Vendor URL": "vendor_url",
      "Homepage App Description": "homepage_app_description",
      "Category": "category",
      "Entities": "entity_ids",
      "License Reclamation Policy": "license_reclamation_policy",
      "Requires Manager Approval": "requires_manager_approval",
      "Admin Notes": "admin_notes",
      // JSON text written by api/scrape/pricing-core.js (tiers, enterprise option, source page).
      "Pricing": "pricing",
      // JSON text: what Northwind pays under its current contract (api/contracts/contracts-core.js).
      // Kept apart from Pricing so a pricing re-check or backfill can never overwrite it.
      "Contract Pricing": "contract_pricing",
      // Which group of the core business applications list the app belongs to ("" when it isn't
      // one). The groups and their order live in CORE_GROUPS in index.html.
      "Core Group": "core_group",
      // The folder the directory nests this app under ("" when it's at the top level). Stores the
      // folder's NAME, like Category — see api/folders/folders-core.js.
      "Folder": "folder",
      // Licenses for this app are provisioned through Helpdesk, so users can ask Helpdesk for one.
      // Admins set it per app (Edit app); added by scripts/seed-helpdesk-provisioning.js.
      "Helpdesk Provisioning": "helpdesk_provisioning",
      // Whether Northwind's contract for this app is on file: "unavailable" (there is one, but no
      // copy), "available" (its terms are in Contract Pricing) or "subscription" (no contract, pay as
      // you go). Blank means unavailable, or available once Contract Pricing holds a contract.
      // Admin-only; set from the app's contract box or Edit app.
      "Contract Status": "contract_status",
      // With Contract Status "subscription": the plan users subscribe to individually, and how many
      // seats (optional). Admin-only, like the contract.
      "Subscription Plan": "subscription_plan",
      "Subscription Seats": "subscription_seats"
    },
    arrayCols: ["entity_ids"],
    boolCols: ["requires_manager_approval", "helpdesk_provisioning"],
    columnTypes: {
      record_id: "STRING", app_name: "STRING", vendor: "STRING", app_description: "STRING",
      subscription_model: "STRING", vendor_contact_info: "STRING", last_reviewed_by_infosec: "DATE",
      ticket: "STRING", added_to_okta: "STRING", approved: "STRING", icon_url: "STRING",
      app_url: "STRING", vendor_url: "STRING", homepage_app_description: "STRING", category: "STRING",
      entity_ids: "ARRAY<STRING>", license_reclamation_policy: "STRING",
      requires_manager_approval: "BOOL", admin_notes: "STRING", pricing: "STRING", contract_pricing: "STRING",
      core_group: "STRING", folder: "STRING", helpdesk_provisioning: "BOOL", contract_status: "STRING",
      subscription_plan: "STRING", subscription_seats: "INT64",
      stale_infosec_review: "INT64" // v_apps view column only, never written
    }
  },

  entities: {
    bqTable: "entities",
    resolveTableName: () => process.env.BQ_ENTITIES_TABLE_NAME || "Entities",
    fields: {
      "Name": "name",
      "Status": "status",
      "Notes": "notes",
      "Archived At": "archived_at",
      "Apps": "app_ids"
    },
    arrayCols: ["app_ids"],
    boolCols: [],
    columnTypes: {
      record_id: "STRING", name: "STRING", status: "STRING", notes: "STRING",
      archived_at: "DATE", app_ids: "ARRAY<STRING>"
    }
  },

  // The category taxonomy (the Category dropdown + directory filter). Apps store the category
  // name as text, not a link to this table — see api/categories/categories-core.js.
  categories: {
    bqTable: "categories",
    resolveTableName: () => "Categories",
    fields: {
      "Name": "name",
      "Created At": "created_at"
    },
    arrayCols: [],
    boolCols: [],
    columnTypes: { record_id: "STRING", name: "STRING", created_at: "TIMESTAMP" }
  },

  // Folders admins group apps into in the directory (Manage folders). Apps store the folder name
  // as text (apps.folder), not a link to this table — see api/folders/folders-core.js.
  folders: {
    bqTable: "folders",
    resolveTableName: () => "Folders",
    fields: {
      "Name": "name",
      "Created At": "created_at"
    },
    arrayCols: [],
    boolCols: [],
    columnTypes: { record_id: "STRING", name: "STRING", created_at: "TIMESTAMP" }
  },

  new_app_requests: {
    bqTable: "new_app_requests",
    resolveTableName: () => process.env.BQ_REQUESTS_TABLE_NAME || "New App Requests",
    fields: {
      "Vendor Name": "vendor_name",
      "Status": "status",
      "Requestor Email": "requestor_email",
      "Full Name": "full_name",
      "Entity": "entity",
      "Department": "department",
      "Manager": "manager",
      "Vendor Website": "vendor_website",
      "Business Purpose": "business_purpose",
      "Tool Owner": "tool_owner",
      "Vendor Account Rep": "vendor_account_rep",
      "Data Types": "data_types",
      "Access Scope": "access_scope",
      "Access Scope Other": "access_scope_other",
      "Okta Sign-In": "okta_sign_in",
      "AI Automation": "ai_automation",
      "AI Automation Other": "ai_automation_other",
      "AI Systems": "ai_systems",
      "AI Systems Other": "ai_systems_other",
      "License Cost": "license_cost",
      "Implementation Cost": "implementation_cost",
      "Support Cost": "support_cost",
      "Appeal Reason": "appeal_reason",
      "Rejection Reason": "rejection_reason",
      "Admin Notes": "admin_notes",
      "Reviewed By": "reviewed_by",
      "Reviewed At": "reviewed_at",
      "Decision Seen": "decision_seen",
      "Submission Count": "submission_count",
      "Linked App": "linked_app",
      "Additional Notes": "additional_notes",
      "Submitted At": "submitted_at",
      "Last Updated": "last_updated",
      "Ticket Key": "ticket_key",
      "Ticket URL": "ticket_url"
    },
    arrayCols: ["data_types", "access_scope", "ai_systems"],
    boolCols: ["decision_seen"],
    columnTypes: {
      record_id: "STRING", vendor_name: "STRING", status: "STRING", requestor_email: "STRING",
      full_name: "STRING", entity: "STRING", department: "STRING", manager: "STRING",
      vendor_website: "STRING", business_purpose: "STRING", tool_owner: "STRING",
      vendor_account_rep: "STRING", data_types: "ARRAY<STRING>", access_scope: "ARRAY<STRING>",
      access_scope_other: "STRING", okta_sign_in: "STRING", ai_automation: "STRING",
      ai_automation_other: "STRING", ai_systems: "ARRAY<STRING>", ai_systems_other: "STRING",
      license_cost: "NUMERIC", implementation_cost: "NUMERIC", support_cost: "NUMERIC",
      appeal_reason: "STRING", rejection_reason: "STRING", admin_notes: "STRING",
      reviewed_by: "STRING", reviewed_at: "DATE", decision_seen: "BOOL",
      submission_count: "INT64", linked_app: "STRING", additional_notes: "STRING",
      submitted_at: "TIMESTAMP", last_updated: "TIMESTAMP",
      ticket_key: "STRING", ticket_url: "STRING"
    }
  },

  license_requests: {
    bqTable: "license_requests",
    resolveTableName: () => process.env.BQ_LICENSES_TABLE_NAME || "License Requests",
    fields: {
      "Requested App": "requested_app",
      "Status": "status",
      "Requestor Email": "requestor_email",
      "Okta Full Name": "okta_full_name",
      "Okta Email": "okta_email",
      "Entity": "entity",
      "Business Reason": "business_reason",
      "Additional Notes": "additional_notes",
      "Appeal Reason": "appeal_reason",
      "Rejection Reason": "rejection_reason",
      "Admin Notes": "admin_notes",
      "Reviewed By": "reviewed_by",
      "Reviewed At": "reviewed_at",
      "Decision Seen": "decision_seen",
      "Submission Count": "submission_count",
      "Policy Acknowledged": "policy_acknowledged",
      "Manager Name": "manager_name",
      "Manager Email": "manager_email",
      "Manager Approval": "manager_approval",
      "Manager Decided At": "manager_decided_at",
      "Manager Approval Via": "manager_approval_via",
      "Manager Approval Note": "manager_approval_note",
      "Ticket Key": "ticket_key",
      "Submitted At": "submitted_at",
      "Last Updated": "last_updated",
      "Ticket URL": "ticket_url"
    },
    arrayCols: [],
    boolCols: ["decision_seen", "policy_acknowledged"],
    columnTypes: {
      record_id: "STRING", requested_app: "STRING", status: "STRING", requestor_email: "STRING",
      okta_full_name: "STRING", okta_email: "STRING", entity: "STRING", business_reason: "STRING",
      additional_notes: "STRING", appeal_reason: "STRING", rejection_reason: "STRING",
      admin_notes: "STRING", reviewed_by: "STRING", reviewed_at: "DATE", decision_seen: "BOOL",
      submission_count: "INT64", policy_acknowledged: "BOOL", manager_name: "STRING",
      manager_email: "STRING",
      manager_approval: "STRING", manager_decided_at: "DATE", manager_approval_via: "STRING",
      manager_approval_note: "STRING", ticket_key: "STRING",
      submitted_at: "TIMESTAMP", last_updated: "TIMESTAMP",
      ticket_url: "STRING"
    }
  },

  activity_log: {
    bqTable: "activity_log",
    resolveTableName: () => process.env.BQ_ACTIVITY_TABLE_NAME || "Activity Log",
    fields: {
      "Item": "item",
      "Logged At": "logged_at",
      "Action": "action",
      "Area": "area",
      "Record ID": "related_record_id",
      "Requestor": "requestor",
      "Actor Email": "actor_email",
      "Actor Name": "actor_name",
      "Details": "details",
      "Email Thread": "email_thread"
    },
    arrayCols: [],
    boolCols: [],
    columnTypes: {
      record_id: "STRING", item: "STRING", logged_at: "TIMESTAMP", action: "STRING",
      area: "STRING", related_record_id: "STRING", requestor: "STRING", actor_email: "STRING",
      actor_name: "STRING", details: "STRING", email_thread: "STRING"
    }
  }
};

// Tables whose generic client should stamp a "last modified" column on every update(), and
// which BigQuery column that is. The old data source had no such computed field for these; the
// app now sets it itself. (Apps has no equivalent "Last Updated" field at all — not included.)
const LAST_UPDATED_COLUMN = {
  new_app_requests: "last_updated",
  license_requests: "last_updated"
};

module.exports = { TABLES, LAST_UPDATED_COLUMN };
