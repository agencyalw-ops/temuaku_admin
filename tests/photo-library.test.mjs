// Photo library ("Foto Dasar"): folders of base photos that templates share (migration 20261223, admin API).
import assert from "node:assert/strict";
import { test } from "node:test";
import sharp from "sharp";
import { secureDatabase } from "../src/lib/server/admin-api/db.mjs";
import { createPhotoFolderApi, maxPhotoEdge } from "../src/lib/server/admin-api/photo-folders.mjs";
import { applyPhotoLibrary, planPhotoLibrary } from "../src/lib/server/admin-api/photo-library-migration.mjs";
import { createAdminRoutes } from "../src/lib/server/admin-api/routes.mjs";
import { createCatalogQueries } from "../src/lib/server/user-api/catalog.mjs";
import { storageOrigin } from "./user/engine-fixture.mjs";
import { admin, createDatabase, installManifest, one } from "./user/setup.mjs";

const code = expected => error => error.code === expected;
const photo = (width, height, background) => sharp({ create: { width, height, channels: 3, background } }).jpeg().toBuffer();

function fakeStorage() {
  const objects = new Map();
  return {
    objects,
    async copyObject(bucket, key, verified) {
      if (objects.has(bucket + "/" + key)) throw Object.assign(new Error("exists"), { code: "OBJECT_EXISTS" });
      objects.set(bucket + "/" + key, verified);
    },
    async deleteObject(bucket, key) { objects.delete(bucket + "/" + key); },
    resolvePublicImageUrl: key => "https://project.supabase.co/storage/v1/object/public/template-images/" + key,
  };
}

