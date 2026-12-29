/**
 * Cloud App Directory — tiny local dev server  (zero dependencies, Node 18+)
 * -------------------------------------------------------------------------
 * Run it with:   node server.js
 * Then open:     http://localhost:3000
 *
 * Serves the directory page and its API routes. Free, local and private: the only outbound request is
 * your own machine fetching the website you're cataloging. Nothing goes through any
 * third-party relay, and no API key is involved.
 *
 * (Proxy mode reads/writes BigQuery through this server; a legacy direct-from-the-browser
 * mode still exists in index.html for local/preview use only — see CONFIG in index.html.)
 */
require("./load-env");   // populate process.env from .env.local (must be first)
// Demo: people sign in with the demo accounts in api/auth/demo-accounts.js instead of Google.
const demoAccounts = require("./api/auth/demo-accounts");
const importJobs = require("./api/import/import-jobs");
const http = require("http");
const fs = require("fs");
const path = require("path");
const { scrapeAndEnrich } = require("./api/scrape/scrape-core");
const { logGeneratedCorrections, applyKnownCorrections } = require("./api/corrections/corrections-core");
const { scrapePricing, keepSavedVariants } = require("./api/scrape/pricing-core");
const { getRenderer } = require("./api/scrape/render-core");
const { recordPage, latestBrowserReading } = require("./api/scrape/training-core");
const { readInBackground } = require("./api/scrape/refresh-core");
const PRICING_FRESH_MS = 36 * 60 * 60 * 1000;   // see the Update pricing endpoint
// Requiring it also makes every scrape use what verified readings have taught the scraper.
const { learnFromApp } = require("./api/scrape/knowledge-core");
const { checkDomainMove } = require("./api/scrape/domain-moves");
const { resolveUser } = require("./api/auth/auth-core");
const { ADMIN_GROUP } = require("./api/auth/groups-core");
const googleOAuth = require("./api/auth/google-oauth");
const { listRecords, searchByName, getRecord, createRecord, updateRecord, deleteRecord, toSafe, approvedOnly, isApprovedRec, isNotApprovedRec, withEntityNames, resolveEntityWrite } = require("./api/apps/apps-core");
const requests = require("./api/requests/requests-handlers");
const licenses = require("./api/licenses/licenses-handlers");
const entities = require("./api/entities/entities-handlers");
const categories = require("./api/categories/categories-handlers");
const folders = require("./api/folders/folders-handlers");
const vendorContracts = require("./api/contracts/vendor-contracts");
const activity = require("./api/activity/activity-handlers");
const jiraAppImport = require("./api/jira/jira-app-import");
const { logActivity, describeChanges, describeRecord, ACTIONS, AREAS } = require("./api/activity/activity-core");
const notify = require("./api/notify/notify-core");
const { lookupApp } = require("./api/sheets/sheets-core");
const exportsHandlers = require("./api/exports/exports-handlers");
const contracts = require("./api/contracts/contracts-handlers");
const { assemblePage } = require("./api/page/assemble-page");
// An app's Contract Status (field-maps.js): no copy on file, terms on file, or no contract at all.
const CONTRACT_STATUSES = ["unavailable", "available", "subscription"];

// Resolve the caller's identity + role from the Google session or local x-dev-* simulation headers.
// The BigQuery service-account credentials live server-side; see api/bigquery/bq-core.js.
const meFromReq = req => resolveUser({
  sessionEmail: googleOAuth.sessionEmail(req),
  devUser: req.headers["x-dev-user"],
  devRole: req.headers["x-dev-role"],
  preferDev: req.headers["x-dev-mode"] === "true",
  // Local identity simulation is opt-in. Keep this disabled unless the local
  // developer environment explicitly enables it in .env.local.
  allowDev: process.env.ALLOW_DEV_AUTH === "true"
  // Display name is attached after the fact: it is never part of resolving WHO someone is or
  // WHAT they may do, only of writing down who did it.
}).then(me => ({ ...me, name: googleOAuth.sessionName(req) }));

const PORT = process.env.PORT || 3000;
// The page is index.html with the CSS/JS files under frontend/ inlined (see api/page/assemble-page.js).
// The deployed artifact is immutable, so production builds it once at startup. Development rebuilds
// it on every page view so frontend edits still appear without a restart.
const HTML = process.env.NODE_ENV === "production" ? assemblePage() : null;

function send(res, status, type, body) {
  res.writeHead(status, { "Content-Type": type, "Cache-Control": "no-store", "Access-Control-Allow-Origin": "*" });
  res.end(body);
}

// Collect a JSON request body (capped at 1 MB by default, same as the older inline handlers above).
function readJsonBody(req, done, limit = 1e6) {
  let body = "";
  req.on("data", c => { body += c; if (body.length > limit) req.destroy(); });
  req.on("end", () => {
    try { done(null, JSON.parse(body || "{}")); }
    catch (e) { done(e); }
  });
}

