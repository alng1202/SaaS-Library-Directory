/**
 * Cloud App Directory — entity management workflow (shared, dependency-free)
 * -------------------------------------------------------------------------
 * Plain (me, input) → { status, body } functions used by the Cloud Run server, so authorization
 * remains separate from HTTP routing.
 *
 *   GET   /api/entities        any signed-in user — the picker and filter need the list
 *   POST  /api/entities        admin — add an entity
 *   PATCH /api/entities/{id}   admin — { action: "rename" | "archive" | "restore" | "notes" }
 *
 * There is deliberately no DELETE. Archiving keeps an entity attached to the apps that used
 * it, which is the whole point: the history of who used what survives.
 */
const {
  ValidationError, listEntities, toSafe,
  createEntity, renameEntity, setArchived, setNotes, nameOf, isArchived
} = require("./entities-core");
const { logActivity, ACTIONS, AREAS } = require("../activity/activity-core");

const ok = body => ({ status: 200, body });
const fail = (status, error) => ({ status, body: { error } });
const isAdmin = me => me.role === "admin";

function gate(me) {
  if (!me || !me.email) return fail(401, "not authenticated");
  if (me.role === "blocked") return fail(403, "not authorized to use this directory");
  return null;
}

/**
 * Everyone signed in can read the list — the entity filter and the app detail view need
 * names. Non-admins only receive ACTIVE entities; archived ones are an admin concern.
 */
async function handleList(me) {
  const denied = gate(me);
  if (denied) return denied;
  const all = await listEntities();
  const visible = isAdmin(me) ? all : all.filter(r => !isArchived(r));
  return ok({ entities: toSafe(visible), privileged: isAdmin(me) });
}

async function handleCreate(me, payload) {
  const denied = gate(me);
  if (denied) return denied;
  if (!isAdmin(me)) return fail(403, "only admins can add entities");
  try {
    const rec = await createEntity(payload);
    await logActivity({
      action: ACTIONS.ENTITY_ADDED, area: AREAS.ENTITIES, recordId: rec.id,
      item: nameOf(rec), actorEmail: me.email, actorName: me.name
    });
    return ok({ entity: { id: rec.id, name: nameOf(rec), archived: false } });
  } catch (e) {
    if (e instanceof ValidationError) return fail(400, e.message);
    throw e;
  }
}

async function handlePatch(me, id, body) {
  const denied = gate(me);
  if (denied) return denied;
  if (!isAdmin(me)) return fail(403, "only admins can change entities");
  if (!id) return fail(400, "entity id is required");

  const action = (body || {}).action;
  try {
    let rec, what;
    if (action === "rename") { rec = await renameEntity(id, body); what = `Renamed to ${nameOf(rec)}`; }
    else if (action === "archive") { rec = await setArchived(id, true); what = "Archived"; }
    else if (action === "restore") { rec = await setArchived(id, false); what = "Restored from archive"; }
    // Notes are free-text commentary, so the log records that they changed, not what they say.
    else if (action === "notes") { rec = await setNotes(id, body.notes); what = "Notes changed"; }
    else return fail(400, "unknown action");
    await logActivity({
      action: ACTIONS.ENTITY_EDITED, area: AREAS.ENTITIES, recordId: id,
      item: nameOf(rec), actorEmail: me.email, actorName: me.name, details: what
    });
    return ok({ entity: { id: rec.id, name: nameOf(rec), archived: isArchived(rec) } });
  } catch (e) {
    if (e instanceof ValidationError) return fail(400, e.message);
    // bigqueryTableClient's get()/update() throw 'BigQuery: record "<id>" not found in <table>' for a
    // missing id (the previous data-layer client threw a differently-worded 404 instead — this matched
    // that string and went silently dead when the backend switched, turning every not-found PATCH
    // into a raw 502 instead of a clean 404).
    if (String(e.message || "").includes("not found in")) return fail(404, "entity not found");
    throw e;
  }
}

module.exports = { handleList, handleCreate, handlePatch };
