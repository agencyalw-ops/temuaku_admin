import { z } from "zod";
import { buckets } from "./config.mjs";
import { StorageError } from "./objects.mjs";
import { queueDeletion } from "./postgres.mjs";

const requestKey = z.string().min(1).max(128).regex(/^[a-zA-Z0-9_:-]+$/);

export function sessionView({ id, status, expires_at, template_version_id }) {
  return { id, status, expiresAt: expires_at, versionId: template_version_id };
}

export async function discardUploadSession(db, session, status) {
  await db.query("UPDATE public.upload_sessions SET status=$2, updated_at=now() WHERE id=$1", [session.id, status]);
  for (const item of session.planned_objects) {
    await queueDeletion(db, session.id, "DELETE_STAGE", buckets.staging, item.stagingKey, item.reapAfter);
    if (item.checksum) {
      await queueDeletion(db, session.id, "DELETE_ORPHAN", item.bucket, item.key, item.reapAfter);
    }
  }
}

// The caller checks the administrator and holds the version row lock.
export async function openDraftUploadSession(db, version, actorId, idempotencyKey, sessionMinutes) {
  const key = requestKey.parse(idempotencyKey);
  const { rows: [previous] } = await db.query(
    "SELECT * FROM public.upload_sessions WHERE actor_id=$1 AND idempotency_key=$2", [actorId, key],
  );
  if (previous) {
    if (previous.template_version_id !== version.id) throw new StorageError("IDEMPOTENCY_CONFLICT", "Idempotency key sudah dipakai.");
    return sessionView(previous);
  }
  if (version.status !== "DRAFT") throw new StorageError("VERSION_NOT_DRAFT", "Upload hanya untuk versi draft.");
  const { rows: [active] } = await db.query(
    `SELECT *, expires_at <= clock_timestamp() AS expired FROM public.upload_sessions
     WHERE template_version_id=$1 AND status IN ('OPEN','FINALIZING') FOR UPDATE`,
    [version.id],
  );
  if (active && !active.expired) throw new StorageError("SESSION_ACTIVE", "Versi draft masih mempunyai sesi upload aktif.");
  if (active) await discardUploadSession(db, active, "EXPIRED");

  const { rows: [created] } = await db.query(
    `INSERT INTO public.upload_sessions (template_version_id, actor_id, expires_at, idempotency_key, planned_objects)
     VALUES ($1,$2,clock_timestamp()+make_interval(mins => $3::integer),$4,'[]')
     ON CONFLICT (actor_id, idempotency_key) DO NOTHING RETURNING *`,
    [version.id, actorId, sessionMinutes, key],
  );
  if (!created) throw new StorageError("IDEMPOTENCY_CONFLICT", "Idempotency key sudah dipakai.");
  return sessionView(created);
}