test("photo library folders, shared objects, template assignment and published-version guards", async t => {
  const db = await createDatabase();
  t.after(() => db.close());
  const storage = fakeStorage();
  const secured = secureDatabase(work => db.transaction(work));
  const api = createPhotoFolderApi({ secured, storage });
  const changed = [];
  const run = createAdminRoutes({ photoFolders: api, invalidateCatalog: () => {}, onPhotosChanged: ids => changed.push(ids) });
  const call = (method, path, { body, type } = {}) => run({
    actor: admin, path: path.split("/"),
    request: new Request("https://admin.test/api/admin/" + path, { method, body, headers: type ? { "Content-Type": type } : {} }),
  });
  const { id: templateId, version_id: versionId, slug } = await one(db,
    "SELECT id, version_id, slug FROM public.published_catalog ORDER BY slug LIMIT 1");
  const detailImage = async slot => (await createCatalogQueries({ db, storageOrigin }).templateDetail(slug)).images.find(item => item.slot === slot);
  const keyOf = async role => (await one(db, "SELECT object_key FROM public.photo_folder_items WHERE folder_id=$1 AND role=$2", [folder.id, role]))?.object_key;
  const libraryObjects = () => [...storage.objects.keys()].filter(key => key.includes("photo-library/"));
  const couple = await photo(2400, 1800, "#c96");
  let folder;

  await t.test("folders have unique names (case-insensitive)", async () => {
    folder = await api.create(admin, { name: "Pasangan Taman" });
    assert.equal(folder.name, "Pasangan Taman");
    assert.deepEqual(folder.photos, []);
    await assert.rejects(api.create(admin, { name: "pasangan taman" }), code("FOLDER_NAME_TAKEN"));
  });

  await t.test("uploads are re-encoded to WebP (max 1600 px) and stored once per distinct photo", async () => {
    const response = await call("PUT", `photo-folders/${folder.id}/photos/image_1`, { body: couple, type: "image/jpeg" });
    const image1 = response.body.data.photos.find(item => item.role === "image_1");
    assert.equal(image1.width, maxPhotoEdge);
    assert.equal(image1.height, 1200);
    assert.match(image1.url, /\/template-images\/photo-library\/[0-9a-f]{32}\.webp$/);
    const stored = storage.objects.get("template-images/" + await keyOf("image_1"));
    assert.equal(stored.mimeType, "image/webp");
    assert.equal((await sharp(stored.bytes).metadata()).format, "webp");

    // The same photo for another role (upload or copy) is the same object.
    await call("PUT", `photo-folders/${folder.id}/photos/groom_photo`, { body: couple, type: "image/jpeg" });
    await call("POST", `photo-folders/${folder.id}/photos/bride_photo/copy`, { body: JSON.stringify({ fromRole: "image_1" }), type: "application/json" });
    assert.equal(await keyOf("groom_photo"), await keyOf("image_1"));
    assert.equal(await keyOf("bride_photo"), await keyOf("image_1"));
    assert.equal(libraryObjects().length, 1);
  });

  await t.test("invalid uploads are refused before anything is stored", async () => {
    await assert.rejects(call("PUT", `photo-folders/${folder.id}/photos/image_2`, { body: "not an image", type: "image/png" }), code("INVALID_PHOTO"));
    await assert.rejects(call("PUT", `photo-folders/${folder.id}/photos/image_2`, { body: couple, type: "text/plain" }), code("INVALID_CONTENT_TYPE"));
    await assert.rejects(call("PUT", `photo-folders/${folder.id}/photos/cover`, { body: couple, type: "image/jpeg" }));
    assert.equal(libraryObjects().length, 1);
  });

  await t.test("a published version's own photo copy stays immutable until its template's folder provides the role", async () => {
    const own = await one(db, "SELECT object_key FROM public.template_images WHERE template_version_id=$1 AND slot=1", [versionId]);
    assert.ok(own);
    await assert.rejects(db.query("DELETE FROM public.template_images WHERE template_version_id=$1 AND slot=1", [versionId]),
      /immutable/);

    await db.query(`INSERT INTO public.template_preview_shots (template_version_id,object_key,width,height,checksum)
      VALUES ($1,'previews/old-shot.webp',780,1688,'x')`, [versionId]);
    storage.objects.set("template-images/previews/old-shot.webp", { bytes: Buffer.from("shot") });
    const response = await call("PUT", `templates/${templateId}/photo-folder`, { body: JSON.stringify({ folderId: folder.id }), type: "application/json" });
    assert.equal(response.body.data.photoFolderId, folder.id);
    // The catalog card follows the folder; the stale preview shot is dropped and queued for capture again.
    const { key } = await one(db, "SELECT public.version_thumbnail_key($1) AS key", [versionId]);
    assert.equal(key, await keyOf("image_1"));
    assert.equal((await one(db, "SELECT count(*)::int AS n FROM public.template_preview_shots WHERE template_version_id=$1", [versionId])).n, 0);
    assert.equal(storage.objects.has("template-images/previews/old-shot.webp"), false);
    assert.deepEqual(changed.at(-1), [versionId]);

    // Now the duplicate copy may go (only the photo rows; everything else of the version stays locked).
    await db.query("DELETE FROM public.template_images WHERE template_version_id=$1 AND slot=1", [versionId]);
    assert.equal((await one(db, "SELECT public.version_thumbnail_key($1) AS key", [versionId])).key, await keyOf("image_1"));
    // The template detail page ("Foto") shows the folder photo too, also once the own copy is gone.
    await installManifest(db, versionId, { demo: true, schemaVersion: 2,
      images: { maxSlots: 3, thumbnailSlot: 1, slots: [{ slot: 1, key: "image_1", filename: "image-01.webp" }] } });
    const image = await detailImage(1);
    assert.ok(image.url.endsWith("/template-images/" + await keyOf("image_1")));
    assert.equal(image.width, maxPhotoEdge);
    await assert.rejects(db.query("UPDATE public.template_sections SET name='x' WHERE template_version_id=$1", [versionId]), /immutable/);
  });

  await t.test("changes that would leave a published version without a slot image are refused", async () => {
    await installManifest(db, versionId, { demo: true, schemaVersion: 2,
      images: { maxSlots: 3, thumbnailSlot: 1, slots: [{ slot: 1, key: "image_1", filename: "image-01.webp" }] } });
    await assert.rejects(api.deletePhoto(admin, folder.id, "image_1"), code("PHOTO_IN_USE"));
    await assert.rejects(api.assign(admin, templateId, { folderId: null }), code("PHOTO_IN_USE"));
    const empty = await api.create(admin, { name: "Kosong" });
    await assert.rejects(api.assign(admin, templateId, { folderId: empty.id }), code("PHOTO_IN_USE"));
    // Sample photos are optional: removing one is allowed.
    await api.deletePhoto(admin, folder.id, "bride_photo");
    await api.remove(admin, empty.id);
  });

  await t.test("replacing a photo updates every user; objects no role uses any more are deleted", async () => {
    const before = await keyOf("image_1");
    await api.putPhoto(admin, folder.id, "image_1", { bytes: await photo(900, 1200, "#369"), mimeType: "image/jpeg" });
    const after = await keyOf("image_1");
    assert.notEqual(after, before);
    assert.equal((await one(db, "SELECT public.version_thumbnail_key($1) AS key", [versionId])).key, after);
    // groom_photo still uses the old object, so it stays.
    assert.ok(storage.objects.has("template-images/" + before));
    await api.deletePhoto(admin, folder.id, "groom_photo");
    assert.equal(storage.objects.has("template-images/" + before), false);
    assert.equal(libraryObjects().length, 1);
  });

  await t.test("folders in use cannot be deleted; every change is audited", async () => {
    await assert.rejects(api.remove(admin, folder.id), code("FOLDER_IN_USE"));
    const list = await api.list(admin);
    assert.deepEqual(list.find(item => item.id === folder.id).templates.map(item => item.id), [templateId]);
    const { rows } = await db.query("SELECT DISTINCT action FROM public.audit_logs WHERE action LIKE '%PHOTO%' ORDER BY action");
    assert.deepEqual(rows.map(row => row.action), ["ADD_FOLDER_PHOTO", "ASSIGN_PHOTO_FOLDER", "COPY_FOLDER_PHOTO", "CREATE_PHOTO_FOLDER",
      "DELETE_FOLDER_PHOTO", "DELETE_PHOTO_FOLDER", "REPLACE_FOLDER_PHOTO"]);
  });
});

