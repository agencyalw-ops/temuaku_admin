// One-time move of existing template photos into the photo library (migration 20261223, owner decision 2026-12-09).
// Every template stored the same couple photo as its own copy for design slots and sample photos, once per version.
// plan(): templates without a folder whose library roles (image_1..3, groom_photo, bride_photo) all hold one and the
// same photo (same checksum) are grouped by that photo; templates with several different photos are reported and left
// alone. apply(): per group one folder with that photo for every role the group uses (plus groom_photo/bride_photo
// when a template declares those photo fields), the templates point to it, and their own copies are deleted (the
// database allows that only because the folder now provides the role). Preview shots of these templates are dropped
// so the worker takes them again.
import { buckets } from "../storage/config.mjs";
import { photoRoles } from "../templates/engine/package.mjs";
import { processPhoto } from "./photo-folders.mjs";
import { audit } from "./db.mjs";

const maxSourceBytes = 16 * 1024 * 1024;
const sampleRole = "substring(a.object_key FROM '/samples/([a-z][a-z0-9_]*)\\.webp$')";

export async function planPhotoLibrary(db) {
  const { rows: copies } = await db.query(
    `SELECT t.id AS template_id, t.name, v.id AS version_id, v.status, x.kind, x.role, x.bucket, x.object_key, x.checksum
     FROM public.templates t
     JOIN public.template_versions v ON v.template_id=t.id
     JOIN (SELECT i.template_version_id, 'image' AS kind, 'image_'||i.slot AS role, i.bucket, i.object_key, i.checksum
             FROM public.template_images i
           UNION ALL
           SELECT a.template_version_id, 'sample', ${sampleRole}, a.bucket, a.object_key, a.checksum
             FROM public.template_assets a WHERE a.asset_type='SAMPLE_PHOTO') x ON x.template_version_id=v.id
     WHERE t.photo_folder_id IS NULL AND x.role=ANY($1::text[])
     ORDER BY lower(t.name), v.version, x.role`, [photoRoles],
  );
  const { rows: fields } = await db.query(
    `SELECT DISTINCT v.template_id, f->>'key' AS role FROM public.template_versions v
     CROSS JOIN LATERAL jsonb_array_elements(CASE WHEN jsonb_typeof(v.manifest->'fields')='array' THEN v.manifest->'fields' ELSE '[]'::jsonb END) f
     WHERE f->>'type'='image' AND f->>'key' IN ('groom_photo','bride_photo')`,
  );
  const templates = new Map();
  for (const copy of copies) {
    const entry = templates.get(copy.template_id) ?? { id: copy.template_id, name: copy.name, copies: [] };
    entry.copies.push(copy);
    templates.set(copy.template_id, entry);
  }
  const groups = new Map();
  const skipped = [];
  for (const template of templates.values()) {
    const photos = new Set(template.copies.map(copy => copy.checksum));
    if (photos.size !== 1) {
      skipped.push({ id: template.id, name: template.name, reason: `${photos.size} foto berbeda; pindahkan manual` });
      continue;
    }
    const [sum] = photos;
    const group = groups.get(sum) ?? { checksum: sum, templates: [], roles: new Set(), copies: [], source: template.copies[0] };
    group.templates.push({ id: template.id, name: template.name });
    for (const copy of template.copies) { group.roles.add(copy.role); group.copies.push(copy); }
    for (const row of fields.filter(item => item.template_id === template.id)) group.roles.add(row.role);
    groups.set(sum, group);
  }
  return {
    groups: [...groups.values()].map(group => ({
      ...group, roles: photoRoles.filter(role => group.roles.has(role)),
      name: ("Foto dasar · " + group.templates.map(item => item.name).join(", ")).slice(0, 80).trim(),
    })),
    skipped,
  };
}

