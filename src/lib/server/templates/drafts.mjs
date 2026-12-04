import { createHash } from "node:crypto";
import { z } from "zod";
import { lockVersion, requireStorageAdmin } from "../storage/postgres.mjs";
import { openDraftUploadSession, sessionView } from "../storage/session-records.mjs";

export const draftMetadata = z.object({
  name: z.string().trim().min(1).max(80),
  slug: z.string().trim().min(1).max(80).regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/),
  categoryId: z.uuid(),
  description: z.string().trim().min(1).max(500),
}).strict();

const draftRequestKey = z.string().min(1).max(100).regex(/^[a-zA-Z0-9_-]+$/);

export class TemplateDraftError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

function parseMetadata(input) {
  const parsed = draftMetadata.safeParse(input);
  if (!parsed.success) throw new TemplateDraftError("INVALID_METADATA", "Periksa nama, slug, kategori, dan deskripsi template.");
  return parsed.data;
}

function templateView({ id, name, slug, category_id, description, status }) {
  return { id, name, slug, categoryId: category_id, description, status };
}

async function selectTemplate(db, id, lock = false) {
  const { rows: [template] } = await db.query(
    `SELECT id,name,slug,category_id,description,status FROM public.templates WHERE id=$1${lock ? " FOR UPDATE" : ""}`,
    [id],
  );
  if (!template) throw new TemplateDraftError("TEMPLATE_NOT_FOUND", "Template tidak ditemukan.");
  return template;
}

async function readExistingDraftRequest(db, actorId, key, digest) {
  const { rows: [previous] } = await db.query(
    `SELECT s.id,s.status,s.expires_at,s.template_version_id,v.template_id,v.version,
      v.status AS version_status,l.new_values->>'requestDigest' AS request_digest
     FROM public.upload_sessions s
     JOIN public.template_versions v ON v.id=s.template_version_id
     LEFT JOIN public.audit_logs l ON l.resource_id=s.id::text AND l.actor_id=s.actor_id
       AND l.action='CREATE_TEMPLATE_UPLOAD_SESSION' AND l.resource_type='upload_session'
     WHERE s.actor_id=$1 AND s.idempotency_key=$2`,
    [actorId, key],
  );
  if (!previous) return null;
  if (previous.request_digest !== digest) throw new TemplateDraftError("IDEMPOTENCY_CONFLICT", "Request key sudah digunakan untuk data template lain.");
  return {
    template: templateView(await selectTemplate(db, previous.template_id)),
    version: { id: previous.template_version_id, number: previous.version, status: previous.version_status },
    uploadSession: sessionView(previous),
  };
}

async function requireActiveCategory(db, categoryId) {
  const { rows } = await db.query("SELECT id FROM public.categories WHERE id=$1 AND is_active FOR SHARE", [categoryId]);
  if (!rows.length) throw new TemplateDraftError("CATEGORY_UNAVAILABLE", "Pilih kategori template yang aktif.");
}

function handleSlugConflict(error) {
  if (error.code === "23505" && error.constraint === "templates_slug_key") {
    throw new TemplateDraftError("SLUG_TAKEN", "Slug sudah digunakan.");
  }
  throw error;
}

