import assert from "node:assert/strict";
import { test } from "node:test";
import { createExtensionApi } from "../../src/lib/server/user-api/extension.mjs";
import { notificationSignature } from "../../src/lib/server/user-api/midtrans.mjs";
import { createPaymentService } from "../../src/lib/server/user-api/payments.mjs";
import { alice, createDatabase, createTestApi, one, purchase } from "./setup.mjs";

const day = 24 * 60 * 60 * 1000;
const serverKey = "SB-Mid-server-test-key";

// Midtrans reports Asia/Jakarta wall-clock times.
const jakartaNow = () => new Date(Date.now() + 7 * 60 * 60 * 1000 - 60_000).toISOString().slice(0, 19).replace("T", " ");

function settlement(orderId, amount) {
  const body = { order_id: orderId, transaction_id: "tx-" + orderId, transaction_status: "settlement", status_code: "200",
    gross_amount: amount + ".00", payment_type: "bank_transfer", currency: "IDR", transaction_time: jakartaNow(),
    settlement_time: jakartaNow() };
  return { ...body, signature_key: notificationSignature(body, serverKey) };
}

test("§12 duration extension", async t => {
  const db = await createDatabase();
  t.after(() => db.close());
  const call = createTestApi(db, ({ transact }) => ({ extension: createExtensionApi({ transact }) }));
  const transactions = new Map();
  const errors = [];
  const gateway = {
    serverKey,
    async createTransaction(input) { return { token: "snap-" + input.orderId, redirectUrl: "https://app.sandbox.midtrans.com/snap/" + input.orderId }; },
    async status(orderId) { return transactions.get(orderId) ?? null; },
  };
  const payments = createPaymentService({ transact: work => db.transaction(work), gateway, log: { error: message => errors.push(message) },
    finishUrl: () => "https://temuaku.test/dashboard" });
  const actor = { id: alice, email: "alice@temuaku.test", name: "Alice", emailVerified: true };
  const pay = async orderId => {
    await payments.startPayment(actor, orderId);
    const order = await one(db, "SELECT merchant_order_ref, amount_idr FROM public.orders WHERE id=$1", [orderId]);
    transactions.set(order.merchant_order_ref + "-1", settlement(order.merchant_order_ref + "-1", order.amount_idr));
    return payments.refreshOrder(actor, orderId);
  };
  const quoteOf = async (id, query = "") => (await call("GET", "invitations/" + id + "/extension/quote" + query, { status: 200 })).json.data;
  const invitation = id => one(db, "SELECT * FROM public.invitations WHERE id=$1", [id]);

  const live = await purchase(db, alice);
  await db.query("SELECT public.publish_invitation($1,$2,clock_timestamp(),'arka-nara')", [live.invitationId, alice]);
  const before = await invitation(live.invitationId);

  await t.test("quote explains why an extension is unavailable", async () => {
    assert.equal((await quoteOf(live.invitationId)).reason, "EXTENSION_UNAVAILABLE");
    await db.query("UPDATE public.bundles SET extension_enabled=true, extension_price=49000 WHERE id=$1", [live.bundle]);
    const draft = await purchase(db, alice);
    const quote = await quoteOf(draft.invitationId);
    assert.deepEqual([quote.eligible, quote.reason], [false, "NOT_PUBLISHED"]);
    assert.equal((await call("GET", "invitations/" + live.invitationId + "/extension/quote", { token: "bob.verified.token" })).status, 404);
  });

  await t.test("quote prices from the bundle with an optional voucher and projects the new expiry", async () => {
    await db.query(`INSERT INTO public.vouchers (code, discount_type, value, valid_from, valid_until, usage_limit, per_user_limit, eligibility, status)
      VALUES ('PANJANG10','PERCENT',10, now() - interval '1 day', now() + interval '1 day', 10, 1, '{}', 'ACTIVE')`);
    const quote = await quoteOf(live.invitationId, "?voucherCode=panjang10");
    assert.deepEqual([quote.eligible, quote.price, quote.discount, quote.amount, quote.durationDays], [true, "49000", "4900", "44100", 7]);
    assert.equal(Date.parse(quote.projectedExpiredAt), before.expired_at.getTime() + 7 * day);
    assert.equal(quote.republishRequired, false);
    const posted = await call("POST", "invitations/" + live.invitationId + "/extension/quote", { body: { voucherCode: "PANJANG10" }, status: 200 });
    assert.equal(posted.json.data.amount, "44100");
    assert.equal((await call("GET", "invitations/" + live.invitationId + "/extension/quote?voucherCode=%3Cx%3E")).status, 422);
  });

  let order;
  await t.test("order creation: verified, idempotent, one pending extension per invitation", async () => {
    const path = "invitations/" + live.invitationId + "/extension/orders";
    assert.equal((await call("POST", path, { body: {} })).status, 422, "idempotency key required");
    assert.equal((await call("POST", path, { token: "alice.unverified.token", body: { idempotencyKey: "ext-key-0001" } })).status, 403);
    const first = await call("POST", path, { body: { idempotencyKey: "ext-key-0001" }, status: 201 });
    order = first.json.data;
    assert.deepEqual([order.type, order.extendsInvitationId, order.amount, order.durationDays], ["EXTENSION", live.invitationId, "49000", 7]);
    const replay = await call("POST", path, { body: { idempotencyKey: "ext-key-0001" }, status: 200 });
    assert.equal(replay.json.data.id, order.id);
    const second = await call("POST", path, { body: { idempotencyKey: "ext-key-0002" } });
    assert.deepEqual([second.status, second.json.error.code, second.json.error.fields.orderId], [409, "PAYMENT_PENDING", order.id]);
    assert.equal((await quoteOf(live.invitationId)).pendingOrderId, order.id);
  });

  await t.test("verified payment applies the extension once; slug, first publication and visibility are kept", async () => {
    const result = await pay(order.id);
    assert.equal(result.status, "PAID");
    const after = await invitation(live.invitationId);
    assert.ok(after.expired_at.getTime() >= before.expired_at.getTime() + 7 * day);
    assert.deepEqual([after.slug, after.first_published_at.getTime(), after.is_published, after.status],
      [before.slug, before.first_published_at.getTime(), true, "ACTIVE"]);
    await payments.refreshOrder(actor, order.id);
    const { rows } = await db.query("SELECT 1 FROM public.entitlement_events WHERE invitation_id=$1 AND event_type='EXTENDED'", [live.invitationId]);
    assert.equal(rows.length, 1);
    assert.equal((await invitation(live.invitationId)).expired_at.getTime(), after.expired_at.getTime());
  });

  await t.test("an expired invitation extends from now and returns unpublished", async () => {
    const old = await purchase(db, alice, { paidAt: new Date(Date.now() - 30 * day).toISOString() });
    await db.query("SELECT public.publish_invitation($1,$2,$3,'lama')", [old.invitationId, alice, new Date(Date.now() - 29 * day).toISOString()]);
    await db.query("SELECT public.expire_invitations()");
    const quote = await quoteOf(old.invitationId);
    assert.deepEqual([quote.eligible, quote.republishRequired], [true, true]);
    assert.ok(Math.abs(Date.parse(quote.projectedExpiredAt) - (Date.now() + 7 * day)) < 60_000);
    const created = await call("POST", "invitations/" + old.invitationId + "/extension/orders", { body: { idempotencyKey: "ext-key-0003" }, status: 201 });
    await pay(created.json.data.id);
    const after = await invitation(old.invitationId);
    assert.deepEqual([after.status, after.is_published], ["ACTIVE", false]);
    assert.ok(after.expired_at.getTime() > Date.now() + 6 * day);
    assert.equal(after.purge_at, null);
  });

  await t.test("a paid extension for an invitation trashed meanwhile is kept for manual review", async () => {
    const other = await purchase(db, alice);
    await db.query("SELECT public.publish_invitation($1,$2,clock_timestamp(),'lain')", [other.invitationId, alice]);
    const created = await call("POST", "invitations/" + other.invitationId + "/extension/orders", { body: { idempotencyKey: "ext-key-0004" }, status: 201 });
    const expiry = (await invitation(other.invitationId)).expired_at.getTime();
    await db.query("SELECT public.trash_invitation($1,$2)", [other.invitationId, alice]);
    await pay(created.json.data.id);
    assert.equal((await one(db, "SELECT status FROM public.orders WHERE id=$1", [created.json.data.id])).status, "PAID");
    assert.equal((await invitation(other.invitationId)).expired_at.getTime(), expiry);
    assert.ok(errors.includes("paid extension not applied; manual review"));
    const quote = await quoteOf(other.invitationId);
    assert.deepEqual([quote.eligible, quote.reason], [false, "NOT_RETAINED"]);
  });

  await t.test("other customers cannot extend someone else's invitation", async () => {
    const response = await call("POST", "invitations/" + live.invitationId + "/extension/orders",
      { token: "bob.verified.token", body: { idempotencyKey: "ext-key-0005" } });
    assert.equal(response.status, 404);
  });
});
