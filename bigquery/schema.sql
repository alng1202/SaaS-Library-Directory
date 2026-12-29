-- BigQuery schema for apps-directory: 1:1 port of the Airtable base ((redacted))
-- Pulled from the live schema via Airtable Meta API on 2026-09-15.
-- Excludes: "AI Training Completions" table, "Total Cost" field (neither exists to migrate / was left out by decision).
--
-- Design choices for 1:1 fidelity:
--   - record_id is the primary key: "bq_" + 16 base64url chars, minted by generateId() in api/bigquery/bq-core.js.
--     Rows ported from Airtable first kept their Airtable ids ("rec" + 14 chars); scripts/migrate-rec-ids.js
--     replaced those and every reference to them (2026-10-15), recording old → new in id_migration_map below.
--   - Linked-record fields (Apps.Entities <-> Entities.Apps) are mirrored as ARRAY<STRING> of record ids on
--     BOTH sides, matching how Airtable itself represents and returns two-way link fields. BigQuery has no
--     native referential integrity, so keeping both arrays in sync is an application responsibility, same as
--     it would be for any dual-write.
--   - singleSelect / multipleSelects fields are plain STRING / ARRAY<STRING> columns. BigQuery has no native
--     enum/CHECK constraint; the allowed values from the live Airtable schema are documented in comments below
--     for reference only.
--   - The one formula field in the whole base (Apps.Stale InfoSec Review) is not stored — it's reproduced as a
--     computed column in a view (see bottom of file), the same way Airtable recomputes it on read rather than
--     storing it.
--   - PRIMARY KEY / FOREIGN KEY are declared NOT ENFORCED: BigQuery records them as metadata for query
--     optimization and documentation only, it does not enforce uniqueness or referential integrity at write time.

CREATE SCHEMA IF NOT EXISTS `saas_directory`;

-- =====================================================================================
-- Apps 
-- =====================================================================================
CREATE TABLE `saas_directory.apps` (
  record_id                  STRING NOT NULL,  -- bq_ id (primary field is App Name)
  app_name                   STRING,
  vendor                     STRING,
  app_description            STRING,
  -- subscription_model choices: Paid Version Only, Unknown, Paid - Business, Paid - Team, Free,
  --   Paid - Enterprise, Paid - Individual, Open Source, N/A
  subscription_model         STRING,
  vendor_contact_info        STRING,
  last_reviewed_by_infosec   DATE,
  ticket                     STRING,
  -- added_to_okta choices: Yes, No, N/A
  added_to_okta              STRING,
  -- approved choices: Yes, No, Pending
  approved                   STRING,
  icon_url                   STRING,
  app_url                    STRING,
  vendor_url                 STRING,
  homepage_app_description   STRING,
  -- category choices: Productivity & Collaboration, Communication & Meetings, IT & Security,
  --   Identity & Fraud Prevention, Finance & Accounting, Sales & Marketing, HR & People,
  --   Design & Creative, Developer Tools & Data, Engineering & CAD Software, AI & Automation,
  --   Aviation, Marine & Yacht Operations, Travel & Ground Transportation, Events & Community,
  --   Legal & Compliance, Nonprofit & Grants Management, Websites & Hosting
  category                   STRING,
  entity_ids                 ARRAY<STRING>,    -- linked record ids -> entities.record_id (mirrors entities.app_ids)
  license_reclamation_policy STRING,
  requires_manager_approval  BOOL,
  admin_notes                STRING,
  -- Scraped plan/tier pricing as JSON text — shape documented in api/scrape/pricing-core.js.
  -- Filled by scripts/backfill-pricing.js and the Add/Edit App forms. For an existing table:
  --   ALTER TABLE `saas_directory.apps` ADD COLUMN IF NOT EXISTS pricing STRING;
  pricing                    STRING,
  -- What Northwind pays under its current contract, as JSON text — shape documented in
  -- api/contracts/contracts-core.js. Written by the contract import and the Renew button.
  -- Admin-only. For an existing table:
  --   ALTER TABLE `saas_directory.apps` ADD COLUMN IF NOT EXISTS contract_pricing STRING;
  contract_pricing           STRING,
  -- Whether that contract is on file: unavailable | available | subscription (no contract).
  -- Blank reads as unavailable, or available once contract_pricing is set. Admin-only. For an
  -- existing table:
  --   ALTER TABLE `saas_directory.apps` ADD COLUMN IF NOT EXISTS contract_status STRING;
  contract_status            STRING,
  -- With contract_status "subscription": the plan users subscribe to individually, and how many
  -- seats (optional). Admin-only. For an existing table:
  --   ALTER TABLE `saas_directory.apps` ADD COLUMN IF NOT EXISTS subscription_plan STRING,
  --     ADD COLUMN IF NOT EXISTS subscription_seats INT64;
  subscription_plan          STRING,
  subscription_seats         INT64,
  PRIMARY KEY (record_id) NOT ENFORCED
);

