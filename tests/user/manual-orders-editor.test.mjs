import assert from "node:assert/strict";
import { test } from "node:test";
import sharp from "sharp";
import { secureDatabase } from "../../src/lib/server/admin-api/db.mjs";
import { createManualOrderApi, manualOrderSchemas as schemas } from "../../src/lib/server/admin-api/manual-orders.mjs";
import { createPreviewTokens, createPublicInvitationHandler, createReviewHandler } from "../../src/lib/server/user-api/public-invitation.mjs";
import { StorageError } from "../../src/lib/server/storage/objects.mjs";
import { admin, alice, catalogItems, createDatabase, installManifest, one } from "./setup.mjs";
import { manifest, storageOrigin, templateFixture } from "./engine-fixture.mjs";

const limits = { maxPhotoBytes: 2_000_000, maxMusicBytes: 10_000_000, maxInputPixels: 50_000_000, maxPhotoEdge: 800, uploadMinutes: 30 };
const homeUrl = "https://temuaku.test/";
const quiet = { error() {} };
const content = {
  groom_name: "Arka", bride_name: "Nara", event_date: "2027-06-20T10:00:00+07:00",
  event_location: { venue: "Gedung Serbaguna", address: "Wonosobo" },
};

// In-memory stand-in for the Supabase adapter used by the upload pipeline.
function uploadStorage() {
  const objects = new Map();
  return {
    objects,
    async createSignedMediaUploadUrl(key) { return { url: "https://storage.test/upload/" + key, token: "token", path: key }; },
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
    async createSignedDownloadUrl(bucket, key, ttl) { return "https://storage.test/sign/" + bucket + "/" + key + "?ttl=" + ttl; },
  };
}

