// User Backend PRD §09: customer media in the private invitation-media bucket.
// 1. upload-session: owner + editable invitation + manifest media slot + bundle limit. A reservation row
//    (customer_media_uploads) holds the quota under the invitation lock before a signed upload URL is issued.
// 2. The browser uploads straight to Storage at customer/{uploadId}/source (server-generated key, create-only).
// 3. complete: the object is downloaded and verified (size, real type, dimensions). Photos are re-encoded to WebP,
//    which also drops EXIF/GPS metadata. Verified bytes are written create-only to
//    {userId}/{invitationId}/photos|music/{fileId}; the media row (id = fileId) is attached in one transaction.
// 4. Replacement swaps the reference atomically; old objects and staged files are deleted by retry-safe jobs only
//    when nothing references them. Signed URLs are short-lived and never stored.
import { randomUUID } from "node:crypto";
import sharp from "sharp";
import { z } from "zod";
import { readJson } from "../admin-api/http.mjs";
import { buckets } from "../storage/config.mjs";
import { customerMediaKey } from "../storage/objects.mjs";
import { checksum } from "../storage/verify.mjs";
import { UserError, created, ok, route } from "./http.mjs";
import { invitationActions, ownedInvitation } from "./invitations.mjs";
import { customerFields } from "../templates/engine/manifest.mjs";
import { loadManifest } from "./editor.mjs";

export const photoTypes = ["image/jpeg", "image/png", "image/webp"];
export const musicTypes = ["audio/mpeg", "audio/mp4", "audio/ogg"];
export const mediaSessionInput = z.strictObject({
  slotKey: z.string().regex(/^[a-z][a-z0-9_]{0,63}$/),
  mimeType: z.enum([...photoTypes, ...musicTypes]),
  size: z.number().int().positive(),
  replaceMediaId: z.uuid().optional(),
});
export const mediaCompleteInput = z.strictObject({ sessionId: z.uuid() });
const stagingKey = id => "customer/" + id + "/source";
const slotTypes = { PHOTO: ["image", "images"], MUSIC: ["audio"] };

// Derived from the shared Storage limits (STORAGE_MAX_MEDIA_BYTES, STORAGE_UPLOAD_SESSION_MINUTES).
export function customerMediaLimits(storageLimits) {
  return {
    maxPhotoBytes: Math.min(storageLimits.maxMediaBytes, 15 * 1024 * 1024),
    maxMusicBytes: storageLimits.maxMediaBytes,
    maxInputPixels: 50_000_000,
    maxPhotoEdge: 2560,
    uploadMinutes: Math.min(storageLimits.sessionMinutes, 60),
  };
}

function invalidMedia(message) {
  return new UserError("INVALID_CONTENT", message);
}

// Checks the real content of a staged file and returns the bytes that will be stored.
export async function verifyMedia(bytes, mediaType, limits) {
  if (mediaType === "PHOTO") {
    let info;
    try {
      info = await sharp(bytes, { failOn: "error", limitInputPixels: limits.maxInputPixels }).metadata();
    } catch {
      throw invalidMedia("File bukan gambar yang valid.");
    }
    if (!["jpeg", "png", "webp"].includes(info.format) || (info.pages ?? 1) !== 1 || !info.width || !info.height) {
      throw invalidMedia("Gunakan foto JPG, PNG, atau WebP (bukan animasi).");
    }
    // Re-encoding keeps no metadata (EXIF/GPS) and applies the camera orientation; large photos are scaled down.
    try {
      const output = await sharp(bytes, { failOn: "error", limitInputPixels: limits.maxInputPixels }).autoOrient()
        .resize({ width: limits.maxPhotoEdge, height: limits.maxPhotoEdge, fit: "inside", withoutEnlargement: true })
        .webp({ quality: 85 }).toBuffer({ resolveWithObject: true });
      return { bytes: output.data, mimeType: "image/webp", width: output.info.width, height: output.info.height };
    } catch {
      throw invalidMedia("File bukan gambar yang valid.");
    }
  }
  const head = bytes.subarray(0, 12);
  if (head.toString("latin1", 0, 3) === "ID3" || (head[0] === 0xff && (head[1] & 0xe0) === 0xe0)) return { bytes, mimeType: "audio/mpeg" };
  if (head.toString("latin1", 0, 4) === "OggS") return { bytes, mimeType: "audio/ogg" };
  if (head.toString("latin1", 4, 8) === "ftyp") return { bytes, mimeType: "audio/mp4" };
  throw invalidMedia("File bukan audio yang didukung (MP3, M4A, atau OGG).");
}

async function queueDelete(db, type, bucket, key) {
  await db.query(
    "INSERT INTO public.storage_jobs (job_type, bucket, object_key) VALUES ($1,$2,$3) ON CONFLICT DO NOTHING", [type, bucket, key],
  );
}