-- =====================================================================================
-- Entities 
-- =====================================================================================
CREATE TABLE `saas_directory.entities` (
  record_id   STRING NOT NULL,
  name        STRING,
  -- status choices: Active, Archived
  status      STRING,
  notes       STRING,
  archived_at DATE,
  -- Write-once backfill snapshot (Airtable's auto-maintained inverse link). No application code
  -- reads this column — the app only ever reads apps.entity_ids — so it is never dual-write synced
  -- and will go stale after the backfill. That's inert, not a bug: don't "fix" it later.
  app_ids     ARRAY<STRING>,  -- linked record ids -> apps.record_id (mirrors apps.entity_ids)
  PRIMARY KEY (record_id) NOT ENFORCED
);

-- =====================================================================================
-- Categories  (no Airtable equivalent — added 2026-10-08)
-- The Category dropdown + directory filter. apps.category stores the name as text, not an id.
-- Created and seeded by scripts/create-categories-table.js.
-- =====================================================================================
CREATE TABLE `saas_directory.categories` (
  record_id  STRING NOT NULL,
  name       STRING,
  created_at TIMESTAMP,
  PRIMARY KEY (record_id) NOT ENFORCED
);

-- =====================================================================================
-- Folders  (no Airtable equivalent — added 2026-10-13)
-- Folders admins group apps into on the directory (Manage folders). apps.folder stores the
-- folder name as text, not an id. Created and seeded by scripts/create-folders.js.
-- =====================================================================================
CREATE TABLE `saas_directory.folders` (
  record_id  STRING NOT NULL,
  name       STRING,
  created_at TIMESTAMP,
  PRIMARY KEY (record_id) NOT ENFORCED
);

-- =====================================================================================
-- New App Requests 
-- =====================================================================================
CREATE TABLE `saas_directory.new_app_requests` (
  record_id             STRING NOT NULL,
  vendor_name           STRING,
  -- status choices: Pending, Approved, Rejected
  status                STRING,
  requestor_email       STRING,
  full_name             STRING,
  entity                STRING,  -- free text, not linked to entities table (matches live Airtable design)
  department            STRING,
  manager               STRING,
  vendor_website        STRING,
  business_purpose      STRING,
  tool_owner            STRING,
  vendor_account_rep    STRING,
  -- data_types choices: Public, Internal, Confidential Sensitive, Confidential Restricted, ITAR, CUI
  data_types            ARRAY<STRING>,
  -- access_scope choices: Only me, My immediate team, My department,
  --   The entire organization/entity, External users or partners, Other
  access_scope          ARRAY<STRING>,
  access_scope_other    STRING,
  -- okta_sign_in choices: Yes, No, Not sure
  okta_sign_in          STRING,
  -- ai_automation choices: Yes, No, Other
  ai_automation         STRING,
  ai_automation_other   STRING,
  -- ai_systems choices: ChatGPT, Claude, Gemini, Airtable, Other
  ai_systems            ARRAY<STRING>,
  ai_systems_other      STRING,
  license_cost          NUMERIC,
  implementation_cost   NUMERIC,
  support_cost          NUMERIC,
  appeal_reason         STRING,
  rejection_reason      STRING,
  admin_notes           STRING,
  reviewed_by           STRING,
  reviewed_at           DATE,
  decision_seen         BOOL,
  submission_count      INT64,
  linked_app            STRING,  -- soft FK -> apps.record_id (plain text field in Airtable, not a real link)
  additional_notes      STRING,
  -- submitted_at / last_updated: live Airtable had NEITHER field on this table (confirmed via the
  -- Meta API), contrary to earlier documentation describing them as Created/Last modified
  -- time — a pre-existing gap that silently broke the request queue's sort-by-submission-time.
  -- Added here (table was empty at migration time) and app-set on every write going forward.
  submitted_at          TIMESTAMP,
  last_updated          TIMESTAMP,
  -- Set when Jira Automation reports the ticket Infosec opened for a /vsaq Slack request
  -- (POST /api/requests/ticket). For an existing table:
  --   ALTER TABLE `saas_directory.new_app_requests`
  --     ADD COLUMN IF NOT EXISTS ticket_key STRING, ADD COLUMN IF NOT EXISTS ticket_url STRING;
  ticket_key            STRING,
  ticket_url            STRING,
  PRIMARY KEY (record_id) NOT ENFORCED,
  FOREIGN KEY (linked_app) REFERENCES `saas_directory.apps`(record_id) NOT ENFORCED
);

-- =====================================================================================
-- License Requests 
-- =====================================================================================
CREATE TABLE `saas_directory.license_requests` (
  record_id                  STRING NOT NULL,
  requested_app              STRING,
  -- status choices: Pending, Approved, Rejected, Expired (a Pending request never handed to Helpdesk
  -- Helpdesk within a day of filing — see expirePendingWithNoTicket in licenses-handlers.js)
  status                     STRING,
  requestor_email            STRING,
  okta_full_name             STRING,
  okta_email                 STRING,
  -- entity: hardcoded single-select of 43 entity/company names in live Airtable, NOT linked to the
  -- entities table (an existing inconsistency vs. Apps.Entities, preserved here for 1:1 fidelity).
  -- See the live schema pull for the full choice list if you need to reproduce it as an app-level enum.
  entity                     STRING,
  business_reason            STRING,
  additional_notes           STRING,
  appeal_reason              STRING,
  rejection_reason           STRING,
  admin_notes                STRING,
  reviewed_by                STRING,
  reviewed_at                DATE,
  decision_seen              BOOL,
  submission_count           INT64,
  policy_acknowledged        BOOL,
  manager_name               STRING,
  manager_email              STRING,
  -- manager_approval choices: Pending, Approved, Rejected
  manager_approval           STRING,
  manager_decided_at         DATE,
  manager_approval_via       STRING,
  manager_approval_note      STRING,
  ticket_key                 STRING,
  submitted_at               TIMESTAMP,  -- app-set on write, not an Airtable-computed field
  last_updated               TIMESTAMP,  -- app-set on every write, matching Airtable's "Last Updated" convention
  ticket_url                 STRING,
  PRIMARY KEY (record_id) NOT ENFORCED
);

-- =====================================================================================
-- Activity Log 
-- =====================================================================================
CREATE TABLE `saas_directory.activity_log` (
  record_id         STRING NOT NULL,
  item              STRING,
  logged_at         TIMESTAMP,  -- app-set on write, not an Airtable-computed field
  -- action choices: Approved, Rejected, App added, App edited, App deleted, Entity edited, Entity added,
  --   Snapshot requested, Snapshot, Snapshot downloaded, Snapshot deleted
  action            STRING,
  -- area choices: License request, New app request, Directory, Entities, Exports
  area              STRING,
  related_record_id STRING,  -- Airtable field "Record ID": the id of the record this log entry is about
  requestor         STRING,
  actor_email       STRING,
  actor_name        STRING,
  details           STRING,
  email_thread      STRING,
  PRIMARY KEY (record_id) NOT ENFORCED
);

-- Core business applications group (added 2026-10-08; the column was added live with
--   ALTER TABLE `saas_directory.apps` ADD COLUMN IF NOT EXISTS core_group STRING):
--   "identity" | "business" | "security" | "productivity" | NULL when the app isn't core.

-- Folder (added 2026-10-13 by scripts/create-folders.js, with
--   ALTER TABLE `saas_directory.apps` ADD COLUMN IF NOT EXISTS folder STRING):
--   the name of the folders row the directory nests this app under, NULL at the top level.

-- =====================================================================================
-- Views: reproduce Airtable's one formula field (computed on read, same as Airtable does)
-- =====================================================================================
CREATE VIEW `saas_directory.v_apps` AS
SELECT
  a.*,
  CASE
    WHEN a.last_reviewed_by_infosec IS NULL THEN 1
    WHEN CURRENT_DATE() > DATE_ADD(a.last_reviewed_by_infosec, INTERVAL 1 YEAR) THEN 1
    ELSE 0
  END AS stale_infosec_review  -- mirrors Airtable formula: IF({Last Reviewed by InfoSec}=BLANK(),1,IF(IS_AFTER(TODAY(),DATEADD({Last Reviewed by InfoSec},1,'years')),1,0))
FROM `saas_directory.apps` a;

-- =====================================================================================
-- Scrape corrections — training data for the scrapers (not part of the Airtable port)
-- One row per field where the scraper's output differed from what was right. Written by
-- api/corrections/corrections-core.js (created on first write with CREATE TABLE IF NOT EXISTS):
--   source = admin_edit   logged when an admin saves an app after "Generate app description"
--   source = scraper_fix  seeded by scripts/seed-pricing-corrections.js after a scraper bug fix
-- =====================================================================================
CREATE TABLE IF NOT EXISTS `saas_directory.scrape_corrections` (
  correction_id   STRING NOT NULL,
  logged_at       TIMESTAMP,
  source          STRING,
  record_id       STRING,
  app_name        STRING,
  domain          STRING,
  field           STRING,   -- "App Description", "pricing.yearly", "pricing.enterprise", ...
  item            STRING,   -- plan name for per-plan pricing fields
  generated_value STRING,   -- JSON for structured values
  corrected_value STRING,
  reason          STRING,
  actor_email     STRING
);

-- =====================================================================================
-- Legacy id map — written once by scripts/migrate-rec-ids.js (2026-10-15). Traces an Airtable
-- "rec..." id quoted in an old Slack message, Jira ticket or backup file to its row's bq_ id.
-- =====================================================================================
CREATE TABLE IF NOT EXISTS `saas_directory.id_migration_map` (
  old_id      STRING NOT NULL,
  new_id      STRING NOT NULL,
  migrated_at TIMESTAMP
);
