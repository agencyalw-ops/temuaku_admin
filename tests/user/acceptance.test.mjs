// User Backend PRD §19: acceptance criteria that span several modules. Rows covered by a single module live in that
// module's test file; the map from every §19 row to its test is in docs/user-backend.md (§19).
import assert from "node:assert/strict";
import { test } from "node:test";
import { createCheckoutApi } from "../../src/lib/server/user-api/checkout.mjs";
import { createEditorApi } from "../../src/lib/server/user-api/editor.mjs";
import { createExtensionApi } from "../../src/lib/server/user-api/extension.mjs";
import { createInvitationApi } from "../../src/lib/server/user-api/invitations.mjs";
import { createMediaApi } from "../../src/lib/server/user-api/media.mjs";
import { createOrderApi } from "../../src/lib/server/user-api/orders.mjs";
import { createPaymentService } from "../../src/lib/server/user-api/payments.mjs";
import { createPreviewApi, createPreviewTokens } from "../../src/lib/server/user-api/public-invitation.mjs";
import { createPublicationApi } from "../../src/lib/server/user-api/publication.mjs";
import { createRefundApi } from "../../src/lib/server/user-api/refunds.mjs";
import { alice, attachMedia, bob, createDatabase, createTestApi, installManifest, one, purchase } from "./setup.mjs";
import { manifest } from "./engine-fixture.mjs";

const day = 24 * 60 * 60 * 1000;
const complete = {
  groom_name: "Arka", bride_name: "Nara", event_date: "2027-06-20T10:00:00+07:00",
  event_location: { venue: "Gedung Serbaguna", address: "Wonosobo" },
};

// Any call to an external service during these tests is a failure: ownership must be decided before.
const untouchable = new Proxy({}, { get: (_, name) => name === "then" ? undefined : () => { throw new Error("external call: " + String(name)); } });

