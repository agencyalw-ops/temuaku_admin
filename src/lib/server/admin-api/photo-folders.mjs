// Photo library ("Foto Dasar"): shared folders of base photos. A template picks one folder (templates.photo_folder_id);
// its photos replace the version's own copies for the same role (design slot image_N, sample photo groom_photo /
// bride_photo) in previews, the demo, the catalog and invitations that keep the default photo.
//
// Uploads: the browser scales the photo down and sends the bytes; the server decodes it with sharp, re-encodes it as
// WebP (max 1600 px, EXIF orientation applied, metadata dropped) and stores it once under its checksum
// (photo-library/<sha256[0:32]>.webp), so the same photo in several roles or folders is one object.
//
// Changing a folder updates every template that uses it, published ones included (owner decision 2026-12-09). A change
// that would leave a published, retired or ready version without an image for one of its design slots is refused.
import sharp from "sharp";
import { z } from "zod";
import { buckets } from "../storage/config.mjs";
import { checksum } from "../storage/verify.mjs";
import { photoRoles, slotOfRole } from "../templates/engine/package.mjs";
import { ApiError } from "./http.mjs";
import { audit, camelRow, templateById } from "./db.mjs";

export const maxPhotoEdge = 1600;
const webpQuality = 82;
const maxInputPixels = 60_000_000;
const folderName = z.string().trim().min(1).max(80);
export const photoRole = z.enum(photoRoles);

export const photoFolderSchemas = {
  create: z.object({ name: folderName }).strict(),
  rename: z.object({ name: folderName }).strict(),
  copy: z.object({ fromRole: photoRole }).strict(),
  assign: z.object({ folderId: z.string().uuid().nullable() }).strict(),
};

export const roleLabels = Object.freeze({
  groom_photo: "Mempelai pria", bride_photo: "Mempelai wanita", image_1: "Foto 1", image_2: "Foto 2", image_3: "Foto 3",
});

const keyOf = sum => `photo-library/${sum.slice(0, 32)}.webp`;

// Decode, orient, scale and re-encode an uploaded photo. Anything sharp cannot read as one still image is refused.
export async function processPhoto(bytes) {
  try {
    const image = sharp(bytes, { failOn: "warning", limitInputPixels: maxInputPixels });
    const info = await image.metadata();
    if (!["jpeg", "png", "webp"].includes(info.format) || !info.width || !info.height || (info.pages ?? 1) !== 1) {
      throw new Error("unsupported");
    }
    const { data, info: output } = await image.autoOrient()
      .resize({ width: maxPhotoEdge, height: maxPhotoEdge, fit: "inside", withoutEnlargement: true })
      .webp({ quality: webpQuality }).toBuffer({ resolveWithObject: true });
    const sum = checksum(data);
    return { bytes: data, mimeType: "image/webp", width: output.width, height: output.height, checksum: sum, key: keyOf(sum) };
  } catch {
    throw new ApiError(422, "INVALID_PHOTO", "File harus satu foto JPG, PNG, atau WebP yang valid.");
  }
}

function uniqueName(error) {
  if (error?.code === "23505") throw new ApiError(409, "FOLDER_NAME_TAKEN", "Nama folder sudah dipakai.");
  throw error;
}

async function folderById(db, id, lock = false) {
  const { rows: [folder] } = await db.query(`SELECT * FROM public.photo_folders WHERE id=$1${lock ? " FOR UPDATE" : ""}`, [id]);
  if (!folder) throw new ApiError(404, "FOLDER_NOT_FOUND", "Folder foto tidak ditemukan.");
  return folder;
}

// Design slots of published, retired or ready versions that would have no image if the given templates had only
// `roles` from their folder. Drafts may be incomplete; validation checks them before they become ready.
async function slotGaps(db, templateIds, roles) {
  if (!templateIds.length) return [];
  const { rows } = await db.query(
    `SELECT t.name, v.version, (s->>'slot')::integer AS slot
     FROM public.templates t JOIN public.template_versions v ON v.template_id=t.id
     CROSS JOIN LATERAL jsonb_array_elements(coalesce(v.manifest->'images'->'slots','[]'::jsonb)) s
     WHERE t.id=ANY($1::uuid[]) AND v.status IN ('PUBLISHED','RETIRED','READY')
       AND NOT EXISTS (SELECT 1 FROM public.template_images i WHERE i.template_version_id=v.id AND i.slot=(s->>'slot')::integer)
       AND NOT ('image_'||(s->>'slot'))=ANY($2::text[])
     ORDER BY lower(t.name), v.version, 3`, [templateIds, roles],
  );
  return rows;
}

