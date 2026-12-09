import assert from "node:assert/strict";
import { test } from "node:test";
import { secureDatabase } from "../../src/lib/server/admin-api/db.mjs";
import { createManualOrderApi, manualOrderSchemas as schemas } from "../../src/lib/server/admin-api/manual-orders.mjs";
import { admin, alice, catalogItems, createDatabase, ensureProfile, installManifest, one } from "./setup.mjs";
import { manifest } from "./engine-fixture.mjs";

const complete = {
  groom_name: "Arka", bride_name: "Nara", event_date: "2027-06-20T10:00:00+07:00",
  event_location: { venue: "Gedung Serbaguna", address: "Wonosobo" },
};
const day = 24 * 60 * 60 * 1000;

// Assisted Order PRD v1.4 §6–8, §10, §14 (stage 2a): WhatsApp orders, manual payment, production and publication.
test("WhatsApp orders: create, verify manual payment, produce with approval, publish, cancel", async t => {
  const db = await createDatabase({ serviceMode: "ADMIN_ASSISTED" });
  t.after(() => db.close());
  const api = createManualOrderApi({ secured: secureDatabase(work => db.transaction(work)), publicUrl: slug => "https://temuaku.test/" + slug });
  const { bundle, templates: [first] } = await catalogItems(db);
  const { id: templateId } = await one(db, "SELECT template_id AS id FROM public.template_versions WHERE id=$1", [first.version_id]);
  await installManifest(db, first.version_id, manifest);
  const { price } = await one(db, "SELECT price::text FROM public.bundles WHERE id=$1", [bundle]);
  const input = (key, extra = {}) => schemas.create.parse({
    templateId, bundleId: bundle, expectedAmount: price, idempotencyKey: key,
    contact: { displayName: "Rina", whatsappNumber: "0812 3456 7890" }, ...extra,
  });
  const rejects = (promise, status, code) => assert.rejects(promise, error => {
    assert.deepEqual([error.status, error.code], [status, code], error.message);
    return true;
  });
  const receipt = (extra = {}) => schemas.verifyPayment.parse({
    provider: "BANK_TRANSFER", merchantAccountId: "BCA-1234567890", merchantTransactionRef: "TRX-0001",
    amount: price, receivedAt: new Date(Date.now() - 60_000).toISOString(), reason: "Dana masuk dicek di mutasi BCA", ...extra,
  });

  let order;
  await t.test("an admin takes the order once; a stale price is refused, never accepted silently", async () => {
    order = await api.create(admin, input("order-key-0001"));
    assert.equal(order.paymentStatus, "UNPAID");
    assert.equal(order.productionStatus, "NEW");
    assert.equal(order.contactWhatsapp, "+6281234567890");
    assert.equal(order.serviceMode, "ADMIN_ASSISTED");
    assert.equal(order.invitationId, null);
    const again = await api.create(admin, input("order-key-0001"));
    assert.equal(again.id, order.id);
    assert.equal((await one(db, "SELECT count(*)::int AS n FROM public.manual_orders")).n, 1);
    const { user_id } = await one(db, "SELECT user_id FROM public.orders WHERE id=$1", [order.id]);
    assert.equal(user_id, null, "a guest order has no account and no dummy account");
    await rejects(api.create(admin, input("order-key-0002", { expectedAmount: "1000" })), 409, "PRICE_CHANGED");
    await rejects(api.create(admin, input("order-key-0003", { linkEmail: "nobody@temuaku.test" })), 422, "ACCOUNT_NOT_FOUND");
    await assert.rejects(api.create(alice, input("order-key-0004")), error => error.code === "FORBIDDEN");
  });

  await t.test("production cannot start before the payment is verified", async () => {
    await rejects(api.advance(admin, order.id, { to: "IN_PROGRESS", version: order.version }), 409, "INVALID_STATE");
    await rejects(api.publish(admin, order.id, { version: order.version }), 409, "INVALID_STATE");
  });

  await t.test("manual payment needs the exact amount and a receipt used once; it creates exactly one draft", async () => {
    await rejects(api.verifyPayment(admin, order.id, receipt({ amount: "1000" })), 422, "AMOUNT_MISMATCH");
    await rejects(api.verifyPayment(admin, order.id, receipt({ receivedAt: new Date(Date.now() + day).toISOString() })), 422, "INVALID_RECEIPT");
    const paid = await api.verifyPayment(admin, order.id, receipt());
    assert.equal(paid.paymentStatus, "PAID");
    assert.ok(paid.invitationId);
    assert.equal(paid.receipt.merchantTransactionRef, "TRX-0001");
    const replay = await api.verifyPayment(admin, order.id, receipt());
    assert.equal(replay.invitationId, paid.invitationId);
    await rejects(api.verifyPayment(admin, order.id, receipt({ merchantTransactionRef: "TRX-0002" })), 409, "RECEIPT_ALREADY_USED");
    const counts = await one(db, `SELECT
      (SELECT count(*)::int FROM public.invitations WHERE initial_order_id=$1) AS invitations,
      (SELECT count(*)::int FROM public.payments WHERE order_id=$1 AND gateway='MANUAL' AND status='VERIFIED') AS payments,
      (SELECT count(*)::int FROM public.payment_events WHERE order_id=$1 AND gateway='MANUAL') AS events,
      (SELECT user_id FROM public.invitations WHERE initial_order_id=$1) AS owner`, [order.id]);
    assert.deepEqual(counts, { invitations: 1, payments: 1, events: 1, owner: null });
    // The same bank transaction cannot pay a second order.
    const other = await api.create(admin, input("order-key-0005"));
    await rejects(api.verifyPayment(admin, other.id, receipt()), 409, "RECEIPT_ALREADY_USED");
    assert.equal((await one(db, "SELECT status FROM public.orders WHERE id=$1", [other.id])).status, "PENDING");
    order = paid;
  });

  await t.test("production steps are guarded; approval must be recorded; edits after approval clear it", async () => {
    await rejects(api.advance(admin, order.id, { to: "READY_TO_PUBLISH", version: order.version, note: "ok" }), 409, "INVALID_TRANSITION");
    order = await api.advance(admin, order.id, { to: "IN_PROGRESS", version: order.version });
    await rejects(api.advance(admin, order.id, { to: "READY_FOR_REVIEW", version: order.version - 1 }), 409, "STALE_REVISION");
    order = await api.advance(admin, order.id, { to: "READY_FOR_REVIEW", version: order.version });
    await rejects(api.advance(admin, order.id, { to: "READY_TO_PUBLISH", version: order.version }), 422, "APPROVAL_NOTE_REQUIRED");
    order = await api.advance(admin, order.id, { to: "REVISION", version: order.version, note: "Ganti foto sampul" });
    order = await api.advance(admin, order.id, { to: "READY_FOR_REVIEW", version: order.version });
    order = await api.advance(admin, order.id, { to: "READY_TO_PUBLISH", version: order.version, note: "Disetujui Rina via WhatsApp" });
    assert.equal(order.approvalNote, "Disetujui Rina via WhatsApp");
    order = await api.advance(admin, order.id, { to: "IN_PROGRESS", version: order.version });
    assert.equal(order.approvedAt, null);
    order = await api.advance(admin, order.id, { to: "READY_FOR_REVIEW", version: order.version });
    order = await api.advance(admin, order.id, { to: "READY_TO_PUBLISH", version: order.version, note: "Disetujui ulang" });
    const kinds = order.events.map(event => event.eventType);
    assert.deepEqual(kinds.filter(kind => kind === "APPROVED").length, 2);
    assert.ok(kinds.includes("REVISION_REQUESTED") && kinds.includes("PAYMENT_VERIFIED") && kinds[0] === "CREATED");
  });

  await t.test("publication checks content, starts the timer once and returns the public link", async () => {
    await rejects(api.publish(admin, order.id, { version: order.version }), 422, "INCOMPLETE_CONTENT");
    await db.query("UPDATE public.invitations SET personalization=$2::jsonb WHERE initial_order_id=$1", [order.id, JSON.stringify(complete)]);
    const published = await api.publish(admin, order.id, { version: order.version, slug: "Rina dan Arka" });
    assert.equal(published.productionStatus, "PUBLISHED");
    assert.match(published.slug, /^rina-dan-arka-[a-z2-9]{6}$/, "readable part plus a random code");
    assert.equal(published.publicUrl, "https://temuaku.test/" + published.slug);
    const first = await one(db, "SELECT first_published_at, expired_at, status FROM public.invitations WHERE initial_order_id=$1", [order.id]);
    assert.equal(first.status, "ACTIVE");
    assert.equal(new Date(first.expired_at) - new Date(first.first_published_at), 7 * day);
    const again = await api.publish(admin, order.id, { version: published.version });
    const after = await one(db, "SELECT first_published_at, expired_at FROM public.invitations WHERE initial_order_id=$1", [order.id]);
    assert.deepEqual(after, { first_published_at: first.first_published_at, expired_at: first.expired_at });
    assert.equal(again.productionStatus, "PUBLISHED");
  });

  await t.test("unpaid orders are cancelled by an admin and never expire on their own; paid ones go through refunds", async () => {
    const waiting = await api.create(admin, input("order-key-0006"));
    await db.query("UPDATE public.orders SET created_at = created_at - interval '30 days' WHERE id=$1", [waiting.id]).catch(() => {});
    await db.query("SELECT public.expire_pending_orders()");
    assert.equal((await one(db, "SELECT status FROM public.orders WHERE id=$1", [waiting.id])).status, "PENDING");
    await rejects(api.cancel(admin, order.id, { version: (await api.detail(admin, order.id)).version, reason: "Batal" }), 409, "INVALID_STATE");
    const cancelled = await api.cancel(admin, waiting.id, { version: waiting.version, reason: "Pelanggan membatalkan" });
    assert.deepEqual([cancelled.paymentStatus, cancelled.productionStatus], ["CANCELED", "CANCELLED"]);
    await rejects(api.verifyPayment(admin, waiting.id, receipt({ merchantTransactionRef: "TRX-0099" })), 409, "INVALID_STATE");
  });

  await t.test("an order can name a verified customer account, which then owns the invitation", async () => {
    await ensureProfile(db, alice);
    const linked = await api.create(admin, input("order-key-0007", { linkEmail: "ALICE@temuaku.test" }));
    assert.equal(linked.linkedEmail, "alice@temuaku.test");
    const paid = await api.verifyPayment(admin, linked.id, receipt({ merchantTransactionRef: "TRX-0100" }));
    const { user_id } = await one(db, "SELECT user_id FROM public.invitations WHERE id=$1", [paid.invitationId]);
    assert.equal(user_id, alice);
    // Quick flow: paid, filled in, published directly without the optional review steps.
    await db.query("UPDATE public.invitations SET personalization=$2::jsonb WHERE id=$1", [paid.invitationId, JSON.stringify(complete)]);
    const quick = await api.publish(admin, linked.id, { version: paid.version });
    assert.equal(quick.productionStatus, "PUBLISHED");
    assert.match(quick.slug, /^arka-nara-[a-z2-9]{6}$/, "names from the invitation when no slug is given");
    assert.equal(quick.approvedAt, null);
  });

  await t.test("lists filter by payment and production state and search contacts", async () => {
    const all = await api.list(admin, schemas.list.parse({}));
    assert.equal(all.meta.total, 4);
    const unpaid = await api.list(admin, schemas.list.parse({ paymentStatus: "UNPAID" }));
    assert.equal(unpaid.meta.total, 1);
    const published = await api.list(admin, schemas.list.parse({ productionStatus: "PUBLISHED" }));
    assert.equal(published.data.length, 2);
    const found = await api.list(admin, schemas.list.parse({ search: "6281234567890" }));
    assert.equal(found.meta.total, 4);
    const audit = await one(db, "SELECT count(*)::int AS n FROM public.audit_logs WHERE action IN ('CREATE_MANUAL_ORDER','VERIFY_MANUAL_PAYMENT','PUBLISH_MANUAL_ORDER','CANCEL_MANUAL_ORDER')");
    assert.ok(audit.n >= 9);
  });
});