export function createTemplateDraftService({ transact, sessionMinutes }) {
  return {
    listActiveCategories(actorId) {
      return transact(async db => {
        await requireStorageAdmin(db, actorId);
        const { rows } = await db.query(
          "SELECT id,name,slug FROM public.categories WHERE is_active ORDER BY sort_order,name,id",
        );
        return rows;
      });
    },

    createDraft(actorId, rawMetadata, idempotencyKey) {
      return transact(async db => {
        await requireStorageAdmin(db, actorId);
        const metadata = parseMetadata(rawMetadata);
        const request = draftRequestKey.safeParse(idempotencyKey);
        if (!request.success) throw new TemplateDraftError("INVALID_REQUEST_KEY", "Request key untuk draft tidak valid.");
        const key = "template-draft:" + request.data;
        const digest = createHash("sha256").update(JSON.stringify(metadata)).digest("hex");

        await db.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [actorId + ":" + key]);
        const previous = await readExistingDraftRequest(db, actorId, key, digest);
        if (previous) return previous;

        await requireActiveCategory(db, metadata.categoryId);
        const { rows: [created] } = await db.query(
          "SELECT * FROM public.create_template_draft($1,$2,$3,$4,$5)",
          [actorId, metadata.categoryId, metadata.name, metadata.slug, metadata.description],
        ).catch(handleSlugConflict);
        const version = await lockVersion(db, created.version_id);
        const uploadSession = await openDraftUploadSession(db, version, actorId, key, sessionMinutes);
        await db.query(
          `INSERT INTO public.audit_logs (actor_id, action, resource_type, resource_id, new_values)
           VALUES ($1,'CREATE_TEMPLATE_UPLOAD_SESSION','upload_session',$2,
             jsonb_build_object('templateId',$3::uuid,'versionId',$4::uuid,'requestDigest',$5::text))`,
          [actorId, uploadSession.id, created.template_id, version.id, digest],
        );
        return {
          template: templateView(await selectTemplate(db, created.template_id)),
          version: { id: version.id, number: version.version, status: version.status },
          uploadSession,
        };
      });
    },

    updateDraftMetadata(actorId, templateId, rawMetadata, { partial = false, allowPublished = false } = {}) {
      return transact(async db => {
        await requireStorageAdmin(db, actorId);
        const identifier = z.uuid().safeParse(templateId);
        if (!identifier.success) throw new TemplateDraftError("TEMPLATE_NOT_FOUND", "Template tidak ditemukan.");
        await db.query("SELECT singleton FROM public.featured_collection_state WHERE singleton FOR UPDATE");
        const current = await selectTemplate(db, identifier.data, true);
        if (current.status !== "DRAFT" && !(allowPublished && current.status === "PUBLISHED")) {
          throw new TemplateDraftError("TEMPLATE_NOT_DRAFT", "Metadata ini hanya bisa diubah saat template masih draft.");
        }
        const previous = { name:current.name, slug:current.slug, categoryId:current.category_id, description:current.description };
        const metadata = parseMetadata(partial ? { ...previous, ...rawMetadata } : rawMetadata);
        if (current.category_id !== metadata.categoryId) await requireActiveCategory(db, metadata.categoryId);
        if (current.name === metadata.name && current.slug === metadata.slug &&
            current.description === metadata.description && current.category_id === metadata.categoryId) {
          return templateView(current);
        }
        const { rows: versions } = await db.query(
          "SELECT status FROM public.template_versions WHERE template_id=$1 ORDER BY id FOR UPDATE", [current.id],
        );
        if (versions.some(({ status }) => status === "VALIDATING")) {
          throw new TemplateDraftError("VERSION_VALIDATING", "Tunggu validasi versi selesai sebelum mengubah metadata.");
        }
        if (versions.some(({ status }) => status === "READY")) {
          await db.query(
            "UPDATE public.template_versions SET status='DRAFT',updated_at=now() WHERE template_id=$1 AND status='READY'",
            [current.id],
          );
        }
        const { rows: [updated] } = await db.query(
          `UPDATE public.templates SET name=$2,slug=$3,category_id=$4,description=$5,updated_at=now()
           WHERE id=$1 RETURNING id,name,slug,category_id,description,status`,
          [current.id, metadata.name, metadata.slug, metadata.categoryId, metadata.description],
        ).catch(handleSlugConflict);
        const result = templateView(updated);
        await db.query(
          `INSERT INTO public.audit_logs (actor_id,action,resource_type,resource_id,previous_values,new_values)
           VALUES ($1,'UPDATE_DRAFT_METADATA','template',$2,$3::jsonb,$4::jsonb)`,
          [actorId, current.id, JSON.stringify(templateView(current)), JSON.stringify(result)],
        );
        return result;
      });
    },
  };
}