function refuseGaps(gaps) {
  if (!gaps.length) return;
  const list = gaps.slice(0, 3).map(gap => `${gap.name} v${gap.version} slot ${gap.slot}`).join(", ");
  throw new ApiError(409, "PHOTO_IN_USE",
    `Foto ini masih menjadi gambar slot template yang sudah terbit (${list}${gaps.length > 3 ? ", …" : ""}). Ganti fotonya, jangan dihapus.`);
}

// Preview shots of the affected templates show the old photo: drop them (the caller re-captures after the response;
// the worker step "previews" fills anything missed). Returns the version ids and the objects to delete.
async function dropPreviewShots(db, condition, params) {
  const { rows } = await db.query(
    `DELETE FROM public.template_preview_shots s USING public.template_versions v, public.templates t
     WHERE s.template_version_id=v.id AND v.template_id=t.id AND ${condition}
     RETURNING s.template_version_id, s.object_key, s.small_key`, params,
  );
  return {
    versionIds: rows.map(row => row.template_version_id),
    objects: rows.flatMap(row => [row.object_key, row.small_key].filter(Boolean)),
  };
}

export function createPhotoFolderApi({ secured, storage }) {
  const url = key => storage.resolvePublicImageUrl(key);

  async function view(db, id) {
    const { rows } = await db.query(
      `SELECT f.id,f.name,f.created_at,f.updated_at,
         (SELECT coalesce(jsonb_agg(jsonb_build_object('role',i.role,'key',i.object_key,'width',i.width,'height',i.height,
            'fileSize',i.file_size,'updatedAt',i.updated_at) ORDER BY i.role),'[]'::jsonb)
          FROM public.photo_folder_items i WHERE i.folder_id=f.id) AS photos,
         (SELECT coalesce(jsonb_agg(jsonb_build_object('id',t.id,'name',t.name,'slug',t.slug,'status',t.status) ORDER BY lower(t.name)),'[]'::jsonb)
          FROM public.templates t WHERE t.photo_folder_id=f.id) AS templates
       FROM public.photo_folders f ${id ? "WHERE f.id=$1" : ""} ORDER BY lower(f.name)`, id ? [id] : [],
    );
    return rows.map(({ photos, ...row }) => ({
      ...camelRow(row),
      photos: photos.map(({ key, ...photo }) => ({ ...photo, label: roleLabels[photo.role], url: url(key) })),
    }));
  }

  // Objects no row points to any more (content-addressed keys may be shared by other roles and folders).
  async function unreferenced(actor, keys) {
    const unique = [...new Set(keys.filter(Boolean))];
    if (!unique.length) return [];
    const { rows } = await secured(actor, db => db.query(
      "SELECT DISTINCT object_key FROM public.photo_folder_items WHERE object_key=ANY($1::text[])", [unique]));
    const used = new Set(rows.map(row => row.object_key));
    return unique.filter(key => !used.has(key));
  }

  async function deleteObjects(keys) {
    let failed = 0;
    for (const key of keys) {
      try { await storage.deleteObject(buckets.images, key); } catch { failed++; }
    }
    return failed;
  }

  // After a change: library objects nobody uses any more and the dropped preview shots. Best effort, outside the
  // transaction: a failed delete leaves an unreferenced object, never a broken template.
  async function cleanup(actor, change) {
    const orphans = await unreferenced(actor, change.replaced ?? []);
    await deleteObjects([...orphans, ...change.previews.objects]);
    return change.result;
  }

  return {
    list: actor => secured(actor, db => view(db)),

    detail: (actor, id) => secured(actor, async db => {
      await folderById(db, id);
      return (await view(db, id))[0];
    }),

    create: (actor, { name }) => secured(actor, async db => {
      const { rows: [folder] } = await db.query(
        "INSERT INTO public.photo_folders (name,created_by) VALUES ($1,$2) RETURNING id", [name, actor]).catch(uniqueName);
      await audit(db, actor, "CREATE_PHOTO_FOLDER", "photo_folder", folder.id, { after: { name } });
      return (await view(db, folder.id))[0];
    }),

    rename: (actor, id, { name }) => secured(actor, async db => {
      const folder = await folderById(db, id, true);
      await db.query("UPDATE public.photo_folders SET name=$2,updated_at=clock_timestamp() WHERE id=$1", [id, name]).catch(uniqueName);
      await audit(db, actor, "RENAME_PHOTO_FOLDER", "photo_folder", id, { before: { name: folder.name }, after: { name } });
      return (await view(db, id))[0];
    }),

    async remove(actor, id) {
      const keys = await secured(actor, async db => {
        const folder = await folderById(db, id, true);
        const { rows: users } = await db.query("SELECT name FROM public.templates WHERE photo_folder_id=$1 ORDER BY lower(name)", [id]);
        if (users.length) {
          throw new ApiError(409, "FOLDER_IN_USE", `Folder masih dipakai template: ${users.map(row => row.name).join(", ")}.`);
        }
        const { rows } = await db.query("DELETE FROM public.photo_folder_items WHERE folder_id=$1 RETURNING object_key", [id]);
        await db.query("DELETE FROM public.photo_folders WHERE id=$1", [id]);
        await audit(db, actor, "DELETE_PHOTO_FOLDER", "photo_folder", id, { before: { name: folder.name, photos: rows.length } });
        return rows.map(row => row.object_key);
      });
      await deleteObjects(await unreferenced(actor, keys));
      return { deleted: true };
    },

    // Upload or replace the photo of one role. The object is written before the transaction (content-addressed, so a
    // retry writes the same key); if the transaction fails and no row uses it, it is deleted again.
    async putPhoto(actor, id, role, upload) {
      const photo = await processPhoto(upload.bytes);
      await secured(actor, db => folderById(db, id));
      try {
        await storage.copyObject(buckets.images, photo.key, photo);
      } catch (error) {
        if (error?.code !== "OBJECT_EXISTS") throw error;
      }
      let change;
      try {
        change = await secured(actor, async db => {
          await folderById(db, id, true);
          const { rows: [previous] } = await db.query(
            "SELECT object_key FROM public.photo_folder_items WHERE folder_id=$1 AND role=$2 FOR UPDATE", [id, role]);
          await db.query(
            `INSERT INTO public.photo_folder_items (folder_id,role,bucket,object_key,mime_type,file_size,width,height,checksum)
             VALUES ($1,$2,$3,$4,'image/webp',$5,$6,$7,$8)
             ON CONFLICT (folder_id,role) DO UPDATE SET object_key=EXCLUDED.object_key,file_size=EXCLUDED.file_size,
               width=EXCLUDED.width,height=EXCLUDED.height,checksum=EXCLUDED.checksum,updated_at=clock_timestamp()`,
            [id, role, buckets.images, photo.key, photo.bytes.length, photo.width, photo.height, photo.checksum]);
          await db.query("UPDATE public.photo_folders SET updated_at=clock_timestamp() WHERE id=$1", [id]);
          const previews = previous?.object_key === photo.key ? { versionIds: [], objects: [] } : await dropPreviewShots(db, "t.photo_folder_id=$1", [id]);
          await audit(db, actor, previous ? "REPLACE_FOLDER_PHOTO" : "ADD_FOLDER_PHOTO", "photo_folder", id,
            { before: previous && { role, key: previous.object_key }, after: { role, key: photo.key, width: photo.width, height: photo.height } });
          return { replaced: previous && previous.object_key !== photo.key ? [previous.object_key] : [], previews,
            result: { folder: (await view(db, id))[0], refreshVersionIds: previews.versionIds } };
        });
      } catch (error) {
        await deleteObjects(await unreferenced(actor, [photo.key]));
        throw error;
      }
      return cleanup(actor, change);
    },

    // Reuse a photo of the same folder for another role (no upload, no new object).
    async copyPhoto(actor, id, role, { fromRole }) {
      const change = await secured(actor, async db => {
        await folderById(db, id, true);
        const { rows: [source] } = await db.query("SELECT * FROM public.photo_folder_items WHERE folder_id=$1 AND role=$2", [id, fromRole]);
        if (!source) throw new ApiError(404, "PHOTO_NOT_FOUND", "Foto sumber belum ada di folder ini.");
        const { rows: [previous] } = await db.query(
          "SELECT object_key FROM public.photo_folder_items WHERE folder_id=$1 AND role=$2 FOR UPDATE", [id, role]);
        await db.query(
          `INSERT INTO public.photo_folder_items (folder_id,role,bucket,object_key,mime_type,file_size,width,height,checksum)
           SELECT folder_id,$3,bucket,object_key,mime_type,file_size,width,height,checksum FROM public.photo_folder_items
           WHERE folder_id=$1 AND role=$2
           ON CONFLICT (folder_id,role) DO UPDATE SET object_key=EXCLUDED.object_key,file_size=EXCLUDED.file_size,
             width=EXCLUDED.width,height=EXCLUDED.height,checksum=EXCLUDED.checksum,updated_at=clock_timestamp()`,
          [id, fromRole, role]);
        await db.query("UPDATE public.photo_folders SET updated_at=clock_timestamp() WHERE id=$1", [id]);
        const previews = previous?.object_key === source.object_key ? { versionIds: [], objects: [] } : await dropPreviewShots(db, "t.photo_folder_id=$1", [id]);
        await audit(db, actor, "COPY_FOLDER_PHOTO", "photo_folder", id, { after: { role, fromRole, key: source.object_key } });
        return { replaced: previous && previous.object_key !== source.object_key ? [previous.object_key] : [], previews,
          result: { folder: (await view(db, id))[0], refreshVersionIds: previews.versionIds } };
      });
      return cleanup(actor, change);
    },

    async deletePhoto(actor, id, role) {
      const change = await secured(actor, async db => {
        await folderById(db, id, true);
        const { rows: [current] } = await db.query(
          "SELECT object_key FROM public.photo_folder_items WHERE folder_id=$1 AND role=$2 FOR UPDATE", [id, role]);
        if (!current) throw new ApiError(404, "PHOTO_NOT_FOUND", "Foto ini belum ada di folder.");
        if (slotOfRole(role)) {
          const { rows: users } = await db.query("SELECT id FROM public.templates WHERE photo_folder_id=$1", [id]);
          const { rows: remaining } = await db.query(
            "SELECT role FROM public.photo_folder_items WHERE folder_id=$1 AND role<>$2", [id, role]);
          refuseGaps(await slotGaps(db, users.map(row => row.id), remaining.map(row => row.role)));
        }
        await db.query("DELETE FROM public.photo_folder_items WHERE folder_id=$1 AND role=$2", [id, role]);
        await db.query("UPDATE public.photo_folders SET updated_at=clock_timestamp() WHERE id=$1", [id]);
        const previews = await dropPreviewShots(db, "t.photo_folder_id=$1", [id]);
        await audit(db, actor, "DELETE_FOLDER_PHOTO", "photo_folder", id, { before: { role, key: current.object_key } });
        return { replaced: [current.object_key], previews,
          result: { folder: (await view(db, id))[0], refreshVersionIds: previews.versionIds } };
      });
      return cleanup(actor, change);
    },

    // Pick (or clear) a template's folder. Refused when a published version would lose the image of a design slot.
    async assign(actor, templateId, { folderId }) {
      const change = await secured(actor, async db => {
        const template = await templateById(db, templateId, true);
        if ((template.photo_folder_id ?? null) === folderId) {
          return { previews: { versionIds: [], objects: [] }, result: { templateId, photoFolderId: folderId, refreshVersionIds: [] } };
        }
        let roles = [];
        if (folderId) {
          await folderById(db, folderId);
          const { rows } = await db.query("SELECT role FROM public.photo_folder_items WHERE folder_id=$1", [folderId]);
          roles = rows.map(row => row.role);
        }
        refuseGaps(await slotGaps(db, [templateId], roles));
        await db.query("UPDATE public.templates SET photo_folder_id=$2,updated_at=clock_timestamp() WHERE id=$1", [templateId, folderId]);
        const previews = await dropPreviewShots(db, "t.id=$1", [templateId]);
        await audit(db, actor, "ASSIGN_PHOTO_FOLDER", "template", templateId,
          { before: { photoFolderId: template.photo_folder_id }, after: { photoFolderId: folderId } });
        return { previews, result: { templateId, photoFolderId: folderId, refreshVersionIds: previews.versionIds } };
      });
      return cleanup(actor, change);
    },
  };
}
