/**
 * Cloud App Directory — start the background pricing job for one app
 * -------------------------------------------------------------------
 * The web service has no browser, and an admin's Update pricing has to answer in seconds. When
 * the page needs a browser to show its prices and there's no background reading of it yet (a new
 * app, or a page that changed), the service starts the Cloud Run Job "pricing-refresh" for just
 * that app (refresh-job.js --only "<name>") and tells the admin to check back in a couple of
 * minutes. Nightly runs of the same job cover every app.
 *
 * Authenticates as the service's own identity (the metadata server), so it only works on Cloud
 * Run; elsewhere it reports that it couldn't start, and local runs have a browser of their own.
 *
 * Node 18+. No dependencies.
 */
const JOB = process.env.PRICING_JOB || "pricing-refresh";
const REGION = process.env.PRICING_JOB_REGION || "us-central1";
const AGAIN_AFTER_MS = 10 * 60 * 1000;   // one background read per app per 10 minutes
const started = new Map();               // app name (lower case) → when its read was started

async function serviceToken() {
  const r = await fetch("http://metadata.google.internal/computeMetadata/v1/instance/service-accounts/default/token",
    { headers: { "Metadata-Flavor": "Google" }, signal: AbortSignal.timeout(1500) });
  if (!r.ok) throw new Error(`metadata server ${r.status}`);
  return (await r.json()).access_token;
}

/**
 * Start a background read of one app's pricing page. Resolves to { started: true }, or
 * { started: false, reason } (already started recently, or not on Cloud Run). Never throws.
 */
async function readInBackground(appName) {
  const key = String(appName || "").toLowerCase();
  if (!key) return { started: false, reason: "no app name" };
  if (Date.now() - (started.get(key) || 0) < AGAIN_AFTER_MS) return { started: false, reason: "already reading", startedAt: started.get(key) };
  try {
    const project = process.env.GOOGLE_CLOUD_PROJECT;
    if (!project) throw new Error("GOOGLE_CLOUD_PROJECT not set");
    const r = await fetch(`https://run.googleapis.com/v2/projects/${project}/locations/${REGION}/jobs/${JOB}:run`, {
      method: "POST", headers: { Authorization: `Bearer ${await serviceToken()}`, "Content-Type": "application/json" },
      body: JSON.stringify({ overrides: { containerOverrides: [{ args: ["--only", appName, "--concurrency=1"] }] } }),
      signal: AbortSignal.timeout(5000)
    });
    if (!r.ok) throw new Error(`Cloud Run ${r.status}: ${(await r.text()).slice(0, 200)}`);
    started.set(key, Date.now());
    return { started: true };
  } catch (e) {
    console.error(`[pricing] couldn't start a background read for ${appName}:`, e.message || e);
    return { started: false, reason: String(e.message || e) };
  }
}

module.exports = { readInBackground };