// Assisted Order PRD v1.4 §9–10 (stage 2b): the admin fills in a guest invitation, uploads its media, previews it,
// sends a review link and publishes it; the public page renders without a customer account.
test("WhatsApp orders: admin editor, media, preview, review link and public page of a guest invitation", async t => {
  const db = await createDatabase({ serviceMode: "ADMIN_ASSISTED" });
  t.after(() => db.close());
  const fixture = templateFixture();
  const storage = uploadStorage();
  const reviewTokens = createPreviewTokens("r".repeat(40), { ttlSeconds: 72 * 3600 });
  const transact = work => db.transaction(work);
  const api = createManualOrderApi({
    secured: secureDatabase(transact), publicUrl: slug => homeUrl + slug, storage, mediaLimits: limits,
    engine: fixture.engine, reviewTokens, reviewUrl: token => "https://admin.temuaku.test/api/review/" + token,
  });
  const review = createReviewHandler({ transact, engine: fixture.engine, reviewTokens, homeUrl, log: quiet });
  const publicPage = createPublicInvitationHandler({ db, engine: fixture.engine, homeUrl, limiter: async () => true, log: quiet });
  const rejects = (promise, status, code) => assert.rejects(promise, error => {
    assert.deepEqual([error.status, error.code], [status, code], error.message);
    return true;
  });

  const { bundle, templates: [first] } = await catalogItems(db);
  const { id: templateId } = await one(db, "SELECT template_id AS id FROM public.template_versions WHERE id=$1", [first.version_id]);
  await installManifest(db, first.version_id, manifest);
  fixture.register(first.version_id);
  const { price } = await one(db, "SELECT price::text FROM public.bundles WHERE id=$1", [bundle]);
  let order = await api.create(admin, schemas.create.parse({
    templateId, bundleId: bundle, expectedAmount: price, idempotencyKey: "editor-key-0001",
    contact: { displayName: "Rina", whatsappNumber: "081234567890" },
  }));
  await rejects(api.editor(admin, order.id), 409, "INVALID_STATE");
  order = await api.verifyPayment(admin, order.id, schemas.verifyPayment.parse({
    provider: "QRIS", merchantAccountId: "QRIS-TEMUAKU", merchantTransactionRef: "QR-0001", amount: price,
    receivedAt: new Date(Date.now() - 60_000).toISOString(), reason: "Dana QRIS masuk",
  }));
  const { contact_id: contact } = await one(db, "SELECT contact_id FROM public.manual_orders WHERE order_id=$1", [order.id]);
  const advance = async (to, note) => { order = await api.advance(admin, order.id, { to, version: order.version, ...(note && { note }) }); };

  async function upload(slotKey, bytes, mimeType = "image/jpeg") {
    const session = await api.mediaSession(admin, order.id, schemas.mediaSession.parse({ slotKey, mimeType, size: bytes.length }));
    storage.objects.set("invitation-media/" + session.path, { bytes, mimeType });
    return api.mediaComplete(admin, order.id, schemas.mediaComplete.parse({ sessionId: session.sessionId }));
  }
  const photo = await sharp({ create: { width: 1200, height: 900, channels: 3, background: "#a86" } }).jpeg().toBuffer();

  await t.test("content is editable right after the payment is verified", async () => {
    const state = await api.editor(admin, order.id);
    assert.equal(state.writable, true);
    assert.equal(order.productionStatus, "NEW");
    assert.ok(state.fields.some(field => field.key === "groom_name"));
  });

  let cover;
  await t.test("the admin saves validated content at the expected revision", async () => {
    let state = await api.editor(admin, order.id);
    assert.equal(state.writable, true);
    assert.equal(state.completeness.ready, false);
    await rejects(api.saveContent(admin, order.id, schemas.content.parse({ revision: state.revision, personalization: { groom_name: "<b>x</b>" } })),
      422, "INVALID_CONTENT");
    state = await api.saveContent(admin, order.id, schemas.content.parse({ revision: state.revision, personalization: content }));
    assert.equal(state.completeness.ready, true);
    await rejects(api.saveContent(admin, order.id, schemas.content.parse({ revision: state.revision - 1, personalization: content })), 409, "STALE_REVISION");
    const audit = await one(db, "SELECT count(*)::int AS n, max(new_values::text) AS after FROM public.audit_logs WHERE action='UPDATE_MANUAL_ORDER_CONTENT'");
    assert.equal(audit.n, 1);
    assert.ok(!audit.after.includes("Arka"), "the audit log never stores the content");
  });

  await t.test("guest media go through the verified pipeline under the order contact, never an account", async () => {
    const done = await upload("cover_photo", photo);
    cover = done.media.id;
    const row = await one(db, "SELECT object_key, mime_type FROM public.invitation_media WHERE id=$1", [cover]);
    assert.equal(row.object_key, `${contact}/${order.invitationId}/photos/${cover}`);
    assert.equal(row.mime_type, "image/webp");
    const reservation = await one(db, "SELECT user_id, admin_id, status FROM public.customer_media_uploads WHERE media_id=$1", [cover]);
    assert.deepEqual(reservation, { user_id: null, admin_id: admin, status: "COMPLETED" });
    const state = await api.editor(admin, order.id);
    await api.saveContent(admin, order.id, schemas.content.parse({ revision: state.revision, personalization: { ...content, cover_photo: cover } }));
    const listed = await api.mediaList(admin, order.id);
    assert.equal(listed.length, 1);
    // Only an active admin may reserve uploads for a WhatsApp order, and only under the owner prefix.
    await assert.rejects(db.query(
      `INSERT INTO public.customer_media_uploads (invitation_id, admin_id, slot_key, media_type, mime_type, declared_size, staging_key, object_key, expires_at)
       VALUES ($1,$2,'cover_photo','PHOTO','image/jpeg',10,'customer/' || gen_random_uuid() || '/source',$3, clock_timestamp() + interval '5 minutes')`,
      [order.invitationId, alice, `${contact}/${order.invitationId}/photos/${crypto.randomUUID()}`]), /Admin privileges/);
    await assert.rejects(db.query(
      `INSERT INTO public.invitation_media (id, invitation_id, bucket, object_key, media_type, section_key, mime_type, file_size)
       VALUES (gen_random_uuid(),$1,'invitation-media',$2,'PHOTO','cover_photo','image/webp',10)`,
      [order.invitationId, `${alice}/${order.invitationId}/photos/${crypto.randomUUID()}`]), /belong to the invitation owner/);
  });

  await t.test("the admin preview uses the production renderer with the saved draft", async () => {
    const document = await api.preview(admin, order.id);
    assert.match(document.html, /Arka &amp; Nara/);
    assert.ok(document.html.includes(storageOrigin + "/storage/v1/object/sign/invitation-media/" + contact + "/" + order.invitationId + "/photos/" + cover));
    assert.equal(document.headers["X-Robots-Tag"], "noindex, nofollow, noimageindex");
  });

  let token;
  await t.test("the optional review link works until the invitation is published", async () => {
    const link = await api.reviewLink(admin, order.id);
    assert.match(link.url, /^https:\/\/admin\.temuaku\.test\/api\/review\/[\w-]+\.[\w-]+$/);
    token = link.url.split("/").at(-1);
    const response = await review(token);
    assert.equal(response.status, 200);
    assert.match(await response.text(), /Arka &amp; Nara/);
    assert.equal(response.headers.get("X-Robots-Tag"), "noindex, nofollow, noimageindex");
    assert.equal((await review(token.slice(0, -2) + "xx")).status, 404, "tampered");
    await rejects(api.saveContent(admin, order.id, schemas.content.parse({ revision: 99, personalization: content })), 409, "STALE_REVISION");
    await advance("IN_PROGRESS");
    await advance("READY_FOR_REVIEW");
    await advance("REVISION", "Ganti nama gedung");
    assert.equal((await review(token)).status, 200, "still open during the optional review steps");
  });

  await t.test("the guest invitation is published directly and renders publicly at once with its media", async () => {
    const published = await api.publish(admin, order.id, { version: order.version });
    assert.equal(published.productionStatus, "PUBLISHED");
    assert.match(published.slug, /^arka-nara-[a-z2-9]{6}$/);
    const response = await publicPage(new Request(homeUrl + published.slug), published.slug);
    assert.equal(response.status, 200);
    const html = await response.text();
    assert.match(html, /Arka &amp; Nara/);
    assert.ok(html.includes("/invitation-media/" + contact + "/" + order.invitationId + "/photos/" + cover));
    assert.equal((await review(token)).status, 404, "review links close after publication");
    // Edits after publication go live; a cancelled order is the only closed one.
    const state = await api.editor(admin, order.id);
    assert.equal(state.writable, true);
    await api.saveContent(admin, order.id, schemas.content.parse({ revision: state.revision, personalization: { ...content, groom_name: "Arkana", cover_photo: cover } }));
    assert.match(await (await publicPage(new Request(homeUrl + published.slug), published.slug)).text(), /Arkana &amp; Nara/);
  });
});
