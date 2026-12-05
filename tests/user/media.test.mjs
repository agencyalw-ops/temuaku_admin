import assert from "node:assert/strict";
import { test } from "node:test";
import sharp from "sharp";
import { createMediaApi, swapMedia, verifyMedia } from "../../src/lib/server/user-api/media.mjs";
import { createEditorApi } from "../../src/lib/server/user-api/editor.mjs";
import { StorageError } from "../../src/lib/server/storage/objects.mjs";
import { alice, bob, createDatabase, createTestApi, installManifest, one, purchase } from "./setup.mjs";
import { manifest } from "./engine-fixture.mjs";

const limits = { maxPhotoBytes: 2_000_000, maxMusicBytes: 10_000_000, maxInputPixels: 50_000_000, maxPhotoEdge: 800, uploadMinutes: 30 };

// In-memory stand-in for the Supabase adapter (create-only writes, size-checked reads).
function fakeStorage() {
  const objects = new Map();
  return {
    objects,
    async createSignedMediaUploadUrl(key) {
      assert.match(key, /^customer\/[0-9a-f-]{36}\/source$/);
      return { url: "https://storage.test/upload/" + key, token: "token", path: key };
    },
    async downloadObject(bucket, key, maxBytes) {
      const object = objects.get(bucket + "/" + key);
      if (!object) throw new StorageError("OBJECT_MISSING", "missing");
      if (object.bytes.length > maxBytes) throw new StorageError("FILE_TOO_LARGE", "too large");
      return object;
    },
    async copyObject(bucket, key, verified) {
      if (objects.has(bucket + "/" + key)) throw new StorageError("OBJECT_EXISTS", "exists");
      objects.set(bucket + "/" + key, { bytes: verified.bytes, mimeType: verified.mimeType });
    },
    async createSignedDownloadUrl(bucket, key, ttl) {
      return "https://storage.test/sign/" + bucket + "/" + key + "?ttl=" + ttl;
    },
    put(key, bytes, mimeType = "application/octet-stream") {
      objects.set("invitation-media/" + key, { bytes, mimeType });
    },
  };
}

async function jpegWithExif() {
  return sharp({ create: { width: 1600, height: 1000, channels: 3, background: "#c96" } })
    .withExif({ IFD0: { Copyright: "secret-location" } }).jpeg().toBuffer();
}

