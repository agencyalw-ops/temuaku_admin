import { isDeepStrictEqual } from "node:util";
import { z } from "zod";
import { buckets, signedUploadLifetimeMs } from "./config.mjs";
import { StorageError, parseUpload, planObject, uuid } from "./objects.mjs";
import { lockUpload, lockVersion, queueDeletion, requireStorageAdmin } from "./postgres.mjs";
import { promoteObject, verifyObject } from "./verify.mjs";

const requestKey = z.string().min(1).max(128).regex(/^[a-zA-Z0-9_:-]+$/);
const tokenDrainMs = signedUploadLifetimeMs + 60_000;

function sessionView({ id, status, expires_at, template_version_id }) {
  return { id, status, expiresAt: expires_at, versionId: template_version_id };
}

function requireEditable(session, version, state) {
  if (session.status !== state || session.expired || version.status !== "DRAFT") {
    throw new StorageError("SESSION_NOT_EDITABLE", "Sesi upload tidak aktif untuk versi draft ini.");
  }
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

async function storeVerified(db, version, item, file) {
  const { input, key, bucket } = item;
  switch (input.kind) {
    case "section": {
      const data = input.section;
      const result = await db.query(
        `INSERT INTO public.template_sections
         (template_version_id, section_key, name, section_type, html_key, sort_order, is_required, is_enabled, checksum)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)
         ON CONFLICT (template_version_id, section_key) DO UPDATE
           SET html_key=EXCLUDED.html_key, checksum=EXCLUDED.checksum, updated_at=now()
           WHERE template_sections.html_key = EXCLUDED.html_key
         RETURNING id`,
        [version.id, data.sectionKey, data.name, data.sectionType, key, data.sortOrder, data.required, data.enabled, file.checksum],
      );
      if (!result.rows.length) throw new StorageError("DESTINATION_CONFLICT", "Section sudah memakai object key lain.");
      break;
    }
    case "image": {
      const result = await db.query(
        `INSERT INTO public.template_images
         (template_version_id, slot, name, bucket, object_key, mime_type, file_size, width, height, checksum)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)
         ON CONFLICT (template_version_id, slot) DO NOTHING RETURNING id`,
        [version.id, input.slot, "Gambar " + input.slot, bucket, key, file.mimeType, file.size, file.width, file.height, file.checksum],
      );
      if (!result.rows.length) throw new StorageError("SLOT_OCCUPIED", "Slot gambar sudah dipakai oleh versi ini.");
      break;
    }
    case "font":
      await db.query(
        `INSERT INTO public.template_assets
         (template_version_id, bucket, object_key, asset_type, mime_type, file_size, checksum)
         VALUES ($1,$2,$3,'FONT',$4,$5,$6)
         ON CONFLICT (template_version_id, bucket, object_key) DO NOTHING`,
        [version.id, bucket, key, file.mimeType, file.size, file.checksum],
      );
      break;
    case "css":
      await db.query("UPDATE public.template_versions SET css_key=$2, updated_at=now() WHERE id=$1", [version.id, key]);
      break;
    case "manifest":
      await db.query("UPDATE public.template_versions SET manifest_key=$2, manifest=$3::jsonb, updated_at=now() WHERE id=$1",
        [version.id, key, JSON.stringify(file.manifest)]);
      break;
  }
}

export function createUploadService({ transact, storage, limits }) {
  return {
    createUploadSession(versionId, actorId, idempotencyKey) {
      return transact(async db => {
        await requireStorageAdmin(db, actorId);
        const version = await lockVersion(db, uuid.parse(versionId));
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

        const created = await db.query(
          `INSERT INTO public.upload_sessions (template_version_id, actor_id, expires_at, idempotency_key, planned_objects)
           VALUES ($1,$2,clock_timestamp()+make_interval(mins => $3::integer),$4,'[]')
           ON CONFLICT (actor_id, idempotency_key) DO NOTHING RETURNING *`,
          [version.id, actorId, limits.sessionMinutes, key],
        );
        if (!created.rows.length) throw new StorageError("IDEMPOTENCY_CONFLICT", "Idempotency key sudah dipakai.");
        return sessionView(created.rows[0]);
      });
    },

    createSignedUploadUrl(actorId, sessionId, rawInput) {
      return transact(async db => {
        await requireStorageAdmin(db, actorId);
        const input = parseUpload(rawInput, limits);
        const { session, version } = await lockUpload(db, sessionId, actorId);
        requireEditable(session, version, "OPEN");
        const proposed = planObject(session, version, input);
        const plan = session.planned_objects;
        const existing = plan.find(item => item.bucket === proposed.bucket && item.key === proposed.key);
        const retained = plan.filter(item => item !== existing);
        const actual = existing && isDeepStrictEqual(existing.input, input) ? { ...existing, input } : proposed;
        const next = [...retained, actual];
        if (next.filter(item => item.input.kind === "section").length > limits.maxSections ||
            next.filter(item => item.input.kind === "font").length > limits.maxFonts) {
          throw new StorageError("UPLOAD_LIMIT", "Jumlah section atau font melewati batas.");
        }
        if (existing && existing.stagingKey !== actual.stagingKey) {
          await queueDeletion(db, session.id, "DELETE_STAGE", buckets.staging, existing.stagingKey, existing.reapAfter);
        }
        const signed = await storage.createSignedUploadUrl(actual.stagingKey);
        actual.reapAfter = new Date(Date.now() + tokenDrainMs).toISOString();
        await db.query("UPDATE public.upload_sessions SET planned_objects=$2::jsonb, updated_at=now() WHERE id=$1",
          [session.id, JSON.stringify(next)]);
        return { ...signed, sessionExpiresAt: session.expires_at };
      });
    },

    cancelUploadSession(actorId, sessionId) {
      return transact(async db => {
        await requireStorageAdmin(db, actorId);
        const { session } = await lockUpload(db, sessionId, actorId);
        if (["OPEN","FINALIZING"].includes(session.status)) await discardUploadSession(db, session, "EXPIRED");
      });
    },

    async finalizeUploadSession(actorId, sessionId) {
      // Persist verified intent before the first copy so a rolled-back transaction is recoverable.
      await transact(async db => {
        await requireStorageAdmin(db, actorId);
        const { session, version } = await lockUpload(db, sessionId, actorId);
        if (session.status === "COMPLETED") return;
        requireEditable(session, version, session.status === "FINALIZING" ? "FINALIZING" : "OPEN");
        if (session.status === "FINALIZING") return;
        if (!session.planned_objects.length) throw new StorageError("EMPTY_UPLOAD", "Sesi upload masih kosong.");
        const imageSlots = session.planned_objects.filter(item => item.input.kind === "image").map(item => item.input.slot);
        if (new Set(imageSlots).size !== imageSlots.length || imageSlots.some(slot => ![1,2,3].includes(slot))) {
          throw new StorageError("IMAGE_SLOT_LIMIT", "Template hanya boleh memakai slot gambar 1–3.");
        }
        for (const item of session.planned_objects) {
          const file = await verifyObject(storage, item, limits);
          item.checksum = file.checksum;
        }
        await db.query(
          "UPDATE public.upload_sessions SET status='FINALIZING', planned_objects=$2::jsonb, updated_at=now() WHERE id=$1",
          [session.id, JSON.stringify(session.planned_objects)],
        );
      });

      return transact(async db => {
        await requireStorageAdmin(db, actorId);
        const { session, version } = await lockUpload(db, sessionId, actorId);
        if (session.status === "COMPLETED") return sessionView(session);
        requireEditable(session, version, "FINALIZING");
        for (const item of session.planned_objects) {
          const file = await verifyObject(storage, item, limits);
          if (file.checksum !== item.checksum) throw new StorageError("UPLOAD_CHANGED", "Isi upload berubah saat finalisasi.");
          await promoteObject(storage, item, file, limits.maxFileBytes);
          await storeVerified(db, version, item, file);
          await queueDeletion(db, session.id, "DELETE_STAGE", buckets.staging, item.stagingKey, item.reapAfter);
        }
        await db.query(
          `INSERT INTO public.audit_logs (actor_id, action, resource_type, resource_id, new_values)
           VALUES ($1, 'FINALIZE_UPLOAD', 'template_version', $2, jsonb_build_object('objects', $3::integer))`,
          [actorId, version.id, session.planned_objects.length],
        );
        const { rows: [updated] } = await db.query(
          "UPDATE public.upload_sessions SET status='COMPLETED', updated_at=now() WHERE id=$1 RETURNING *", [session.id],
        );
        return sessionView(updated);
      });
    },
  };
}
