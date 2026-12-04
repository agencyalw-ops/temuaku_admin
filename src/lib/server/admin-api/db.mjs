import { requireStorageAdmin } from "../storage/postgres.mjs";
import { ApiError, jsonData } from "./http.mjs";

export const revision = "to_char(updated_at AT TIME ZONE 'UTC', 'YYYY-MM-DD\"T\"HH24:MI:SS.US\"Z\"')";

export function secureDatabase(transact) {
  return (actor, operation) => transact(async db => {
    await requireStorageAdmin(db, actor);
    return operation(db);
  });
}

export function camelRow(row) {
  return Object.fromEntries(Object.entries(row).map(([key, value]) => [
    key.replace(/_([a-z])/g, (_, character) => character.toUpperCase()), value,
  ]));
}

export async function audit(db, actor, action, type, resource, { before, after, reason } = {}) {
  await db.query(
    `INSERT INTO public.audit_logs (actor_id,action,resource_type,resource_id,previous_values,new_values,reason)
     VALUES ($1,$2,$3,$4,$5::jsonb,$6::jsonb,$7)`,
    [actor, action, type, String(resource), before === undefined ? null : JSON.stringify(before),
      after === undefined ? null : JSON.stringify(after), reason ?? null],
  );
}

export async function lockCollection(db) {
  await db.query("SELECT singleton FROM public.featured_collection_state WHERE singleton FOR UPDATE");
}

export async function templateById(db, id, lock = false) {
  const { rows: [template] } = await db.query("SELECT * FROM public.templates WHERE id=$1" + (lock ? " FOR UPDATE" : ""), [id]);
  if (!template) throw new ApiError(404, "TEMPLATE_NOT_FOUND", "Template tidak ditemukan.");
  return template;
}

export async function versionById(db, id, lock = false) {
  const { rows: [version] } = await db.query(
    `SELECT *, ${revision} AS revision FROM public.template_versions WHERE id=$1${lock ? " FOR UPDATE" : ""}`, [id],
  );
  if (!version) throw new ApiError(404, "VERSION_NOT_FOUND", "Versi template tidak ditemukan.");
  return version;
}

export function publicVersion(row) {
  const { id, template_id, version, status, release_notes, published_at, created_at, updated_at, thumbnail_slot, css_checksum, manifest, revision: currentRevision } = row;
  return camelRow({id, template_id, version, status, release_notes, published_at, created_at, updated_at, thumbnail_slot, has_css:Boolean(css_checksum), manifest, revision: currentRevision});
}

export async function draftVersion(db, id, { allowOpenUpload = false } = {}) {
  // Template state changes and version status writes use the same lock order as publication.
  await lockCollection(db);
  const found = await versionById(db, id);
  const template = await templateById(db, found.template_id, true);
  let version = await versionById(db, id, true);
  if (["ARCHIVED","REMOVED"].includes(template.status) || !["DRAFT","READY","FAILED"].includes(version.status)) {
    throw new ApiError(409, "VERSION_NOT_DRAFT", "Versi ini tidak dapat diedit.");
  }
  const { rows } = await db.query(
    `SELECT status,planned_objects FROM public.upload_sessions WHERE template_version_id=$1
     AND status IN ('OPEN','FINALIZING') AND (status='FINALIZING' OR expires_at>clock_timestamp())`,
    [id],
  );
  if (rows.some(session => session.status === "FINALIZING" || !allowOpenUpload || session.planned_objects.some(item=>item.source))) {
    throw new ApiError(409, "SESSION_ACTIVE", "Selesaikan atau batalkan sesi upload sebelum mengedit.");
  }
  if (version.status !== "DRAFT") {
    await db.query("UPDATE public.template_versions SET status='DRAFT',checksum=NULL,updated_at=clock_timestamp() WHERE id=$1", [id]);
    version = await versionById(db, id);
  }
  return { template, version };
}

export async function touchVersion(db, versionId) {
  await db.query("UPDATE public.template_versions SET updated_at=clock_timestamp(),checksum=NULL WHERE id=$1", [versionId]);
}

export async function pageQuery(db, query, { table, columns = "x.*", search, filters = [], name = "x.created_at DESC", date = "x.created_at", translate = camelRow }) {
  const conditions = [];
  const params = [];
  if (query.search && search) {
    params.push(query.search);
    conditions.push(`strpos(lower(${search}),lower($${params.length}))>0`);
  }
  for (const [column, value] of filters) {
    if (value === undefined) continue;
    params.push(value);
    conditions.push(`${column}=$${params.length}`);
  }
  const where = conditions.length ? " WHERE " + conditions.join(" AND ") : "";
  const direction = query.sort === "oldest" ? "ASC" : "DESC";
  const order = query.sort === "name" ? name + ",x.id" : date + " " + direction + ",x.id";
  const { rows: [count] } = await db.query(`SELECT count(*)::integer AS total FROM ${table} x${where}`, params);
  const { rows } = await db.query(
    `SELECT ${columns} FROM ${table} x${where} ORDER BY ${order} LIMIT $${params.length+1} OFFSET $${params.length+2}`,
    [...params, query.limit, (query.page - 1) * query.limit],
  );
  return jsonData(rows.map(translate), { page: query.page, limit: query.limit, total: count.total });
}

export async function expectRow(db, table, id) {
  const { rows: [item] } = await db.query(`SELECT * FROM ${table} WHERE id=$1 FOR UPDATE`, [id]);
  if (!item) throw new ApiError(404, "NOT_FOUND", "Sumber daya tidak ditemukan.");
  return item;
}

export async function patchRow(db, table, id, fields, allowed) {
  const keys = Object.keys(fields);
  const params = keys.map(key => key === "features" ? JSON.stringify(fields[key]) : fields[key]);
  const sets = keys.map((key, index) => `${allowed[key]}=$${index+2}`).join(",");
  const { rows: [row] } = await db.query(
    `UPDATE ${table} SET ${sets},updated_at=clock_timestamp() WHERE id=$1 RETURNING *`, [id, ...params],
  );
  return row;
}