const server = http.createServer((req, res) => {
  const requestUrl = new URL(req.url, "http://localhost");
  // --- CORS preflight (lets the page reach this server even when opened via file://) ---
  if (req.method === "OPTIONS") {
    res.writeHead(204, {
      "Access-Control-Allow-Origin": "*",
      "Access-Control-Allow-Methods": "POST, GET, PATCH, DELETE, OPTIONS",
      "Access-Control-Allow-Headers": "Content-Type, x-dev-user, x-dev-role, x-dev-mode, x-webhook-secret"
    });
    res.end();
    return;
  }

  // --- Demo sign-in: email + password checked against the demo accounts ------
  if (req.method === "GET" && requestUrl.pathname === "/auth/demo-accounts") {
    send(res, 200, "application/json", JSON.stringify({ accounts: demoAccounts.publicAccounts() }));
    return;
  }
  if (req.method === "POST" && requestUrl.pathname === "/auth/demo-login") {
    readJsonBody(req, (err, body) => {
      if (err) return send(res, 400, "application/json", JSON.stringify({ error: "invalid JSON body" }));
      const account = demoAccounts.checkLogin(body.email, body.password);
      if (!account) {
        console.log(`[AUTH] demo sign-in failed for ${String(body.email || "(none)").slice(0, 80)}`);
        // A short pause, like a real login, so guessing is slow.
        return setTimeout(() => send(res, 401, "application/json", JSON.stringify({ error: "That email and password don't match a demo account." })), 400);
      }
      console.log(`[AUTH] demo sign-in: ${account.email}`);
      res.writeHead(200, { "Content-Type": "application/json", "Cache-Control": "no-store", "Set-Cookie": googleOAuth.sessionCookie(req, account.email, account.name) });
      res.end(JSON.stringify({ ok: true }));
    });
    return;
  }

  // --- Native Google OAuth (works on localhost and any Node host) -------------
  if (req.method === "GET" && requestUrl.pathname === "/auth/google") {
    try {
      // Demo: no Google sign-in configured, so go back to the page and its demo sign-in bar.
      if (!googleOAuth.configured()) { res.writeHead(302, { Location: "/", "Cache-Control": "no-store" }); res.end(); return; }
      const location = googleOAuth.begin(req, requestUrl.searchParams.get("returnTo"));
      res.writeHead(302, { Location: location, "Cache-Control": "no-store" });res.end();
    } catch (error) {
      send(res, 503, "text/plain; charset=utf-8", `Google sign-in is not configured: ${error.message}`);
    }
    return;
  }
  if (req.method === "GET" && requestUrl.pathname === "/auth/google/callback") {
    googleOAuth.complete(req, requestUrl.searchParams).then(result => {
      console.log(`[AUTH] OAuth callback: session email=${result.sessionEmail || "(no email)"} at ${new Date().toISOString()}`);
      res.writeHead(302, { Location: result.returnTo, "Set-Cookie": result.cookie, "Cache-Control": "no-store" });res.end();
    }).catch(error => {
      console.log(`[AUTH] OAuth callback FAILED: ${error.message} at ${new Date().toISOString()}`);
      send(res, 401, "text/plain; charset=utf-8", `Google sign-in failed: ${error.message}`);
    });
    return;
  }
  if (req.method === "GET" && requestUrl.pathname === "/auth/logout") {
    res.writeHead(302, { Location: "/", "Set-Cookie": googleOAuth.clearCookie(req), "Cache-Control": "no-store" });res.end();
    return;
  }

  // --- Scraper endpoint ---
  // The app's details only. Generate asks /api/scrape/pricing (below) for the plans at the same
  // time: a pricing page loaded in a browser takes 5–20 seconds, and the description takes well
  // under one, so it no longer waits for them.
  if (req.method === "POST" && req.url === "/api/scrape") {
    let body = "";
    req.on("data", c => { body += c; if (body.length > 1e6) req.destroy(); });
    req.on("end", async () => {
      try {
        const { url, name } = JSON.parse(body || "{}");
        if (!url) return send(res, 400, "application/json", JSON.stringify({ error: "url is required" }));
        const result = await scrapeAndEnrich(url, name);
        // Mistakes already corrected for this site (scrape_corrections) are not repeated.
        const corrected = await applyKnownCorrections(result, [url, result.vendorUrl, result.appUrl]);
        if (corrected.length) result.corrected = corrected;
        send(res, 200, "application/json", JSON.stringify(result));
      } catch (e) {
        send(res, 502, "application/json", JSON.stringify({ error: "could not scrape: " + (e.message || e) }));
      }
    });
    return;
  }

  // --- Has this app's site moved to a new domain? (admins only) ---
  // Asked before Generate / Pull pricing so the admin can choose the old or the new domain.
  if (req.method === "GET" && requestUrl.pathname === "/api/scrape/domain-move") {
    meFromReq(req).then(async me => {
      if (me.role !== "admin") return send(res, 403, "application/json", JSON.stringify({ error: `this requires membership in ${ADMIN_GROUP}` }));
      const url = requestUrl.searchParams.get("url");
      if (!url) return send(res, 400, "application/json", JSON.stringify({ error: "url is required" }));
      send(res, 200, "application/json", JSON.stringify(await checkDomainMove(url)));
    }).catch(e => send(res, 500, "application/json", JSON.stringify({ error: e.message || String(e) })));
    return;
  }

  // --- Pricing re-check for one app (admins only) ---
  // How old the background job's reading may be and still answer Update pricing on its own: it runs
  // nightly, so a day and a half covers a missed night.
  // Backs the "Update pricing" buttons and the pricing half of "Generate app description" (which
  // sends only appUrl: the address typed into the form). Returns the scraped pricing without saving it;
  // the browser saves it through PATCH /api/apps/:id so the write is logged like any other edit.
  if (req.method === "POST" && requestUrl.pathname === "/api/scrape/pricing") {
    readJsonBody(req, async (err, payload) => {
      if (err) return send(res, 400, "application/json", JSON.stringify({ error: "invalid JSON body" }));
      try {
        const me = await meFromReq(req);
        if (me.role !== "admin") return send(res, 403, "application/json", JSON.stringify({ error: `this requires membership in ${ADMIN_GROUP}` }));
        const { appUrl, vendorUrl, name } = payload || {};
        if (!appUrl && !vendorUrl) return send(res, 400, "application/json", JSON.stringify({ error: "appUrl or vendorUrl is required" }));
        // Renders JavaScript-built pricing pages when a local Chrome is available; null on Cloud Run.
        const render = await getRenderer();
        const answer = async (pricing, extra = {}) => {
          await applyKnownCorrections(pricing, [appUrl, vendorUrl], { pricingOnly: true });
          // A plan the page only prices "From $X" (Claude's Max) keeps the saved prices of its versions.
          const record = name && (await listRecords().catch(() => [])).find(r => String((r.fields || {})["App Name"] || "").toLowerCase() === name.toLowerCase());
          let saved = null;
          const stored = record && record.fields.Pricing;
          try { saved = typeof stored === "string" ? JSON.parse(stored) : stored || null; } catch (e) { /* none saved */ }
          keepSavedVariants(pricing, saved);
          send(res, 200, "application/json", JSON.stringify({ ...pricing, ...extra }));
        };
        // Without a browser, a recent reading by the background job (api/scrape/refresh-job.js,
        // nightly, with Chromium) answers at once: pages like ActiveCampaign's only show prices in
        // a browser, and a browser read takes far longer than an admin should wait.
        // Only a reading that found something answers on its own: one the job couldn't read (a bot
        // wall in front of Google's network, a hand-entered vendor like Adobe) gets the live check.
        const background = !render && name ? await latestBrowserReading(name).catch(() => null) : null;
        const usable = background && ["found", "quote"].includes(background.pricing.status);
        if (usable && Date.now() - Date.parse(background.readAt) < PRICING_FRESH_MS) return answer(background.pricing, { readAt: background.readAt });
        const capture = {};
        const pricing = await scrapePricing({ appUrl, vendorUrl, name, render, capture });
        // The page and the raw reading become training data for the pricing model; not awaited, and
        // read before the corrections below change the reading.
        recordPage({ capture, pricing, appName: name, appUrl, vendorUrl, scraper: render ? "browser" : "rules" });
        // A page that needs a browser: an older background reading is better than none; with none,
        // start one for this app (a minute or two) if it's in the directory, and say so. Not when the
        // browser already tried it recently and failed too (Adobe): another try would fail the same way.
        if (!render && pricing.status === "unreadable") {
          if (usable) return answer(background.pricing, { readAt: background.readAt });
          const triedRecently = background && Date.now() - Date.parse(background.readAt) < PRICING_FRESH_MS;
          const known = name && (await listRecords()).some(r => String((r.fields || {})["App Name"] || "").toLowerCase() === name.toLowerCase());
          if (known && !triedRecently && (await readInBackground(name)).started) return answer(pricing, { readingInBackground: true });
        }
        await answer(pricing);
      } catch (e) {
        send(res, 502, "application/json", JSON.stringify({ error: String(e.message || e) }));
      }
    });
    return;
  }

  // --- Northwind contract prices (admins only) ---
  // Preview reads an uploaded contract export and returns what an import would change; apply
  // writes it (and backs the Renew button). Admin role is re-checked in the handlers.
  if (requestUrl.pathname === "/api/contracts/preview" || requestUrl.pathname === "/api/contracts/apply") {
    if (req.method !== "POST") {
      send(res, 405, "application/json", JSON.stringify({ error: "method not allowed" }));
      return;
    }
    const preview = requestUrl.pathname.endsWith("/preview");
    readJsonBody(req, (err, payload) => {
      if (err) return send(res, 400, "application/json", JSON.stringify({ error: "invalid JSON body (an uploaded file is limited to 10 MB)" }));
      meFromReq(req).then(me => (preview ? contracts.handlePreview : contracts.handleApply)(me, payload))
        .then(result => send(res, result.status, "application/json", JSON.stringify(result.body)))
        .catch(e => send(res, e.status || 502, "application/json", JSON.stringify({ error: String(e.message || e) })));
    }, preview ? 14e6 : 2e6);
    return;
  }

  // --- Who am I? (identity + role) ---
  // Local dev honors the x-dev-user / x-dev-role simulation headers set by the LOCAL-DEV login bar
  // (enable locally with ALLOW_DEV_AUTH=true). Production reads the verified Google OAuth session.
  if (req.method === "GET" && req.url === "/api/me") {
    const allowDev = process.env.ALLOW_DEV_AUTH === "true";
    resolveUser({
      sessionEmail: googleOAuth.sessionEmail(req),
      devUser: req.headers["x-dev-user"],
      devRole: req.headers["x-dev-role"],
      preferDev: req.headers["x-dev-mode"] === "true",
      allowDev
    })
      .then(u => {
        if (u.email) console.log(`[API/me] ${u.email} -> role=${u.role}`);
        send(res, 200, "application/json", JSON.stringify(u));
      })
      // Report WHICH account is stuck. Without this the browser only learns that
      // verification failed, renders a "Sign in" button for an already-signed-in
      // session, and the user loops through OAuth back into the same error with no
      // way to reach the sign-out route.
      .catch(e => {
        const email = googleOAuth.sessionEmail(req) || "(unknown)";
        console.log(`[API/me] ${email} -> 503 ERROR: ${e.message}`);
        send(res, 503, "application/json", JSON.stringify({
          error: "Could not verify Google Group membership",
          detail: String(e.message || e),
          email: googleOAuth.sessionEmail(req) || null
        }));
      });
    return;
  }

  // --- Apps data proxy ---------------------------------------------------------
  // Exact-name request pre-check. Non-admins cannot list rejected/pending apps through /api/apps,
  // but they still need to be stopped from filing another assessment for one. Return only the
  // canonical name and coarse approval state; no hidden directory fields leave the server.
  if (req.method === "GET" && requestUrl.pathname === "/api/apps/request-check") {
    meFromReq(req).then(async me => {
      if (!me.email) return send(res, 401, "application/json", JSON.stringify({ error: "not authenticated" }));
      if (me.role === "blocked") return send(res, 403, "application/json", JSON.stringify({ error: "not authorized to view this directory" }));
      const name = String(requestUrl.searchParams.get("name") || "").trim();
      if (!name) return send(res, 400, "application/json", JSON.stringify({ error: "name is required" }));
      const found = await searchByName(name, { limit: 1 });
      const exact = found.exact;
      const fields = (exact && exact.fields) || {};
      const approval = !exact ? "missing" : isApprovedRec(exact) ? "approved" : isNotApprovedRec(exact) ? "not-approved" : "pending";
      send(res, 200, "application/json", JSON.stringify({ exact: !!exact, name: exact ? fields["App Name"] || name : "", approval }));
    }).catch(e => send(res, 502, "application/json", JSON.stringify({ error: String(e.message || e) })));
    return;
  }

  // READ: any authenticated user. Admin-only fields are stripped for non-admins here
  // (server-side), so read-only users can't see them even via dev tools.
  if (req.method === "GET" && req.url === "/api/apps") {
    meFromReq(req).then(async me => {
      if (!me.email) return send(res, 401, "application/json", JSON.stringify({ error: "not authenticated" }));
      if (me.role === "blocked") return send(res, 403, "application/json", JSON.stringify({ error: "not authorized to view this directory" }));
      const admin = me.role === "admin";
      const all = await listRecords();
      // non-admins only get approved apps, and only live entity tags (see RESTRICTED_FIELDS)
      const records = toSafe(await withEntityNames(admin ? all : approvedOnly(all)), admin);
      send(res, 200, "application/json", JSON.stringify({ records, role: me.role, privileged: admin }));
    }).catch(e => send(res, 502, "application/json", JSON.stringify({ error: String(e.message || e) })));
    return;
  }
  // --- Bulk import of an app list (admins only): start, poll, cancel, undo -------
  if (requestUrl.pathname === "/api/import/jobs" || requestUrl.pathname.startsWith("/api/import/jobs/")) {
    const json = (status, body) => send(res, status, "application/json", JSON.stringify(body));
    const fail = e => json(e.status || 500, { error: String(e.message || e) });
    const [, , , , id, verb] = requestUrl.pathname.split("/");   // /api/import/jobs/:id/:verb
    meFromReq(req).then(me => {
      if (me.role !== "admin") return json(403, { error: `this requires membership in ${ADMIN_GROUP}` });
      if (req.method === "GET" && !id) return json(200, { job: importJobs.latestJob(), maxItems: importJobs.MAX_ITEMS });
      if (req.method === "GET" && id && !verb) return json(200, { job: importJobs.getJob(id) });
      if (req.method === "POST" && !id) {
        return readJsonBody(req, (err, body) => {
          if (err) return json(400, { error: "invalid JSON body" });
          importJobs.startImport(body || {}, me).then(job => json(200, { job })).catch(fail);
        });
      }
      if (req.method === "POST" && id && verb === "cancel") return json(200, { job: importJobs.cancelJob(id) });
      if (req.method === "POST" && id && verb === "undo") return importJobs.undoJob(id, me).then(job => json(200, { job })).catch(fail);
      json(404, { error: "not found" });
    }).catch(fail);
    return;
  }

  // WRITE (create): itops admins only — role is re-checked on the SERVER, not trusted from the client.
  if (req.method === "POST" && req.url === "/api/apps") {
    let body = "";
    req.on("data", c => { body += c; if (body.length > 1e6) req.destroy(); });
    req.on("end", async () => {
      try {
        const me = await meFromReq(req);
        if (me.role !== "admin") return send(res, 403, "application/json", JSON.stringify({ error: `write access requires membership in ${ADMIN_GROUP}` }));
        const { fields, generated } = JSON.parse(body || "{}");
        if (!fields) return send(res, 400, "application/json", JSON.stringify({ error: "fields is required" }));
        const created = await createRecord(await resolveEntityWrite(fields));
        if (generated) await logGeneratedCorrections({ generated, fields, recordId: created.id, actorEmail: me.email });
        // Pricing an admin saves is a verified reading: the scraper learns from it (not awaited).
        if (fields.Pricing) learnFromApp({ recordId: created.id }, { source: "admin_save" });
        // Logged after the write, so a log failure can't lose an app that was actually added.
        await logActivity({
          action: ACTIONS.APP_ADDED, area: AREAS.DIRECTORY, recordId: created.id,
          item: (created.fields || {})["App Name"], actorEmail: me.email, actorName: me.name,
          details: describeRecord(created.fields)
        });
        send(res, 200, "application/json", JSON.stringify((await withEntityNames([created]))[0]));
      } catch (e) {
        send(res, e.status || 502, "application/json", JSON.stringify({ error: String(e.message || e) }));
      }
    });
    return;
  }
  // WRITE (update): itops admins only — e.g. approve/reject an app.
  if (req.method === "PATCH" && req.url.startsWith("/api/apps/")) {
    const id = decodeURIComponent(req.url.slice("/api/apps/".length));
    let body = "";
    req.on("data", c => { body += c; if (body.length > 1e6) req.destroy(); });
    req.on("end", async () => {
      try {
        const me = await meFromReq(req);
        if (me.role !== "admin") return send(res, 403, "application/json", JSON.stringify({ error: `write access requires membership in ${ADMIN_GROUP}` }));
        const { fields, generated, unreviewed } = JSON.parse(body || "{}");
        if (!id || !fields) return send(res, 400, "application/json", JSON.stringify({ error: "record id and fields are required" }));
        if (fields["Contract Status"] != null && !CONTRACT_STATUSES.includes(fields["Contract Status"])) return send(res, 400, "application/json", JSON.stringify({ error: `Contract Status must be one of ${CONTRACT_STATUSES.join(", ")}` }));
        if (fields["Subscription Seats"] != null && !(Number.isInteger(fields["Subscription Seats"]) && fields["Subscription Seats"] > 0)) return send(res, 400, "application/json", JSON.stringify({ error: "Subscription Seats must be a whole number above 0" }));
        const patch = await resolveEntityWrite(fields);
        // Read first purely to diff against: the write's own response returns the merged
        // record, which can't tell you what the values were a moment earlier.
        const before = await getRecord(id).catch(() => null);
        // `before` doubles as the base for the saved record, so the write isn't read back.
        const updated = await updateRecord(id, patch, { before });
        // Pricing an admin saves is a verified reading: the scraper learns from it (not awaited).
        // A save no one reviewed (Update pricing on an app with no pricing yet) is not.
        if (fields.Pricing && !unreviewed) learnFromApp({ recordId: id }, { source: "admin_save" });
        const changes = describeChanges(before && before.fields, patch);
        // The two log writes go to different tables, so they run side by side rather than one
        // after the other. Both finish before the response: Cloud Run may pause work left running
        // after it. A patch that changed nothing is a no-op the log shouldn't claim as an edit.
        await Promise.all([
          generated && logGeneratedCorrections({ generated, fields, recordId: id, actorEmail: me.email, saved: (before && before.fields) || {} }),
          changes && logActivity({
            action: ACTIONS.APP_EDITED, area: AREAS.DIRECTORY, recordId: id,
            item: (updated.fields || {})["App Name"], actorEmail: me.email, actorName: me.name,
            details: changes
          })
        ]);
        send(res, 200, "application/json", JSON.stringify((await withEntityNames([updated]))[0]));
      } catch (e) {
        send(res, e.status || 502, "application/json", JSON.stringify({ error: String(e.message || e) }));
      }
    });
    return;
  }
  // WRITE (delete): itops admins only.
  if (req.method === "DELETE" && req.url.startsWith("/api/apps/")) {
    const id = decodeURIComponent(req.url.slice("/api/apps/".length));
    meFromReq(req).then(async me => {
      if (me.role !== "admin") return send(res, 403, "application/json", JSON.stringify({ error: `write access requires membership in ${ADMIN_GROUP}` }));
      if (!id) return send(res, 400, "application/json", JSON.stringify({ error: "record id is required" }));
      // Snapshot BEFORE destroying it. A delete is the one action with nothing left to inspect
      // afterwards, so the log row is the only remaining trace of what the entry contained.
      const doomed = await getRecord(id).catch(() => null);
      // BigQuery's DELETE succeeds silently on zero matching rows (unlike the old data source's
      // DELETE, which 404'd on a missing record and aborted the route before logActivity ran) — without this
      // check, deleting an id that doesn't exist would still return 200 and write a phantom,
      // item-less "App deleted" activity-log entry.
      if (!doomed) return send(res, 404, "application/json", JSON.stringify({ error: "app not found" }));
      const result = await deleteRecord(id);
      await logActivity({
        action: ACTIONS.APP_DELETED, area: AREAS.DIRECTORY, recordId: id,
        item: doomed && (doomed.fields || {})["App Name"], actorEmail: me.email, actorName: me.name,
        details: doomed ? describeRecord(doomed.fields) : "(record could not be read before deletion)"
      });
      send(res, 200, "application/json", JSON.stringify(result));
    }).catch(e => send(res, 502, "application/json", JSON.stringify({ error: String(e.message || e) })));
    return;
  }

  // --- Manager lookup for the request form ------------------------------------
  // Same ordering requirement as the routes below: after the workflow router, "manager-lookup"
  // reads as a record id and a GET falls through to handleList instead of this. Session-gated,
  // not a shared secret — this is per-user data read for the person making the request.
  if (requestUrl.pathname === "/api/licenses/manager-lookup") {
    if (req.method !== "GET") {
      send(res, 405, "application/json", JSON.stringify({ error: "method not allowed" }));
      return;
    }
    meFromReq(req).then(me => licenses.handleManagerLookup(me))
      .then(result => send(res, result.status, "application/json", JSON.stringify(result.body)))
      .catch(e => send(res, 502, "application/json", JSON.stringify({ error: String(e.message || e) })));
    return;
  }

  // --- Jira ticket webhooks ---------------------------------------------------
  // MUST be matched before the workflow router below, which would otherwise read "resolved" as a
  // record id and route a POST straight into handleCreate — filing a licence request out of a
  // webhook body. No session: Jira cannot hold one, so the shared secret is the whole gate.
  if (requestUrl.pathname === "/api/licenses/ticket" || requestUrl.pathname === "/api/licenses/manager-approved" || requestUrl.pathname === "/api/licenses/resolved") {
    if (req.method !== "POST") {
      send(res, 405, "application/json", JSON.stringify({ error: "method not allowed" }));
      return;
    }
    readJsonBody(req, (err, payload) => {
      if (err) return send(res, 400, "application/json", JSON.stringify({ error: "invalid JSON body" }));
      const handler = requestUrl.pathname.endsWith("/ticket") ? licenses.handleTicket
        : requestUrl.pathname.endsWith("/manager-approved") ? licenses.handleManagerApproved
        : licenses.handleResolved;
      handler(req.headers, payload)
        .then(result => send(res, result.status, "application/json", JSON.stringify(result.body)))
        .catch(e => send(res, 502, "application/json", JSON.stringify({ error: String(e.message || e) })));
    });
    return;
  }

  // Ticket Infosec opened for a /vsaq Slack request. Same rules as the licence webhooks above:
  // no session, shared secret only, and matched ahead of the workflow router.
  if (requestUrl.pathname === "/api/requests/ticket") {
    if (req.method !== "POST") {
      send(res, 405, "application/json", JSON.stringify({ error: "method not allowed" }));
      return;
    }
    readJsonBody(req, (err, payload) => {
      if (err) return send(res, 400, "application/json", JSON.stringify({ error: "invalid JSON body" }));
      requests.handleTicket(req.headers, payload)
        .then(result => send(res, result.status, "application/json", JSON.stringify(result.body)))
        .catch(e => send(res, 502, "application/json", JSON.stringify({ error: String(e.message || e) })));
    });
    return;
  }

  // A resolved, approved VSAQ ticket in IO ("SaaS Review Completed - Approved - VSAQ Request - <App>")
  // becomes a Pending New App Request. The body contains all issue data; this route never calls Jira
  // or needs an API token. See docs/jira-approved-app-import.md for the IO Automation rule.
  if (requestUrl.pathname === "/api/apps/jira-approved") {
    if (req.method !== "POST") {
      send(res, 405, "application/json", JSON.stringify({ error: "method not allowed" }));
      return;
    }
    readJsonBody(req, (err, payload) => {
      if (err) return send(res, 400, "application/json", JSON.stringify({ error: "invalid JSON body" }));
      jiraAppImport.handle(req.headers, payload)
        .then(result => send(res, result.status, "application/json", JSON.stringify(result.body)))
        .catch(e => send(res, e.status || 502, "application/json", JSON.stringify({ error: String(e.message || e) })));
    });
    return;
  }

  // --- Request workflows ------------------------------------------------------
  // Each queue has its own BigQuery table and handler module, while identity and ownership rules
  // remain centralized:
  //   /api/requests  → new-app VSAQ assessments   (api/requests/)
  //   /api/licenses  → seat requests              (api/licenses/)
  //   /api/entities  → entity management          (api/entities/)
  //   /api/categories → category management       (api/categories/) — also takes DELETE
  //   /api/folders   → directory folders           (api/folders/) — also takes DELETE
  //   /api/activity  → read-only activity log     (api/activity/)
  //   /api/vendor-contracts → contracts billed to a vendor (api/contracts/vendor-contracts.js) — admins only, takes DELETE
  // They expose the same GET / POST / PATCH shape, so the routing is identical.
  const workflow = requestUrl.pathname.startsWith("/api/requests") ? { prefix: "/api/requests", handlers: requests }
    : requestUrl.pathname.startsWith("/api/licenses") ? { prefix: "/api/licenses", handlers: licenses }
    : requestUrl.pathname.startsWith("/api/entities") ? { prefix: "/api/entities", handlers: entities }
    : requestUrl.pathname.startsWith("/api/categories") ? { prefix: "/api/categories", handlers: categories }
    : requestUrl.pathname.startsWith("/api/folders") ? { prefix: "/api/folders", handlers: folders }
    : requestUrl.pathname.startsWith("/api/vendor-contracts") ? { prefix: "/api/vendor-contracts", handlers: vendorContracts }
    // Read-only: it exposes handleList and nothing else, so POST/PATCH fall through to the
    // 405 below rather than needing a guard of their own.
    : requestUrl.pathname.startsWith("/api/activity") ? { prefix: "/api/activity", handlers: activity }
    : null;
  if (workflow && (requestUrl.pathname === workflow.prefix || requestUrl.pathname.startsWith(workflow.prefix + "/"))) {
    const id = requestUrl.pathname.startsWith(workflow.prefix + "/")
      ? decodeURIComponent(requestUrl.pathname.slice(workflow.prefix.length + 1))
      : "";
    const run = (handler, payload) => meFromReq(req)
      .then(me => handler(me, payload))
      .then(result => send(res, result.status, "application/json", JSON.stringify(result.body)))
      .catch(e => send(res, 502, "application/json", JSON.stringify({ error: String(e.message || e) })));

    if (req.method === "GET") { run(workflow.handlers.handleList); return; }
    // Only workflows that export handleDelete accept DELETE; the rest fall through to the 405 below.
    if (req.method === "DELETE" && typeof workflow.handlers.handleDelete === "function") {
      run(me => workflow.handlers.handleDelete(me, id));
      return;
    }
    if (req.method === "POST" || req.method === "PATCH") {
      // A read-only workflow simply doesn't export a writer. Answer 405 rather than calling
      // undefined and reporting the resulting TypeError as a 502 upstream failure.
      const writer = req.method === "POST" ? workflow.handlers.handleCreate : workflow.handlers.handlePatch;
      if (typeof writer !== "function") {
        send(res, 405, "application/json", JSON.stringify({ error: "method not allowed" }));
        return;
      }
      readJsonBody(req, (err, payload) => {
        if (err) return send(res, 400, "application/json", JSON.stringify({ error: "invalid JSON body" }));
        if (req.method === "POST") run(writer, payload);
        else run((me, body) => writer(me, id, body), payload);
      });
      return;
    }
    send(res, 405, "application/json", JSON.stringify({ error: "method not allowed" }));
    return;
  }

  // --- Legacy spreadsheet prefill (read-only) ---
  // Admin-only, and re-checked here rather than trusted from the client: the sheet carries
  // sponsor names, vendor contacts and InfoSec review dates that end users have no business
  // reading. Nothing writes back — the sheet stays InfoSec's to edit.
  if (req.method === "GET" && requestUrl.pathname === "/api/sheets/lookup") {
    meFromReq(req).then(async me => {
      if (me.role !== "admin") {
        return send(res, 403, "application/json", JSON.stringify({ error: `this requires membership in ${ADMIN_GROUP}` }));
      }
      const name = (requestUrl.searchParams.get("name") || "").trim();
      if (!name) return send(res, 400, "application/json", JSON.stringify({ error: "name is required" }));
      const result = await lookupApp(name, {
        sheetRow: requestUrl.searchParams.get("row"),
        force: requestUrl.searchParams.get("force") === "1"
      });
      send(res, 200, "application/json", JSON.stringify(result));
    }).catch(e => send(res, 502, "application/json", JSON.stringify({ error: String(e.message || e) })));
    return;
  }

  // --- Snapshot exports (CSV/PDF/Excel, admin only) ---------------------------
  // A snapshot is a filtered export of the Activity Log, stored in Cloud Storage rather than a
  // new BigQuery table — see api/exports/exports-core.js and api/gcs/gcs-core.js.
  if (requestUrl.pathname === "/api/snapshots") {
    if (req.method === "GET") {
      meFromReq(req).then(me => exportsHandlers.handleList(me))
        .then(result => send(res, result.status, "application/json", JSON.stringify(result.body)))
        .catch(e => send(res, 502, "application/json", JSON.stringify({ error: String(e.message || e) })));
      return;
    }
    if (req.method === "POST") {
      readJsonBody(req, (err, payload) => {
        if (err) return send(res, 400, "application/json", JSON.stringify({ error: "invalid JSON body" }));
        meFromReq(req).then(me => exportsHandlers.handleCreate(me, payload))
          .then(result => send(res, result.status, "application/json", JSON.stringify(result.body)))
          .catch(e => send(res, 502, "application/json", JSON.stringify({ error: String(e.message || e) })));
      });
      return;
    }
    send(res, 405, "application/json", JSON.stringify({ error: "method not allowed" }));
    return;
  }
  {
    const m = requestUrl.pathname.match(/^\/api\/snapshots\/([^/]+)\/download$/);
    if (m) {
      if (req.method !== "GET") {
        send(res, 405, "application/json", JSON.stringify({ error: "method not allowed" }));
        return;
      }
      meFromReq(req).then(me => exportsHandlers.handleDownload(me, decodeURIComponent(m[1])))
        .then(result => {
          if (!result.binary) return send(res, result.status, "application/json", JSON.stringify(result.body));
          res.writeHead(200, {
            "Content-Type": result.contentType,
            "Content-Disposition": `attachment; filename="${result.filename}"`,
            "Cache-Control": "no-store",
            "Access-Control-Allow-Origin": "*"
          });
          res.end(result.buffer);
        })
        .catch(e => send(res, 502, "application/json", JSON.stringify({ error: String(e.message || e) })));
      return;
    }
  }
  {
    const m = requestUrl.pathname.match(/^\/api\/snapshots\/([^/]+)$/);
    if (m) {
      if (req.method !== "DELETE") {
        send(res, 405, "application/json", JSON.stringify({ error: "method not allowed" }));
        return;
      }
      meFromReq(req).then(me => exportsHandlers.handleDelete(me, decodeURIComponent(m[1])))
        .then(result => send(res, result.status, "application/json", JSON.stringify(result.body)))
        .catch(e => send(res, 502, "application/json", JSON.stringify({ error: String(e.message || e) })));
      return;
    }
  }

  // --- Public legal pages ---
  // Linked from Google's OAuth consent screen, so they must load without signing in.
  const pagePath = req.url.split("?")[0];
  const LEGAL_PAGES = { "/privacy": "privacy.html", "/terms": "terms.html" };
  if (req.method === "GET" && LEGAL_PAGES[pagePath]) {
    fs.readFile(path.join(__dirname, "legal", LEGAL_PAGES[pagePath]), (err, data) => {
      if (err) return send(res, 500, "text/plain", "Could not read page");
      send(res, 200, "text/html; charset=utf-8", data);
    });
    return;
  }

  // --- Serve the app ---
  // Must list every client route in ROUTES (index.html), or a deep link / refresh on one 404s
  // even though in-app navigation to it works.
  if (req.method === "GET" && ["/", "/index.html", "/dashboard", "/my-requests", "/entities", "/categories", "/vendors", "/folders", "/activity", "/snapshots", "/snapshots/apps", "/snapshots/actions", "/pending", "/contracts", "/requests", "/import"].includes(pagePath)) {
    if (HTML) send(res, 200, "text/html; charset=utf-8", HTML);
    else {
      let page;
      try { page = assemblePage(); }
      catch (err) { console.error("Could not build page:", err.message); return send(res, 500, "text/plain", "Could not read HTML file"); }
      send(res, 200, "text/html; charset=utf-8", page);
    }
    return;
  }

  send(res, 404, "text/plain", "Not found");
});

server.listen(PORT, () => {
  console.log(`SaaS Directory demo running at http://localhost:${PORT}`);
  // Other devices on the same Wi-Fi can open it at this computer's network address.
  const lan = Object.values(require("os").networkInterfaces()).flat()
    .filter(i => i && i.family === "IPv4" && !i.internal).map(i => `http://${i.address}:${PORT}`);
  if (lan.length) console.log(`On your network: ${lan.join("  ")}`);
  console.log(`Sample data lives in data/demo.db (npm run reset rebuilds it). Emails go to data/outbox.log.`);
  // Notifications are all optional; say which ones are actually wired up so a missing
  // mail key shows up here rather than as a silent no-op later.
  const n = notify.configured();
  console.log(`Notifications — email: ${n.email ? "on" : "off"} · helpdesk: ${n.helpdesk || "off"}`);
});