// Replaces (or removes, when next is undefined) every reference to a media id in personalization values.
export function swapMedia(personalization, mediaId, next) {
  const result = {};
  for (const [key, value] of Object.entries(personalization ?? {})) {
    if (value === mediaId) {
      if (next) result[key] = next;
    } else if (Array.isArray(value) && value.includes(mediaId)) {
      const items = next ? value.map(item => item === mediaId ? next : item) : value.filter(item => item !== mediaId);
      if (items.length) result[key] = items;
    } else {
      result[key] = value;
    }
  }
  return result;
}

async function savePersonalization(db, row, personalization) {
  if (JSON.stringify(personalization) === JSON.stringify(row.personalization ?? {})) return row.revision;
  const { rows: [saved] } = await db.query(
    "UPDATE public.invitations SET personalization=$2::jsonb, updated_at=clock_timestamp() WHERE id=$1 RETURNING revision",
    [row.id, JSON.stringify(personalization)],
  );
  return saved.revision;
}

function mediaView(item) {
  return { id: item.id, type: item.media_type, slotKey: item.section_key, mimeType: item.mime_type,
    size: String(item.file_size), createdAt: item.created_at };
}

async function failUpload(transact, upload) {
  await transact(async db => {
    await db.query("UPDATE public.customer_media_uploads SET status='FAILED', updated_at=clock_timestamp() WHERE id=$1 AND status='PENDING'", [upload.id]);
    await queueDelete(db, "DELETE_CUSTOMER_STAGE", buckets.media, upload.staging_key);
  });
}

// Who reaches an invitation and who uploads (the customer owner, or an admin for a WhatsApp order):
//   transact(work)              runs work(db) in one transaction (with the caller's authorization)
//   load(db, id, { lock })      the invitation row (invitationSelect shape); throws NOT_FOUND when out of reach
//   assertWritable(row)         extra rule before any change (optional)
//   uploader                    { userId, adminId } stored on the reservation (exactly one is set)
//   ownerId(row)                owner segment of the media keys ({ownerId}/{invitationId}/...)
export function customerAccess(transact, actorId) {
  return {
    transact,
    load: (db, id, options) => ownedInvitation(db, actorId, id, options),
    uploader: { userId: actorId, adminId: null },
    ownerId: () => actorId,
  };
}

