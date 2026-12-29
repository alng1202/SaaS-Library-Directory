/**
 * SaaS Directory (demo) — snapshot storage on the local disk (data/storage/).
 */
// Demo: snapshot files are kept on this computer under data/storage/ instead of a Cloud Storage bucket.
const fs = require("fs");
const path = require("path");
const ROOT = path.join(__dirname, "..", "..", "data", "storage");
const fileFor = name => {
  const p = path.resolve(ROOT, name);
  if (!p.startsWith(ROOT + path.sep)) throw new Error("bad object name");
  return p;
};
async function putObject(objectName, body) {
  const p = fileFor(objectName);
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, body);
}
async function getObject(objectName) { return fs.readFileSync(fileFor(objectName)); }
async function listObjects(prefix) {
  const out = [];
  const walk = dir => {
    if (!fs.existsSync(dir)) return;
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, e.name);
      if (e.isDirectory()) walk(full);
      else out.push({ name: path.relative(ROOT, full).split(path.sep).join("/") });
    }
  };
  walk(ROOT);
  return out.filter(o => o.name.startsWith(prefix));
}
async function deleteObject(objectName) { fs.rmSync(fileFor(objectName), { force: true }); }

/**
 * Each kind gets its own folder — `snapshots/apps/<id>/` and `snapshots/actions/<id>/` — so the
 * bucket browses the same way the Snapshots page is split. Snapshots written before the split sit
 * directly under `snapshots/<id>/`; every reader below still finds those, so nothing breaks
 * whether or not they've been moved.
 */
const SNAPSHOT_KIND_DIRS = ["apps", "actions"];
const snapshotDir = kind => `snapshots/${SNAPSHOT_KIND_DIRS.includes(kind) ? kind : "actions"}`;

/** Write one snapshot's files: the export deliverable plus its manifest, in its kind's folder. */
async function uploadSnapshot(id, { exportFilename, exportBuffer, exportContentType, manifest }) {
  const dir = `${snapshotDir(manifest && manifest.kind)}/${id}`;
  await putObject(`${dir}/${exportFilename}`, exportBuffer, exportContentType);
  await putObject(`${dir}/manifest.json`, JSON.stringify(manifest, null, 2), "application/json");
}

/** Every snapshot's manifest, parsed, newest first by requestedAt. The prefix covers every folder. */
async function listSnapshotManifests() {
  const objects = (await listObjects("snapshots/")).filter(o => o.name.endsWith("/manifest.json"));
  const manifests = await Promise.all(objects.map(async o => {
    try { return JSON.parse((await getObject(o.name)).toString("utf8")); }
    catch { return null; }
  }));
  return manifests.filter(Boolean).sort((a, b) => String(b.requestedAt).localeCompare(String(a.requestedAt)));
}

/** Which folder a snapshot id lives in, plus its manifest — or null if it doesn't exist. */
async function locateSnapshot(id) {
  for (const dir of [...SNAPSHOT_KIND_DIRS.map(k => `snapshots/${k}/${id}`), `snapshots/${id}`]) {
    try { return { dir, manifest: JSON.parse((await getObject(`${dir}/manifest.json`)).toString("utf8")) }; }
    catch { /* not in this folder */ }
  }
  return null;
}

/** One snapshot's manifest, or null if it doesn't exist. */
async function getSnapshotManifest(id) {
  const found = await locateSnapshot(id);
  return found ? found.manifest : null;
}

/** The raw bytes of a snapshot's export file. */
async function getSnapshotFile(id, filename) {
  const found = await locateSnapshot(id);
  if (!found) throw new Error(`snapshot ${id} not found`);
  return getObject(`${found.dir}/${filename}`);
}

/** Delete a snapshot's export file and its manifest, i.e. everything in its folder. */
async function deleteSnapshot(id, filename) {
  const found = await locateSnapshot(id);
  if (!found) return;   // already gone — the end state is what was asked for
  await deleteObject(`${found.dir}/${filename}`);
  await deleteObject(`${found.dir}/manifest.json`);
}

module.exports = { uploadSnapshot, listSnapshotManifests, getSnapshotManifest, getSnapshotFile, deleteSnapshot };