test("§09 customer media in Supabase Storage", async t => {
  const db = await createDatabase();
  t.after(() => db.close());
  const storage = fakeStorage();
  const call = createTestApi(db, ({ transact }) => ({
    media: createMediaApi({ transact, storage, mediaLimits: limits }),
    editor: createEditorApi({ transact }),
  }));
  const mine = await purchase(db, alice);
  const foreign = await purchase(db, bob);
  await installManifest(db, mine.versionId, manifest);
  const base = "invitations/" + mine.invitationId + "/media";
  const photo = await jpegWithExif();

  async function upload(bytes, { slotKey = "photo_gallery", mimeType = "image/jpeg", replaceMediaId } = {}) {
    const session = await call("POST", base + "/upload-session", { body: { slotKey, mimeType, size: bytes.length, ...(replaceMediaId && { replaceMediaId }) } });
    if (session.status !== 201) return session;
    storage.put(session.json.data.path, bytes);
    return call("POST", base + "/complete", { body: { sessionId: session.json.data.sessionId } });
  }

  await t.test("photos are verified, stripped of metadata, resized and attached under the owner key", async () => {
    const { status, json } = await upload(photo);
    assert.equal(status, 200, JSON.stringify(json));
    const media = json.data.media;
    assert.deepEqual([media.type, media.mimeType, media.slotKey], ["PHOTO", "image/webp", "photo_gallery"]);
    const row = await one(db, "SELECT * FROM public.invitation_media WHERE id=$1", [media.id]);
    assert.equal(row.object_key, `${alice}/${mine.invitationId}/photos/${media.id}`);
    assert.match(row.checksum, /^[0-9a-f]{64}$/);
    const stored = storage.objects.get("invitation-media/" + row.object_key).bytes;
    const info = await sharp(stored).metadata();
    assert.deepEqual([info.format, info.width, info.height, info.exif], ["webp", 800, 500, undefined]);
    const jobs = await db.query("SELECT job_type, object_key FROM public.storage_jobs WHERE job_type='DELETE_CUSTOMER_STAGE'");
    assert.equal(jobs.rows.length, 1);
    assert.match(jobs.rows[0].object_key, /^customer\/.+\/source$/);
  });

  await t.test("completion is idempotent", async () => {
    const session = await call("POST", base + "/upload-session", { body: { slotKey: "cover_photo", mimeType: "image/png", size: photo.length }, status: 201 });
    storage.put(session.json.data.path, photo);
    const first = await call("POST", base + "/complete", { body: { sessionId: session.json.data.sessionId }, status: 200 });
    const second = await call("POST", base + "/complete", { body: { sessionId: session.json.data.sessionId }, status: 200 });
    assert.equal(first.json.data.media.id, second.json.data.media.id);
  });

  await t.test("bundle limit counts pending reservations; the fifth photo is refused", async () => {
    const replies = await Promise.all([1, 2, 3].map(() =>
      call("POST", base + "/upload-session", { body: { slotKey: "photo_gallery", mimeType: "image/webp", size: 1000 } })));
    assert.deepEqual(replies.map(reply => reply.status).sort(), [201, 201, 422]);
    assert.equal(replies.find(reply => reply.status === 422).json.error.code, "LIMIT_REACHED");
    // Cancelling one reservation frees its slot again.
    const pending = replies.find(reply => reply.status === 201).json.data.sessionId;
    await call("DELETE", base + "/uploads/" + pending, { status: 200 });
    await call("POST", base + "/upload-session", { body: { slotKey: "photo_gallery", mimeType: "image/webp", size: 1000 }, status: 201 });
    const full = await call("POST", base + "/upload-session", { body: { slotKey: "photo_gallery", mimeType: "image/webp", size: 1000 } });
    assert.equal(full.status, 422);
  });

  await t.test("malicious, mismatched or oversized files are rejected and their staging object queued for deletion", async () => {
    await db.query("UPDATE public.customer_media_uploads SET status='CANCELLED' WHERE status='PENDING'");
    const script = Buffer.from("<svg onload=alert(1)></svg>");
    const fake = await upload(script);
    assert.deepEqual([fake.status, fake.json.error.code], [422, "INVALID_CONTENT"]);
    const notAudio = await upload(photo, { slotKey: "track", mimeType: "audio/mpeg" });
    assert.deepEqual([notAudio.status, notAudio.json.error.code], [422, "INVALID_CONTENT"]);
    const tooLarge = await call("POST", base + "/upload-session", { body: { slotKey: "photo_gallery", mimeType: "image/jpeg", size: 3_000_000 } });
    assert.deepEqual([tooLarge.status, tooLarge.json.error.code], [422, "LIMIT_REACHED"]);
    // Uploading more bytes than declared fails verification.
    const session = await call("POST", base + "/upload-session", { body: { slotKey: "photo_gallery", mimeType: "image/jpeg", size: 10 }, status: 201 });
    storage.put(session.json.data.path, photo);
    const lied = await call("POST", base + "/complete", { body: { sessionId: session.json.data.sessionId } });
    assert.equal(lied.status, 422);
    const failed = await db.query("SELECT count(*)::int AS n FROM public.customer_media_uploads WHERE status='FAILED'");
    assert.equal(failed.rows[0].n, 3);
    const jobs = await db.query("SELECT count(*)::int AS n FROM public.storage_jobs WHERE job_type='DELETE_CUSTOMER_STAGE'");
    assert.equal(jobs.rows[0].n, 6);
  });

  await t.test("wrong slots and missing uploads are rejected", async () => {
    const wrongSlot = await call("POST", base + "/upload-session", { body: { slotKey: "groom_name", mimeType: "image/jpeg", size: 100 } });
    assert.deepEqual([wrongSlot.status, wrongSlot.json.error.code], [422, "INVALID_INPUT"]);
    const missingSlot = await call("POST", base + "/upload-session", { body: { slotKey: "image_2", mimeType: "image/jpeg", size: 100 } });
    assert.equal(missingSlot.status, 422, "only design slots the template has");
    const music = await call("POST", base + "/upload-session", { body: { slotKey: "image_1", mimeType: "audio/mpeg", size: 100 } });
    assert.equal(music.status, 422, "a design slot takes photos only");
    const bigMusic = await call("POST", base + "/upload-session", { body: { slotKey: "track", mimeType: "audio/mpeg", size: 6_000_000 } });
    assert.equal(bigMusic.status, 422, "music above the bundle size");
    const session = await call("POST", base + "/upload-session", { body: { slotKey: "track", mimeType: "audio/mpeg", size: 100 }, status: 201 });
    const early = await call("POST", base + "/complete", { body: { sessionId: session.json.data.sessionId } });
    assert.deepEqual([early.status, early.json.error.code], [409, "INVALID_STATE"]);
    storage.put(session.json.data.path, Buffer.concat([Buffer.from("ID3"), Buffer.alloc(60)]));
    const done = await call("POST", base + "/complete", { body: { sessionId: session.json.data.sessionId }, status: 200 });
    assert.equal(done.json.data.media.mimeType, "audio/mpeg");
  });

  await t.test("replacement swaps the reference atomically and queues the old object", async () => {
    const editor = (await call("GET", "invitations/" + mine.invitationId + "/editor", { status: 200 })).json.data;
    const cover = editor.media.find(item => item.slotKey === "cover_photo").id;
    const gallery = editor.media.filter(item => item.slotKey === "photo_gallery").map(item => item.id);
    await call("PATCH", "invitations/" + mine.invitationId + "/content", { body: { revision: editor.revision,
      personalization: { cover_photo: cover, photo_gallery: gallery } }, status: 200 });
    const replaced = await upload(photo, { slotKey: "cover_photo", replaceMediaId: cover });
    assert.equal(replaced.status, 200, JSON.stringify(replaced.json));
    const next = replaced.json.data.media.id;
    const row = await one(db, "SELECT personalization, revision FROM public.invitations WHERE id=$1", [mine.invitationId]);
    assert.equal(row.personalization.cover_photo, next);
    assert.equal(row.revision, replaced.json.data.revision);
    assert.equal((await db.query("SELECT 1 FROM public.invitation_media WHERE id=$1", [cover])).rows.length, 0);
    const job = await db.query("SELECT 1 FROM public.storage_jobs WHERE job_type='DELETE_INVITATION_MEDIA' AND object_key LIKE $1", ["%" + cover]);
    assert.equal(job.rows.length, 1);
  });

  await t.test("deleting media detaches it from every field", async () => {
    const before = await one(db, "SELECT personalization FROM public.invitations WHERE id=$1", [mine.invitationId]);
    const target = before.personalization.photo_gallery[0];
    const { json } = await call("DELETE", base + "/" + target, { status: 200 });
    const after = await one(db, "SELECT personalization, revision FROM public.invitations WHERE id=$1", [mine.invitationId]);
    assert.ok(!(after.personalization.photo_gallery ?? []).includes(target));
    assert.equal(after.revision, json.data.revision);
    assert.equal((await call("DELETE", base + "/" + target)).status, 404);
  });

  await t.test("listing returns short-lived signed URLs only to the owner", async () => {
    const { json } = await call("GET", base, { status: 200 });
    assert.ok(json.data.length >= 2);
    assert.ok(json.data.every(item => item.url.endsWith("?ttl=300") && item.url.includes(alice + "/" + mine.invitationId + "/")));
    assert.equal((await call("GET", "invitations/" + foreign.invitationId + "/media")).status, 404);
    const stolen = await call("POST", "invitations/" + foreign.invitationId + "/media/upload-session",
      { body: { slotKey: "photo_gallery", mimeType: "image/jpeg", size: 10 } });
    assert.equal(stolen.status, 404);
  });

  await t.test("trashed invitations cannot receive media", async () => {
    await db.query("UPDATE public.invitations SET deleted_at=now(), purge_at=now()+interval '30 days' WHERE id=$1", [mine.invitationId]);
    const refused = await call("POST", base + "/upload-session", { body: { slotKey: "photo_gallery", mimeType: "image/jpeg", size: 10 } });
    assert.equal(refused.status, 409);
  });
});

test("§09 media helpers", async () => {
  assert.deepEqual(swapMedia({ a: "x", b: ["x", "y"], c: "z" }, "x"), { b: ["y"], c: "z" });
  assert.deepEqual(swapMedia({ a: "x", b: ["x"] }, "x", "n"), { a: "n", b: ["n"] });
  const gif = await sharp({ create: { width: 4, height: 4, channels: 3, background: "#000" } }).gif().toBuffer();
  await assert.rejects(verifyMedia(gif, "PHOTO", limits), { code: "INVALID_CONTENT" });
  const ogg = Buffer.concat([Buffer.from("OggS"), Buffer.alloc(20)]);
  assert.equal((await verifyMedia(ogg, "MUSIC", limits)).mimeType, "audio/ogg");
});