// storage: shared Supabase adapter (createSignedMediaUploadUrl, downloadObject, copyObject, createSignedDownloadUrl).
export function createMediaService({ storage, mediaLimits: limits }) {
  function maxBytesFor(type, row) {
    return type === "PHOTO" ? limits.maxPhotoBytes : Math.min(Number(row.max_music_size_snapshot), limits.maxMusicBytes);
  }

  async function editable(access, db, id) {
    const row = await access.load(db, id, { lock: true });
    const { actions } = invitationActions(row);
    if (!actions.uploadMedia.allowed) throw new UserError("INVALID_STATE", actions.uploadMedia.message);
    await access.assertWritable?.(db, row);
    return row;
  }

  async function completed(access, db, invitationId, mediaId) {
    const row = await access.load(db, invitationId);
    const { rows: [item] } = await db.query("SELECT * FROM public.invitation_media WHERE id=$1 AND invitation_id=$2", [mediaId, row.id]);
    if (!item) throw new UserError("NOT_FOUND", "Media tidak ditemukan.");
    return { media: mediaView(item), revision: row.revision };
  }

  // Reservations of this uploader only.
  const mine = (access, offset) =>
    `user_id IS NOT DISTINCT FROM $${offset}::uuid AND admin_id IS NOT DISTINCT FROM $${offset + 1}::uuid`;
  const uploaderValues = access => [access.uploader.userId ?? null, access.uploader.adminId ?? null];

  async function startSession(access, invitationId, input) {
    const { transact } = access;
    const session = await transact(async db => {
      const row = await editable(access, db, invitationId);
      const type = photoTypes.includes(input.mimeType) ? "PHOTO" : "MUSIC";
      const manifest = await loadManifest(db, row.template_version_id);
      const field = customerFields(manifest).find(item => item.key === input.slotKey);
      if (!field || !slotTypes[type].includes(field.type)) {
        throw new UserError("INVALID_INPUT", "Slot media tidak tersedia untuk template ini.", { slotKey: "Periksa nilai bidang ini." });
      }
      const maxBytes = maxBytesFor(type, row);
      if (input.size > maxBytes) {
        throw new UserError("LIMIT_REACHED", "Ukuran file melebihi batas " + Math.floor(maxBytes / 104857.6) / 10 + " MB.");
      }
      const id = randomUUID();
      const { rows: [upload] } = await db.query(
        `INSERT INTO public.customer_media_uploads (id, invitation_id, user_id, admin_id, slot_key, media_type, mime_type, declared_size,
           staging_key, object_key, replace_media_id, expires_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11, clock_timestamp() + make_interval(mins => $12::integer)) RETURNING id, expires_at`,
        [id, row.id, ...uploaderValues(access), input.slotKey, type, input.mimeType, input.size, stagingKey(id),
          customerMediaKey(access.ownerId(row), row.id, type === "PHOTO" ? "photos" : "music", randomUUID()),
          input.replaceMediaId ?? null, limits.uploadMinutes],
      );
      return { ...upload, maxBytes };
    });
    let signed;
    try {
      signed = await storage.createSignedMediaUploadUrl(stagingKey(session.id));
    } catch (error) {
      await transact(async db => {
        await db.query("UPDATE public.customer_media_uploads SET status='FAILED', updated_at=clock_timestamp() WHERE id=$1 AND status='PENDING'", [session.id]);
      });
      throw error;
    }
    return { sessionId: session.id, bucket: buckets.media, path: signed.path, uploadUrl: signed.url, token: signed.token,
      expiresAt: session.expires_at, maxBytes: session.maxBytes };
  }

  async function complete(access, invitationId, sessionId) {
    const { transact } = access;
    const { upload, row } = await transact(async db => {
      const owned = await access.load(db, invitationId);
      const { rows: [found] } = await db.query(
        `SELECT *, expires_at <= clock_timestamp() AS expired FROM public.customer_media_uploads
         WHERE id=$1 AND invitation_id=$2 AND ${mine(access, 3)}`, [sessionId, owned.id, ...uploaderValues(access)],
      );
      if (!found) throw new UserError("NOT_FOUND", "Sesi upload tidak ditemukan.");
      return { upload: found, row: owned };
    });
    // Idempotent: completing twice returns the same media.
    if (upload.status === "COMPLETED") return transact(db => completed(access, db, invitationId, upload.media_id));
    if (upload.status !== "PENDING" || upload.expired) {
      throw new UserError("INVALID_STATE", "Sesi upload sudah berakhir. Unggah ulang file Anda.");
    }

    // Download, verification, re-encoding and the Storage write happen outside any database transaction.
    let verified;
    try {
      const staged = await storage.downloadObject(buckets.media, upload.staging_key, maxBytesFor(upload.media_type, row));
      if (staged.bytes.length > Number(upload.declared_size)) throw invalidMedia("Ukuran file berbeda dari yang diumumkan.");
      verified = await verifyMedia(staged.bytes, upload.media_type, limits);
      verified.checksum = checksum(verified.bytes);
      try {
        await storage.copyObject(buckets.media, upload.object_key, verified);
      } catch (error) {
        if (error.code !== "OBJECT_EXISTS") throw error;
        // A retry after a lost response: accept only the same bytes.
        const existing = await storage.downloadObject(buckets.media, upload.object_key, verified.bytes.length);
        if (checksum(existing.bytes) !== verified.checksum) throw invalidMedia("Objek tujuan berisi file lain.");
      }
    } catch (error) {
      if (error.code === "OBJECT_MISSING") throw new UserError("INVALID_STATE", "File belum selesai diunggah.");
      if (error.code === "FILE_TOO_LARGE") {
        await failUpload(transact, upload);
        throw new UserError("LIMIT_REACHED", "Ukuran file melebihi batas paket.");
      }
      if (error instanceof UserError) await failUpload(transact, upload);
      throw error;
    }

    return transact(async db => {
      const current = await editable(access, db, invitationId);
      const { rows: [locked] } = await db.query(
        "SELECT *, expires_at <= clock_timestamp() AS expired FROM public.customer_media_uploads WHERE id=$1 FOR UPDATE", [upload.id],
      );
      const fileId = upload.object_key.split("/").at(-1);
      if (locked.status === "COMPLETED") return completed(access, db, invitationId, locked.media_id);
      if (locked.status !== "PENDING" || locked.expired) {
        throw new UserError("INVALID_STATE", "Sesi upload sudah berakhir. Unggah ulang file Anda.");
      }
      let personalization = current.personalization ?? {};
      if (locked.replace_media_id) {
        const { rows: [old] } = await db.query(
          "DELETE FROM public.invitation_media WHERE id=$1 AND invitation_id=$2 RETURNING bucket, object_key", [locked.replace_media_id, current.id],
        );
        if (!old) throw new UserError("INVALID_STATE", "Media yang diganti sudah dihapus. Unggah sebagai media baru.");
        await queueDelete(db, "DELETE_INVITATION_MEDIA", old.bucket, old.object_key);
        personalization = swapMedia(personalization, locked.replace_media_id, fileId);
      }
      const { rows: [item] } = await db.query(
        `INSERT INTO public.invitation_media (id, invitation_id, bucket, object_key, media_type, section_key, mime_type, file_size, checksum)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING *`,
        [fileId, current.id, buckets.media, upload.object_key, upload.media_type, upload.slot_key, verified.mimeType,
          verified.bytes.length, verified.checksum],
      );
      await db.query("UPDATE public.customer_media_uploads SET status='COMPLETED', media_id=$2, updated_at=clock_timestamp() WHERE id=$1", [upload.id, fileId]);
      await queueDelete(db, "DELETE_CUSTOMER_STAGE", buckets.media, upload.staging_key);
      return { media: mediaView(item), revision: await savePersonalization(db, current, personalization) };
    }).catch(async error => {
      // The verified object was written but not attached: the cleanup job removes it while nothing references it.
      await transact(db => queueDelete(db, "DELETE_INVITATION_MEDIA", buckets.media, upload.object_key)).catch(() => {});
      throw error;
    });
  }

  // Cancels a pending upload and frees its reservation.
  function cancelUpload(access, invitationId, uploadId) {
    return access.transact(async db => {
      const row = await access.load(db, invitationId);
      const { rows: [upload] } = z.uuid().safeParse(uploadId).success ? await db.query(
        `UPDATE public.customer_media_uploads SET status='CANCELLED', updated_at=clock_timestamp()
         WHERE id=$1 AND invitation_id=$2 AND ${mine(access, 3)} AND status='PENDING' RETURNING id, staging_key`,
        [uploadId, row.id, ...uploaderValues(access)],
      ) : { rows: [] };
      if (!upload) throw new UserError("NOT_FOUND", "Sesi upload tidak ditemukan.");
      await queueDelete(db, "DELETE_CUSTOMER_STAGE", buckets.media, upload.staging_key);
      return { sessionId: upload.id, status: "CANCELLED" };
    });
  }

  // Detaches the media, removes it from every field, and schedules the object for deletion.
  function remove(access, invitationId, mediaId) {
    return access.transact(async db => {
      const row = await editable(access, db, invitationId);
      const { rows: [removed] } = z.uuid().safeParse(mediaId).success ? await db.query(
        "DELETE FROM public.invitation_media WHERE id=$1 AND invitation_id=$2 RETURNING id, bucket, object_key", [mediaId, row.id],
      ) : { rows: [] };
      if (!removed) throw new UserError("NOT_FOUND", "Media tidak ditemukan.");
      await queueDelete(db, "DELETE_INVITATION_MEDIA", removed.bucket, removed.object_key);
      return { id: removed.id, revision: await savePersonalization(db, row, swapMedia(row.personalization, removed.id)) };
    });
  }

  // Attached media with short-lived signed URLs for editor thumbnails.
  async function list(access, invitationId) {
    const items = await access.transact(async db => {
      const row = await access.load(db, invitationId);
      if (row.deleted_at) throw new UserError("INVALID_STATE", "Undangan ada di tempat sampah.");
      const { rows } = await db.query("SELECT * FROM public.invitation_media WHERE invitation_id=$1 ORDER BY created_at, id", [row.id]);
      return rows;
    });
    return Promise.all(items.map(async item =>
      ({ ...mediaView(item), url: await storage.createSignedDownloadUrl(item.bucket, item.object_key, 300) })));
  }

  return { startSession, complete, cancelUpload, remove, list };
}

