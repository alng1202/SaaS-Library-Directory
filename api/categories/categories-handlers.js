/**
 * Cloud App Directory — category management workflow (shared, dependency-free)
 * ---------------------------------------------------------------------------
 * Plain (me, input) → { status, body } functions used by the Cloud Run server, so authorization
 * remains separate from HTTP routing.
 *
 *   GET    /api/categories        any signed-in user — the filter and the app forms need the list
 *   POST   /api/categories        admin — add a category
 *   DELETE /api/categories/{id}   admin — delete a category no app uses
 */
const { ValidationError, listCategories, toSafe, createCategory, deleteCategory, nameOf } = require("./categories-core");
const { logActivity, ACTIONS, AREAS } = require("../activity/activity-core");

const ok = body => ({ status: 200, body });
const fail = (status, error) => ({ status, body: { error } });
const isAdmin = me => me.role === "admin";

function gate(me) {
  if (!me || !me.email) return fail(401, "not authenticated");
  if (me.role === "blocked") return fail(403, "not authorized to use this directory");
  return null;
}

async function handleList(me) {
  const denied = gate(me);
  if (denied) return denied;
  return ok({ categories: toSafe(await listCategories()), privileged: isAdmin(me) });
}

async function handleCreate(me, payload) {
  const denied = gate(me);
  if (denied) return denied;
  if (!isAdmin(me)) return fail(403, "only admins can add categories");
  try {
    const rec = await createCategory(payload);
    await logActivity({
      action: ACTIONS.CATEGORY_ADDED, area: AREAS.CATEGORIES, recordId: rec.id,
      item: nameOf(rec), actorEmail: me.email, actorName: me.name
    });
    return ok({ category: { id: rec.id, name: nameOf(rec) } });
  } catch (e) {
    if (e instanceof ValidationError) return fail(400, e.message);
    throw e;
  }
}

async function handleDelete(me, id) {
  const denied = gate(me);
  if (denied) return denied;
  if (!isAdmin(me)) return fail(403, "only admins can delete categories");
  if (!id) return fail(400, "category id is required");
  try {
    const name = await deleteCategory(id);
    await logActivity({
      action: ACTIONS.CATEGORY_DELETED, area: AREAS.CATEGORIES, recordId: id,
      item: name, actorEmail: me.email, actorName: me.name
    });
    return ok({ deleted: id });
  } catch (e) {
    if (e instanceof ValidationError) return fail(409, e.message);
    // bigqueryTableClient.get() throws 'BigQuery: record "<id>" not found in <table>'.
    if (String(e.message || "").includes("not found in")) return fail(404, "category not found");
    throw e;
  }
}

module.exports = { handleList, handleCreate, handleDelete };