test("§19 acceptance across modules", async t => {
  const db = await createDatabase();
  t.after(() => db.close());
  const publicUrl = slug => "https://temuaku.test/" + slug;
  const call = createTestApi(db, ({ transact }) => ({
    invitations: createInvitationApi({ transact, publicUrl }),
    editor: createEditorApi({ transact }),
    media: createMediaApi({ transact, storage: untouchable, mediaLimits: { maxPhotoBytes: 1e6, maxMusicBytes: 1e6, maxInputPixels: 1e6, maxPhotoEdge: 100, uploadMinutes: 10 } }),
    publication: createPublicationApi({ transact, publicUrl }),
    preview: createPreviewApi({ transact, previewTokens: createPreviewTokens("p".repeat(40)), apiOrigin: "https://api.temuaku.test" }),
    extension: createExtensionApi({ transact }),
    refunds: createRefundApi({ transact }),
    orders: createOrderApi({ transact, publicUrl }),
    checkout: createCheckoutApi({ transact, payments: createPaymentService({ transact, gateway: untouchable }) }),
  }));
  const first = await purchase(db, alice);
  await installManifest(db, first.versionId, manifest);
  const path = id => "invitations/" + id;
  const revisionOf = async id => (await one(db, "SELECT revision FROM public.invitations WHERE id=$1", [id])).revision;
  const fill = async id => call("PATCH", path(id) + "/content", { body: { revision: await revisionOf(id), personalization: complete }, status: 200 });

  await t.test("customer B gets 404 for every resource of customer A, and nothing changes", async () => {
    const media = await attachMedia(db, { invitationId: first.invitationId, userId: alice, slot: "cover_photo" });
    const before = await one(db, "SELECT revision, status, personalization FROM public.invitations WHERE id=$1", [first.invitationId]);
    const invitation = path(first.invitationId);
    const order = "orders/" + first.orderId;
    const attempts = [
      ["GET", invitation], ["GET", invitation + "/editor"], ["GET", invitation + "/media"], ["GET", invitation + "/preview"],
      ["PATCH", invitation + "/content", { revision: 0, personalization: { groom_name: "X" } }],
      ["POST", invitation + "/reset", { revision: 0, confirm: true }],
      ["POST", invitation + "/media/upload-session", { slotKey: "cover_photo", mimeType: "image/jpeg", size: 10 }],
      ["POST", invitation + "/media/complete", { sessionId: crypto.randomUUID() }],
      ["DELETE", invitation + "/media/" + media],
      ["POST", invitation + "/publish", { revision: 0 }], ["POST", invitation + "/unpublish", {}],
      ["POST", invitation + "/trash", { confirm: true }], ["POST", invitation + "/restore", {}],
      ["GET", invitation + "/extension/quote"], ["POST", invitation + "/extension/orders", { idempotencyKey: "bob-ext-0001" }],
      ["GET", order], ["GET", order + "/invoice"], ["GET", order + "/refund/quote"],
      ["POST", order + "/refunds", { reason: "Bukan pesanan saya sendiri", idempotencyKey: "bob-refund-01" }],
      ["POST", order + "/payment", {}], ["POST", order + "/payment/refresh"],
    ];
    for (const [method, target, body] of attempts) {
      const response = await call(method, target, { token: "bob.verified.token", body });
      assert.equal(response.status, 404, `${method} ${target} → ${response.status}`);
      assert.ok(!JSON.stringify(response.json).includes("Arka"), "no personalization leaks");
    }
    const after = await one(db, "SELECT revision, status, personalization FROM public.invitations WHERE id=$1", [first.invitationId]);
    assert.deepEqual(after, before);
    assert.equal((await one(db, "SELECT count(*)::int AS n FROM public.refunds")).n, 0);
    await db.query("DELETE FROM public.invitation_media WHERE id=$1", [media]);
  });

  await t.test("concurrent first publishes with different keys: one publication, one timestamp, one slug", async () => {
    await fill(first.invitationId);
    const revision = await revisionOf(first.invitationId);
    const results = await Promise.all(["pub-key-aaaa", "pub-key-bbbb", "pub-key-cccc"].map(key =>
      call("POST", path(first.invitationId) + "/publish", { body: { revision, idempotencyKey: key } })));
    assert.equal(results.filter(result => result.status === 200).length, 1);
    for (const result of results.filter(item => item.status !== 200)) assert.equal(result.status, 409);
    const row = await one(db, "SELECT slug, first_published_at FROM public.invitations WHERE id=$1", [first.invitationId]);
    assert.equal((await one(db, "SELECT count(*)::int AS n FROM public.invitations WHERE slug=$1", [row.slug])).n, 1);
    await call("POST", path(first.invitationId) + "/unpublish", { status: 200 });
    await call("POST", path(first.invitationId) + "/publish", { body: { revision: await revisionOf(first.invitationId) }, status: 200 });
    const again = await one(db, "SELECT slug, first_published_at FROM public.invitations WHERE id=$1", [first.invitationId]);
    assert.deepEqual(again, row, "republishing keeps the first timestamp and slug");
  });

  await t.test("publish and refund racing on one invitation end in one consistent state", async () => {
    const racing = await purchase(db, alice);
    await fill(racing.invitationId);
    const [published, refund] = await Promise.all([
      call("POST", path(racing.invitationId) + "/publish", { body: { revision: await revisionOf(racing.invitationId) } }),
      call("POST", "orders/" + racing.orderId + "/refunds", { body: { reason: "Acara dibatalkan keluarga", idempotencyKey: "race-refund-1" } }),
    ]);
    const succeeded = [published.status === 200, refund.status === 201];
    assert.equal(succeeded.filter(Boolean).length, 1, `publish ${published.status}, refund ${refund.status}`);
    const row = await one(db, `SELECT i.first_published_at, (SELECT count(*)::int FROM public.refunds r WHERE r.order_id=$2) AS refunds
      FROM public.invitations i WHERE i.id=$1`, [racing.invitationId, racing.orderId]);
    assert.equal(row.first_published_at !== null, succeeded[0]);
    assert.equal(row.refunds, succeeded[1] ? 1 : 0);
  });

  await t.test("activation deadline passed: publish blocked with a reason, entitlement not forfeited", async () => {
    const late = await purchase(db, alice, { paidAt: new Date(Date.now() - 40 * day).toISOString() });
    await fill(late.invitationId).catch(() => {});
    const { json } = await call("GET", path(late.invitationId), { status: 200 });
    assert.equal(json.data.state, "ACTIVATION_EXPIRED");
    assert.deepEqual([json.data.actions.publish.allowed, json.data.actions.publish.reason], [false, "DEADLINE_PASSED"]);
    const attempt = await call("POST", path(late.invitationId) + "/publish", { body: { revision: await revisionOf(late.invitationId) } });
    assert.equal(attempt.status, 409);
    const row = await one(db, "SELECT i.status, i.purge_at, o.status AS order_status FROM public.invitations i JOIN public.orders o ON o.id=i.initial_order_id WHERE i.id=$1", [late.invitationId]);
    assert.deepEqual([row.status, row.purge_at, row.order_status], ["DRAFT", null, "PAID"], "no invented forfeiture or deletion");
  });

  await t.test("extension is denied once the template is removed from the catalog", async () => {
    const other = await purchase(db, alice, { template: 1 });
    await db.query("SELECT public.publish_invitation($1,$2)", [other.invitationId, alice]);
    const { template_id } = await one(db, "SELECT template_id FROM public.template_versions WHERE id=$1", [other.versionId]);
    // Every seeded template is in the live collection, which admins must re-curate before removing one. That guard is
    // tested in the admin suite; here it is bypassed so only the extension rule is exercised.
    await db.query("ALTER TABLE public.templates DISABLE TRIGGER USER");
    try {
      await db.query("UPDATE public.templates SET status='REMOVED', removed_at=now() WHERE id=$1", [template_id]);
    } finally {
      await db.query("ALTER TABLE public.templates ENABLE TRIGGER USER");
    }
    const quote = await call("GET", path(other.invitationId) + "/extension/quote", { status: 200 });
    assert.deepEqual([quote.json.data.eligible, quote.json.data.reason], [false, "TEMPLATE_REMOVED"]);
    const order = await call("POST", path(other.invitationId) + "/extension/orders", { body: { idempotencyKey: "ext-removed-01" } });
    assert.deepEqual([order.status, order.json.error.code], [422, "NOT_ELIGIBLE"]);
    const { json } = await call("GET", path(other.invitationId), { status: 200 });
    assert.equal(json.data.template.removed, true);
  });

  await t.test("after purge: restore is refused, financial history stays, no customer media remains", async () => {
    const gone = await purchase(db, alice);
    const media = await attachMedia(db, { invitationId: gone.invitationId, userId: alice, slot: "cover_photo" });
    const { object_key } = await one(db, "SELECT object_key FROM public.invitation_media WHERE id=$1", [media]);
    await call("POST", path(gone.invitationId) + "/trash", { body: { confirm: true }, status: 200 });
    assert.equal((await one(db, "SELECT public.purge_invitation($1, now() + interval '31 days') AS done", [gone.invitationId])).done, true);

    const restore = await call("POST", path(gone.invitationId) + "/restore", { body: {} });
    assert.equal(restore.status, 409);
    assert.equal((await one(db, "SELECT status FROM public.invitations WHERE id=$1", [gone.invitationId])).status, "PURGED");

    const detail = await call("GET", "orders/" + gone.orderId, { status: 200 });
    assert.deepEqual([detail.json.data.status, detail.json.data.invoiceAvailable, detail.json.data.invitation.status], ["PAID", true, "PURGED"]);
    assert.ok(detail.json.data.templateName && detail.json.data.bundleName, "snapshot labels kept");
    await call("GET", "orders/" + gone.orderId + "/invoice", { status: 200 });

    const view = await call("GET", path(gone.invitationId), { status: 200 });
    assert.deepEqual([view.json.data.state, view.json.data.publicUrl, view.json.data.actions.preview.allowed], ["PURGED", null, false]);
    assert.notEqual((await call("GET", path(gone.invitationId) + "/media")).status, 200);
    assert.equal((await one(db, "SELECT count(*)::int AS n FROM public.invitation_media WHERE invitation_id=$1", [gone.invitationId])).n, 0);
    assert.equal((await one(db, "SELECT job_type FROM public.storage_jobs WHERE object_key=$1", [object_key])).job_type, "DELETE_INVITATION_MEDIA");
  });
});