// transact(work): one database transaction. actor: an admin profile id (created_by, audit).
export async function applyPhotoLibrary({ transact, storage, actor, plan, log = () => {} }) {
  const report = { folders: 0, templates: 0, copiesDeleted: 0, objectsDeleted: 0, objectFailures: 0, readyVersions: [] };
  const created = [];
  for (const group of plan.groups) {
    const source = await storage.downloadObject(group.source.bucket, group.source.object_key, maxSourceBytes);
    const photo = await processPhoto(source.bytes);
    try {
      await storage.copyObject(buckets.images, photo.key, photo);
    } catch (error) {
      if (error?.code !== "OBJECT_EXISTS") throw error;
    }
    created.push({ group, photo });
  }

  const removed = await transact(async db => {
    const keys = [];
    for (const { group, photo } of created) {
      let name = group.name;
      const { rows: [taken] } = await db.query("SELECT 1 FROM public.photo_folders WHERE lower(name)=lower($1)", [name]);
      if (taken) name = (name.slice(0, 70) + " · " + photo.checksum.slice(0, 6)).trim();
      const { rows: [folder] } = await db.query(
        "INSERT INTO public.photo_folders (name,created_by) VALUES ($1,$2) RETURNING id", [name, actor]);
      for (const role of group.roles) {
        await db.query(
          `INSERT INTO public.photo_folder_items (folder_id,role,bucket,object_key,mime_type,file_size,width,height,checksum)
           VALUES ($1,$2,$3,$4,'image/webp',$5,$6,$7,$8)`,
          [folder.id, role, buckets.images, photo.key, photo.bytes.length, photo.width, photo.height, photo.checksum]);
      }
      const templateIds = group.templates.map(item => item.id);
      const { rows: assigned } = await db.query(
        "UPDATE public.templates SET photo_folder_id=$2,updated_at=clock_timestamp() WHERE id=ANY($1::uuid[]) AND photo_folder_id IS NULL RETURNING id",
        [templateIds, folder.id]);
      const { rows: shots } = await db.query(
        `DELETE FROM public.template_preview_shots s USING public.template_versions v
         WHERE s.template_version_id=v.id AND v.template_id=ANY($1::uuid[]) RETURNING s.object_key, s.small_key`, [templateIds]);
      for (const shot of shots) keys.push(shot.object_key, shot.small_key);
      const { rows: images } = await db.query(
        `DELETE FROM public.template_images i USING public.template_versions v
         WHERE i.template_version_id=v.id AND v.template_id=ANY($1::uuid[]) AND ('image_'||i.slot)=ANY($2::text[])
         RETURNING i.object_key`, [templateIds, group.roles]);
      const { rows: samples } = await db.query(
        `DELETE FROM public.template_assets a USING public.template_versions v
         WHERE a.template_version_id=v.id AND v.template_id=ANY($1::uuid[]) AND a.asset_type='SAMPLE_PHOTO'
           AND ${sampleRole}=ANY($2::text[]) RETURNING a.object_key`, [templateIds, group.roles]);
      keys.push(...images.map(row => row.object_key), ...samples.map(row => row.object_key));
      // Ready versions were validated with their own copies: their checksum no longer matches, so publishing asks
      // for a new validation (REVISION_CONFLICT) instead of publishing a package that changed.
      const { rows: ready } = await db.query(
        `SELECT t.name, v.version FROM public.template_versions v JOIN public.templates t ON t.id=v.template_id
         WHERE v.template_id=ANY($1::uuid[]) AND v.status='READY'`, [templateIds]);
      report.readyVersions.push(...ready.map(row => `${row.name} v${row.version}`));
      await audit(db, actor, "MIGRATE_PHOTO_LIBRARY", "photo_folder", folder.id, {
        after: { name, roles: group.roles, templates: group.templates.map(item => item.name), copiesDeleted: images.length + samples.length },
      });
      report.folders++;
      report.templates += assigned.length;
      report.copiesDeleted += images.length + samples.length;
      log({ folder: name, templates: group.templates.map(item => item.name), roles: group.roles, copiesDeleted: images.length + samples.length });
    }
    // Only objects no row refers to any more.
    const unique = [...new Set(keys.filter(Boolean))];
    if (!unique.length) return [];
    const { rows: used } = await db.query(
      `SELECT object_key FROM public.template_images WHERE object_key=ANY($1::text[])
       UNION SELECT object_key FROM public.template_assets WHERE object_key=ANY($1::text[])
       UNION SELECT object_key FROM public.template_preview_shots WHERE object_key=ANY($1::text[])
       UNION SELECT small_key FROM public.template_preview_shots WHERE small_key=ANY($1::text[])
       UNION SELECT object_key FROM public.photo_folder_items WHERE object_key=ANY($1::text[])`, [unique]);
    const inUse = new Set(used.map(row => row.object_key));
    return unique.filter(key => !inUse.has(key));
  });

  // Outside the transaction: a failed delete leaves an unreferenced object, never a broken template.
  for (const key of removed) {
    try { await storage.deleteObject(buckets.images, key); report.objectsDeleted++; } catch { report.objectFailures++; }
  }
  return report;
}
