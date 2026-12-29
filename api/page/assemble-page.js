/**
 * Builds the page the browser receives from index.html plus the files under frontend/.
 *
 * index.html lists the app's CSS and JS as ordinary tags:
 *
 *   <link rel="stylesheet" href="frontend/css/base.css">
 *   <script src="frontend/js/core/config.js"></script>
 *
 * Each unbroken run of those lines is replaced with ONE inline <style> or <script> block holding
 * the files' contents, concatenated in the order listed. So the files are separate for reading
 * and editing, but the browser still gets a single script, run in one go, exactly as when it all
 * lived in index.html. That matters: separately loaded scripts can let other work (a fetch
 * finishing, a timer) run in between them, and the app's startup code was written assuming it
 * all runs together.
 *
 * Opening index.html straight from disk (file://) still works without this step: the browser
 * just loads the tags as normal external files.
 */
const fs = require("fs");
const path = require("path");

const ROOT = path.join(__dirname, "..", "..");
// Only plain relative paths under frontend/ — no "..", no absolute paths, no query strings.
const SAFE = /^frontend\/(css|js)\/[A-Za-z0-9_\-/]+\.(css|js)$/;
const CSS_RUN = /(?:^<link rel="stylesheet" href="frontend\/css\/[^"]+">\n)+/gm;
const JS_RUN = /(?:^<script src="frontend\/js\/[^"]+"><\/script>\n)+/gm;

function readPart(rel) {
  if (!SAFE.test(rel) || rel.includes("..")) throw new Error(`Refusing to inline ${rel}`);
  return fs.readFileSync(path.join(ROOT, rel), "utf8");
}

function inlineRun(run, attr, open, close) {
  const files = [...run.matchAll(new RegExp(`${attr}="([^"]+)"`, "g"))].map(m => m[1]);
  return open + files.map(readPart).join("") + close;
}

/** index.html with every frontend/ file inlined. Throws if a listed file is missing. */
function assemblePage(htmlPath = path.join(ROOT, "index.html")) {
  const html = fs.readFileSync(htmlPath, "utf8");
  return html
    .replace(CSS_RUN, run => inlineRun(run, "href", "<style>\n", "</style>\n"))
    .replace(JS_RUN, run => inlineRun(run, "src", "<script>\n", "</script>\n"));
}

module.exports = { assemblePage };