test("one-time move of existing template photos into folders deletes the duplicate copies", async t => {
  const db = await createDatabase();
  t.after(() => db.close());
  const storage = fakeStorage();
  const couple = await photo(1080, 1440, "#a87");
  const { rows: copies } = await db.query("SELECT object_key FROM public.template_images");
  assert.ok(copies.length > 1);
  for (const copy of copies) storage.objects.set("template-images/" + copy.object_key, { bytes: couple, mimeType: "image/webp" });
  storage.downloadObject = async (bucket, key) => storage.objects.get(bucket + "/" + key);
  const { rows: published } = await db.query("SELECT version_id FROM public.published_catalog");

  // Every seeded template uses the same photo: one folder for all of them.
  const plan = await planPhotoLibrary(db);
  assert.equal(plan.groups.length, 1);
  assert.deepEqual(plan.skipped, []);
  assert.deepEqual(plan.groups[0].roles, ["image_1"]);

  const report = await applyPhotoLibrary({ transact: work => db.transaction(work), storage, actor: admin, plan });
  assert.equal(report.folders, 1);
  assert.equal(report.copiesDeleted, copies.length);
  assert.equal((await one(db, "SELECT count(*)::int AS n FROM public.template_images")).n, 0);
  const { key } = await one(db, "SELECT object_key AS key FROM public.photo_folder_items");
  for (const row of published) {
    assert.equal((await one(db, "SELECT public.version_thumbnail_key($1) AS key", [row.version_id])).key, key);
  }
  // Old copies are gone from storage; the library holds one object.
  assert.deepEqual([...storage.objects.keys()], ["template-images/" + key]);
  // Run again: nothing left to move.
  assert.deepEqual((await planPhotoLibrary(db)).groups, []);
});
