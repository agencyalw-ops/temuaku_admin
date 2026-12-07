import assert from "node:assert/strict";
import { test } from "node:test";
import { createCheckoutApi } from "../../src/lib/server/user-api/checkout.mjs";
import { coupleNames, derivedState, invitationActions } from "../../src/lib/server/user-api/invitations.mjs";
import { createInvitationApi } from "../../src/lib/server/user-api/invitations.mjs";
import { createOrderApi } from "../../src/lib/server/user-api/orders.mjs";
import { alice, bob, catalogItems, createDatabase, createTestApi, one, purchase } from "./setup.mjs";

const publicUrl = slug => "https://temuaku.test/" + slug;

test("§07 dashboard, purchase history and invitations", async t => {
  const db = await createDatabase();
  t.after(() => db.close());
  const call = createTestApi(db, ({ transact }) => ({
    checkout: createCheckoutApi({ transact, payments: null }),
    orders: createOrderApi({ transact, publicUrl }),
    invitations: createInvitationApi({ transact, publicUrl }),
  }));
  const first = await purchase(db, alice);
  const second = await purchase(db, alice, { template: 1 });
  const foreign = await purchase(db, bob);
  const { bundle, templates } = await catalogItems(db);
  const { id: templateId } = await one(db, "SELECT id FROM public.published_catalog WHERE version_id=$1", [templates[0].version_id]);
  const pending = (await call("POST", "orders", { body: { templateId, bundleId: bundle, idempotencyKey: "pending-order-1" }, status: 201 })).json.data;

  await t.test("customers only see their own orders and invitations", async () => {
    // Purchase history (default) lists paid orders only (Cart-first PRD v1.2); scope=all lists every order.
    const orders = (await call("GET", "orders", { status: 200 })).json;
    assert.equal(orders.meta.total, 2);
    assert.ok(orders.data.every(order => order.id !== pending.id));
    assert.equal((await call("GET", "orders?scope=all", { status: 200 })).json.meta.total, 3);
    assert.ok(orders.data.every(order => order.id !== foreign.orderId));
    assert.equal((await call("GET", "orders/" + foreign.orderId)).status, 404);
    assert.equal((await call("GET", "orders/" + foreign.orderId + "/invoice")).status, 404);
    assert.equal((await call("GET", "invitations/" + foreign.invitationId)).status, 404);
    assert.equal((await call("GET", "invitations/not-a-uuid")).status, 404);
    const invitations = (await call("GET", "invitations", { status: 200 })).json;
    assert.deepEqual(invitations.data.map(row => row.id).sort(), [first.invitationId, second.invitationId].sort());
    assert.equal((await call("GET", "orders?status=PENDING&scope=all", { status: 200 })).json.data[0].id, pending.id);
    assert.equal((await call("GET", "orders?status=WHATEVER")).status, 422);
  });

  await t.test("a draft counts down to its activation deadline, not the active duration", async () => {
    const { json } = await call("GET", "invitations/" + first.invitationId, { status: 200 });
    const view = json.data;
    assert.equal(view.state, "DRAFT");
    assert.equal(view.countdown.kind, "ACTIVATION");
    assert.equal(new Date(view.countdown.until).getTime(), new Date(view.activationDeadline).getTime());
    assert.equal(view.publicUrl, null);
    assert.equal(view.actions.publish.allowed, true);
    assert.equal(view.actions.refund.allowed, true);
    assert.deepEqual([view.actions.extend.allowed, view.actions.extend.reason], [false, "NOT_PUBLISHED"]);
    assert.deepEqual(view.photos, { used: 0, max: 4 });
    assert.equal(view.bundle.durationDays, 7);
    assert.ok(view.serverNow);
  });

  await t.test("published invitations expose their public URL and the active countdown", async () => {
    await db.query("UPDATE public.invitations SET slug='alice-bima', personalization='{\"groom_name\":\"Bima\",\"bride_name\":\"Alice\"}' WHERE id=$1", [first.invitationId]);
    await db.query("SELECT public.publish_invitation($1,$2)", [first.invitationId, alice]);
    const view = (await call("GET", "invitations/" + first.invitationId, { status: 200 })).json.data;
    assert.equal(view.state, "PUBLISHED");
    assert.equal(view.title, "Bima & Alice");
    assert.equal(view.publicUrl, "https://temuaku.test/alice-bima");
    assert.equal(view.countdown.kind, "ACTIVE");
    assert.deepEqual([view.actions.refund.allowed, view.actions.refund.reason], [false, "ALREADY_PUBLISHED"]);
    await db.query("SELECT public.unpublish_invitation($1,$2)", [first.invitationId, alice]);
    const hidden = (await call("GET", "invitations/" + first.invitationId, { status: 200 })).json.data;
    assert.deepEqual([hidden.state, hidden.publicUrl, hidden.actions.publish.allowed], ["UNPUBLISHED", null, true]);
  });

  await t.test("history keeps snapshot labels after the template leaves the catalog", async () => {
    const { rows: [template] } = await db.query(
      "SELECT t.id, t.name FROM public.templates t JOIN public.template_versions v ON v.template_id=t.id WHERE v.id=$1", [second.versionId]);
    await db.query("UPDATE public.templates SET name='Nama Baru' WHERE id=$1", [template.id]);
    const order = (await call("GET", "orders/" + second.orderId, { status: 200 })).json.data;
    assert.equal(order.templateName, template.name);
    assert.equal(order.payment.verified.status, "VERIFIED");
    assert.equal(order.invitation.id, second.invitationId);
    assert.equal(order.invoiceAvailable, true);
    assert.equal(order.terms.maxPhotos, 4);
  });

  await t.test("invoices only for verified paid orders, without invented tax", async () => {
    const paid = (await call("GET", "orders/" + first.orderId + "/invoice", { status: 200 })).json.data;
    assert.equal(paid.number, first.reference);
    assert.equal(paid.total, "99000");
    assert.equal(paid.customer.email, "alice@temuaku.test");
    assert.equal(JSON.stringify(paid).includes("tax"), false);
    const unpaid = await call("GET", "orders/" + pending.id + "/invoice");
    assert.deepEqual([unpaid.status, unpaid.json.error.code], [409, "INVALID_STATE"]);
  });

  await t.test("dashboard aggregates only the owner's data and returns serverNow", async () => {
    const { json } = await call("GET", "dashboard", { status: 200 });
    assert.equal(json.data.counts.total, 2);
    assert.equal(json.data.counts.UNPUBLISHED, 1);
    assert.equal(json.data.counts.DRAFT, 1);
    assert.equal(json.data.pendingOrders.length, 1);
    assert.equal(json.data.timezone, "Asia/Jakarta");
    assert.ok(Date.parse(json.data.serverNow));
    assert.ok(!JSON.stringify(json).includes(foreign.invitationId));
    const unverified = await call("GET", "dashboard", { token: "alice.unverified.token", status: 200 });
    assert.equal(unverified.json.data.profile.emailVerified, false);
  });

  await t.test("derived state follows the server clock even before jobs run", () => {
    const base = { status: "ACTIVE", is_published: true, expired_at: "2027-01-10T00:00:00Z", activation_deadline: "2027-01-01T00:00:00Z",
      template_status: "PUBLISHED", extension_available: true, first_published_at: "2027-01-03T00:00:00Z", refund_eligible: "0" };
    assert.equal(derivedState(base, Date.parse("2027-01-09T00:00:00Z")), "PUBLISHED");
    assert.equal(derivedState(base, Date.parse("2027-01-10T00:00:00Z")), "EXPIRED");
    assert.equal(derivedState({ ...base, status: "DRAFT", first_published_at: null }, Date.parse("2027-01-02T00:00:00Z")), "ACTIVATION_EXPIRED");
    assert.equal(derivedState({ ...base, deleted_at: "2027-01-05T00:00:00Z" }, Date.parse("2027-01-06T00:00:00Z")), "TRASHED");
    const removed = invitationActions({ ...base, template_status: "REMOVED" }, Date.parse("2027-01-11T00:00:00Z"));
    assert.deepEqual([removed.state, removed.actions.extend.reason, removed.actions.publish.reason], ["EXPIRED", "TEMPLATE_REMOVED", "EXPIRED"]);
    const refunding = invitationActions({ ...base, status: "DRAFT", first_published_at: null, refund_status: "REQUESTED" }, Date.parse("2026-12-30T00:00:00Z"));
    assert.equal(refunding.actions.publish.reason, "REFUND_IN_PROGRESS");
    assert.deepEqual(coupleNames({ bride_name: "Nara", groom_name: "Arka", venue: "x" }), ["Arka", "Nara"]);
  });
});