export function createMediaApi({ transact, storage, mediaLimits }) {
  const media = createMediaService({ storage, mediaLimits });
  const access = actor => customerAccess(transact, actor.id);
  return {
    routes: [
      route("POST", "invitations/:id/media/upload-session", async ({ request, actor, params }) => {
        const input = await readJson(request, mediaSessionInput, { limit: 2048 });
        return created(await media.startSession(access(actor), params.id, input));
      }, { limit: { group: "media", max: 30 } }),

      route("POST", "invitations/:id/media/complete", async ({ request, actor, params }) => {
        const { sessionId } = await readJson(request, mediaCompleteInput, { limit: 1024 });
        return ok(await media.complete(access(actor), params.id, sessionId));
      }, { limit: { group: "media", max: 30 } }),

      route("DELETE", "invitations/:id/media/uploads/:uploadId", async ({ actor, params }) =>
        ok(await media.cancelUpload(access(actor), params.id, params.uploadId))),

      route("DELETE", "invitations/:id/media/:mediaId", async ({ actor, params }) =>
        ok(await media.remove(access(actor), params.id, params.mediaId)), { limit: { group: "media", max: 30 } }),

      // Owner-only list with short-lived signed URLs for editor thumbnails.
      route("GET", "invitations/:id/media", async ({ actor, params }) => ok(await media.list(access(actor), params.id))),
    ],
  };
}
