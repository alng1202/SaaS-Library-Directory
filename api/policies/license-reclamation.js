const RECLAMATION_POLICY_FIELD = "License Reclamation Policy";

// Canonical wording for every license-request surface and for new app records. Admin edits to an
// existing app remain authoritative; this default is applied only when a record is created.
const DEFAULT_LICENSE_RECLAMATION_POLICY = `60 days inactive
The license is flagged for review. You and/or your manager will be notified by email and Slack.

90 days inactive
IT performs a final utilization scan. If the license is still inactive and there is no documented business need, IT may reclaim it.

Before reclamation
Account data will be preserved, archived, or transferred to your manager or designated business owner, as appropriate.`;

const licenseReclamationSections = () =>
  DEFAULT_LICENSE_RECLAMATION_POLICY.split(/\n\s*\n/).filter(Boolean);

module.exports = {
  DEFAULT_LICENSE_RECLAMATION_POLICY,
  RECLAMATION_POLICY_FIELD,
  licenseReclamationSections
};
