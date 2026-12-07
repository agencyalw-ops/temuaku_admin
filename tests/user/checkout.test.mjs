import assert from "node:assert/strict";
import { test } from "node:test";
import { createCheckoutApi, createWebhookApi, merchantReference } from "../../src/lib/server/user-api/checkout.mjs";
import { userHttp } from "../../src/lib/server/user-api/http.mjs";
import { GatewayError, classifyTransaction, grossAmount, midtransConfig, notificationSignature, validSignature } from "../../src/lib/server/user-api/midtrans.mjs";
import { createPaymentService, gatewayTime } from "../../src/lib/server/user-api/payments.mjs";
import { createUserRoutes } from "../../src/lib/server/user-api/routes.mjs";
import { alice, bob, catalogItems, createDatabase, createTestApi, one } from "./setup.mjs";

const serverKey = "SB-Mid-server-test-key";

function fakeGateway() {
  const transactions = new Map();
  const created = [];
  const cancelled = [];
  let mode = "ok";
  return {
    serverKey, transactions, created, cancelled, environment: "sandbox", clientKey: "SB-Mid-client-test",
    set mode(value) { mode = value; },
    async createTransaction(input) {
      created.push(input);
      if (mode === "timeout") throw new GatewayError("ambiguous", "timeout");
      if (mode === "rejected") throw new GatewayError("rejected", "bad request", 400);
      return { token: "snap-" + input.orderId, redirectUrl: "https://app.sandbox.midtrans.com/snap/v4/redirection/" + input.orderId };
    },
    async status(orderId) {
      if (mode === "status-down") throw new GatewayError("ambiguous", "down");
      return transactions.get(orderId) ?? null;
    },
    async cancel(orderId) {
      cancelled.push(orderId);
      const current = transactions.get(orderId);
      if (mode === "uncancellable" || !current || current.transaction_status !== "pending") return { statusCode: "412" };
      transactions.set(orderId, transaction(orderId, "cancel", grossAmount(current.gross_amount)));
      return { statusCode: "200", transactionStatus: "cancel" };
    },
  };
}

function transaction(orderId, status, amount, extra = {}) {
  const body = { order_id: orderId, transaction_id: "tx-" + orderId, transaction_status: status, status_code: status === "settlement" ? "200" : "201",
    gross_amount: amount + ".00", payment_type: "bank_transfer", currency: "IDR", transaction_time: "2026-12-01 10:00:00",
    ...(status === "settlement" && { settlement_time: "2026-12-01 10:05:00" }), ...extra };
  return { ...body, signature_key: notificationSignature(body, serverKey) };
}

test("§06 checkout, Midtrans Snap payment, webhook and reconciliation", async t => {
  const db = await createDatabase();
  t.after(() => db.close());
  const gateway = fakeGateway();
  const quiet = { error() {} };
  const payments = createPaymentService({ transact: work => db.transaction(work), gateway, log: quiet,
    finishUrl: id => "https://temuaku.test/dashboard?order=" + id });
  const call = createTestApi(db, ({ transact }) => ({ checkout: createCheckoutApi({ transact, payments }) }));
  const webhookHandle = userHttp({ routes: createUserRoutes({ webhook: createWebhookApi({ payments }) }),
    allowedOrigins: () => new Set(), sameOrigin: () => "https://api.temuaku.test", authenticate: async () => { throw new Error("no auth"); } });
  const webhook = async body => {
    const response = await webhookHandle(new Request("https://api.temuaku.test/api/webhooks/midtrans", {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }), ["midtrans"]);
    return response.status;
  };
  const { bundle, templates } = await catalogItems(db);
  const { id: templateId } = await one(db, "SELECT id FROM public.published_catalog WHERE version_id=$1", [templates[0].version_id]);
  const invitationsOf = async orderId => (await one(db, "SELECT count(*)::int AS n FROM public.invitations WHERE initial_order_id=$1", [orderId])).n;
  await db.query(`INSERT INTO public.vouchers (code, discount_type, value, valid_from, valid_until, usage_limit, per_user_limit, eligibility, status)
    VALUES ('HEMAT10','PERCENT',10, now() - interval '1 day', now() + interval '1 day', 1, 1, '{}', 'ACTIVE')`);

  let order;
  await t.test("quote is computed on the server; unknown offers and bad vouchers are rejected", async () => {
    const { json } = await call("POST", "checkout/quote", { body: { templateId, bundleId: bundle }, status: 200 });
    assert.deepEqual([json.data.price, json.data.discount, json.data.amount, json.data.currency], ["99000", "0", "99000", "IDR"]);
    assert.equal(json.data.versionId, templates[0].version_id);
    const discounted = await call("POST", "checkout/quote", { body: { templateId, bundleId: bundle, voucherCode: "hemat10" }, status: 200 });
    assert.deepEqual([discounted.json.data.discount, discounted.json.data.amount], ["9900", "89100"]);
    const bad = await call("POST", "checkout/quote", { body: { templateId, bundleId: bundle, voucherCode: "NOPE123" } });
    assert.deepEqual([bad.status, bad.json.error.code], [422, "INVALID_VOUCHER"]);
    const unknown = await call("POST", "checkout/quote", { body: { templateId: crypto.randomUUID(), bundleId: bundle } });
    assert.deepEqual([unknown.status, unknown.json.error.code], [422, "NOT_ELIGIBLE"]);
  });

  await t.test("orders need a verified email, ignore nothing from the browser, and are idempotent", async () => {
    const body = { templateId, bundleId: bundle, idempotencyKey: "order-key-0001" };
    assert.equal((await call("POST", "orders", { token: null, body })).status, 401);
    const unverified = await call("POST", "orders", { token: "alice.unverified.token", body });
    assert.deepEqual([unverified.status, unverified.json.error.code], [403, "EMAIL_NOT_VERIFIED"]);
    assert.equal((await call("POST", "orders", { body: { ...body, amount: 1 } })).status, 422);
    assert.equal((await call("POST", "orders", { body: { templateId, bundleId: bundle } })).status, 422);
    const first = await call("POST", "orders", { body, status: 201 });
    order = first.json.data;
    assert.deepEqual([order.status, order.amount, order.type], ["PENDING", "99000", "PURCHASE"]);
    assert.match(order.reference, /^TMK-\d{6}-[A-Z2-9]{10}$/);
    const replay = await call("POST", "orders", { body, status: 200 });
    assert.equal(replay.json.data.id, order.id);
    const conflict = await call("POST", "orders", { body: { ...body, voucherCode: "HEMAT10" } });
    assert.deepEqual([conflict.status, conflict.json.error.code], [409, "IDEMPOTENCY_CONFLICT"]);
    assert.equal((await one(db, "SELECT count(*)::int AS n FROM public.orders WHERE user_id=$1", [alice])).n, 1);
    await db.query("UPDATE public.bundles SET is_active=false WHERE id=$1", [bundle]);
    const inactive = await call("POST", "orders", { body: { ...body, idempotencyKey: "order-key-0002" } });
    assert.deepEqual([inactive.status, inactive.json.error.code], [422, "NOT_ELIGIBLE"]);
    await db.query("UPDATE public.bundles SET is_active=true WHERE id=$1", [bundle]);
  });

  await t.test("a payable Snap session is reused; other customers cannot see the order", async () => {
    const started = await call("POST", `orders/${order.id}/payment`, { body: { idempotencyKey: "pay-key-0001" }, status: 200 });
    assert.equal(started.json.data.attempt.reference, order.reference + "-1");
    assert.equal(started.json.data.attempt.token, "snap-" + order.reference + "-1");
    assert.equal(gateway.created.length, 1);
    assert.equal(gateway.created[0].amount, 99000n);
    assert.equal(gateway.created[0].customer.email, "alice@temuaku.test");
    const again = await call("POST", `orders/${order.id}/payment`, { status: 200 });
    assert.equal(again.json.data.attempt.token, started.json.data.attempt.token);
    assert.equal(gateway.created.length, 1);
    assert.equal((await call("POST", `orders/${order.id}/payment`, { token: "bob.verified.token" })).status, 404);
    assert.equal((await call("POST", `orders/${order.id}/payment/refresh`, { token: "bob.verified.token" })).status, 404);
  });

  await t.test("browser success without a verified gateway result grants nothing", async () => {
    const ref = order.reference + "-1";
    gateway.transactions.set(ref, transaction(ref, "pending", 99000));
    const refreshed = await call("POST", `orders/${order.id}/payment/refresh`, { status: 200 });
    assert.deepEqual([refreshed.json.data.status, refreshed.json.data.invitationId], ["PENDING", null]);
    assert.equal(await webhook(transaction(ref, "pending", 99000)), 200);
    assert.equal(await invitationsOf(order.id), 0);
  });

  await t.test("forged or mismatched notifications grant nothing", async () => {
    const ref = order.reference + "-1";
    const forged = { ...transaction(ref, "settlement", 99000), signature_key: "0".repeat(128) };
    assert.equal(await webhook(forged), 401);
    // Valid signature for a settlement, but the gateway status API still says pending: the API wins and the
    // notification stays open (503) so Midtrans retries.
    assert.equal(await webhook(transaction(ref, "settlement", 99000)), 503);
    assert.equal(await invitationsOf(order.id), 0);
    gateway.transactions.set(ref, transaction(ref, "settlement", 1000));
    assert.equal(await webhook(transaction(ref, "settlement", 1000)), 200);
    assert.equal(await invitationsOf(order.id), 0);
    const { rows } = await db.query("SELECT last_error FROM public.payment_events WHERE attempt_ref=$1 AND last_error IS NOT NULL", [ref]);
    assert.ok(rows.some(row => row.last_error === "AMOUNT_MISMATCH"));
  });

  await t.test("verified settlement creates exactly one draft; replays and stale events change nothing", async () => {
    const ref = order.reference + "-1";
    const settled = transaction(ref, "settlement", 99000);
    gateway.transactions.set(ref, settled);
    gateway.mode = "status-down";
    assert.equal(await webhook({ ...settled, status_message: "retry" }), 503);
    assert.equal(await invitationsOf(order.id), 0);
    gateway.mode = "ok";
    const results = await Promise.all([webhook(settled), webhook(settled), call("POST", `orders/${order.id}/payment/refresh`)]);
    assert.deepEqual(results.slice(0, 2), [200, 200]);
    assert.equal(await invitationsOf(order.id), 1);
    const paid = await one(db, "SELECT status, paid_at FROM public.orders WHERE id=$1", [order.id]);
    assert.equal(paid.status, "PAID");
    assert.equal(new Date(paid.paid_at).toISOString(), "2026-12-01T03:05:00.000Z");
    const draft = await one(db, "SELECT status, slug, activation_deadline FROM public.invitations WHERE initial_order_id=$1", [order.id]);
    assert.equal(draft.status, "DRAFT");
    assert.equal(draft.slug, null);
    assert.equal(new Date(draft.activation_deadline).toISOString(), "2026-12-11T03:05:00.000Z");
    gateway.transactions.set(ref, transaction(ref, "pending", 99000));
    assert.equal(await webhook(transaction(ref, "pending", 99000)), 200);
    assert.equal((await one(db, "SELECT status FROM public.orders WHERE id=$1", [order.id])).status, "PAID");
    assert.equal((await one(db, "SELECT status FROM public.payment_attempts WHERE attempt_ref=$1", [ref])).status, "SETTLED");
    const view = await call("POST", `orders/${order.id}/payment`, { status: 200 });
    assert.equal(view.json.data.status, "PAID");
    assert.ok(view.json.data.invitationId);
    const events = await db.query("SELECT payload_redacted FROM public.payment_events");
    assert.ok(events.rows.every(row => !("signature_key" in row.payload_redacted)));
  });

  await t.test("ambiguous Snap timeouts are reconciled before a new attempt", async () => {
    const created = await call("POST", "orders", { token: "bob.verified.token", body: { templateId, bundleId: bundle, idempotencyKey: "bob-order-0001" }, status: 201 });
    const target = created.json.data;
    gateway.mode = "timeout";
    const failed = await call("POST", `orders/${target.id}/payment`, { token: "bob.verified.token" });
    assert.deepEqual([failed.status, failed.json.error.code], [503, "PAYMENT_UNAVAILABLE"]);
    assert.equal((await one(db, "SELECT status FROM public.payment_attempts WHERE attempt_ref=$1", [target.reference + "-1"])).status, "AMBIGUOUS");
    gateway.mode = "ok";
    const retried = await call("POST", `orders/${target.id}/payment`, { token: "bob.verified.token", status: 200 });
    assert.equal(retried.json.data.attempt.reference, target.reference + "-2");
    assert.equal((await one(db, "SELECT status FROM public.payment_attempts WHERE attempt_ref=$1", [target.reference + "-1"])).status, "EXPIRED");

    // A late settlement of the abandoned attempt is still honoured once, and the open attempt is closed.
    const late = transaction(target.reference + "-1", "settlement", 99000);
    gateway.transactions.set(target.reference + "-1", late);
    assert.equal(await webhook(late), 200);
    assert.equal(await invitationsOf(target.id), 1);
    assert.equal((await one(db, "SELECT status FROM public.payment_attempts WHERE attempt_ref=$1", [target.reference + "-2"])).status, "CANCELLED");
  });

  await t.test("missing webhooks are reconciled by the scheduled check; expired orders cannot be paid", async () => {
    const created = await call("POST", "orders", { token: "bob.verified.token", body: { templateId, bundleId: bundle, idempotencyKey: "bob-order-0002" }, status: 201 });
    const target = created.json.data;
    await call("POST", `orders/${target.id}/payment`, { token: "bob.verified.token", status: 200 });
    gateway.transactions.set(target.reference + "-1", transaction(target.reference + "-1", "settlement", 99000));
    await db.query("UPDATE public.payment_attempts SET last_checked_at = now() - interval '1 hour' WHERE attempt_ref=$1", [target.reference + "-1"]);
    const summary = await payments.reconcileOpenAttempts({ olderThanMinutes: 5 });
    assert.equal(summary.outcomes.PAID, 1);
    assert.equal(await invitationsOf(target.id), 1);

    const stale = await call("POST", "orders", { token: "bob.verified.token", body: { templateId, bundleId: bundle, idempotencyKey: "bob-order-0003" }, status: 201 });
    await db.query("ALTER TABLE public.orders DISABLE TRIGGER guard_order");
    await db.query("UPDATE public.orders SET created_at = now() - interval '1 day' WHERE id=$1", [stale.json.data.id]);
    await db.query("ALTER TABLE public.orders ENABLE TRIGGER guard_order");
    const expired = await call("POST", `orders/${stale.json.data.id}/payment`, { token: "bob.verified.token" });
    assert.deepEqual([expired.status, expired.json.error.code], [409, "INVALID_STATE"]);
    // Cart-first: the line of this offer is free again only once the unpaid order is closed.
    await call("POST", `orders/${stale.json.data.id}/cancel`, { token: "bob.verified.token", status: 200 });
  });

  await t.test("changing the payment method cancels the pending transaction and opens a new Snap session", async () => {
    const bob = { token: "bob.verified.token" };
    const created = await call("POST", "orders", { ...bob, body: { templateId, bundleId: bundle, idempotencyKey: "bob-order-0004" }, status: 201 });
    const target = created.json.data;
    const first = await call("POST", `orders/${target.id}/payment`, { ...bob, status: 200 });
    // Popup data: client key and the Snap.js URL of the environment.
    assert.deepEqual(first.json.data.attempt.snap,
      { clientKey: "SB-Mid-client-test", environment: "sandbox", scriptUrl: "https://app.sandbox.midtrans.com/snap/snap.js" });
    const ref1 = target.reference + "-1";

    // No method chosen yet: the same session comes back and nothing is cancelled.
    const same = await call("POST", `orders/${target.id}/payment/change`, { ...bob, status: 200 });
    assert.equal(same.json.data.attempt.reference, ref1);
    assert.deepEqual(gateway.cancelled, []);

    // GoPay chosen (pending): cancelled at Midtrans, then a new attempt with its own Snap token.
    gateway.transactions.set(ref1, transaction(ref1, "pending", 99000, { payment_type: "gopay" }));
    const changed = await call("POST", `orders/${target.id}/payment/change`, { ...bob, status: 200 });
    assert.deepEqual(gateway.cancelled, [ref1]);
    assert.equal(changed.json.data.attempt.reference, target.reference + "-2");
    assert.equal(changed.json.data.attempt.token, "snap-" + target.reference + "-2");
    assert.equal((await one(db, "SELECT status FROM public.payment_attempts WHERE attempt_ref=$1", [ref1])).status, "CANCELLED");

    // Midtrans refuses to cancel (e.g. the method does not allow it): the order stays on that method.
    const ref2 = target.reference + "-2";
    gateway.transactions.set(ref2, transaction(ref2, "pending", 99000));
    gateway.mode = "uncancellable";
    const refused = await call("POST", `orders/${target.id}/payment/change`, bob);
    gateway.mode = "ok";
    assert.deepEqual([refused.status, refused.json.error.code], [409, "PAYMENT_PENDING"]);
    assert.equal((await one(db, "SELECT count(*)::int AS n FROM public.payment_attempts WHERE order_id=$1", [target.id])).n, 2);

    // Paid just before the change: the payment wins, nothing new is opened.
    gateway.transactions.set(ref2, transaction(ref2, "settlement", 99000));
    const paid = await call("POST", `orders/${target.id}/payment/change`, { ...bob, status: 200 });
    assert.equal(paid.json.data.status, "PAID");
    assert.equal(await invitationsOf(target.id), 1);
    assert.equal((await one(db, "SELECT count(*)::int AS n FROM public.payment_attempts WHERE order_id=$1", [target.id])).n, 2);
    assert.equal((await call("POST", `orders/${target.id}/payment/change`, { token: "alice.verified.token" })).status, 404);
  });

  await t.test("customers can cancel an unpaid order; the Midtrans transaction is cancelled first and a payment wins", async () => {
    const bob = { token: "bob.verified.token" };
    const statusOf = async id => (await one(db, "SELECT status FROM public.orders WHERE id=$1", [id])).status;
    await db.query(`INSERT INTO public.vouchers (code, discount_type, value, valid_from, valid_until, usage_limit, per_user_limit, eligibility, status)
      VALUES ('SEKALI',  'PERCENT', 10, now() - interval '1 day', now() + interval '1 day', 1, 1, '{}', 'ACTIVE')`);

    // Method chosen (VA pending): cancelled at Midtrans, then the order, the attempt and the voucher use are released.
    const withVoucher = (await call("POST", "orders", { ...bob, body: { templateId, bundleId: bundle, voucherCode: "SEKALI", idempotencyKey: "bob-cancel-0001" }, status: 201 })).json.data;
    await call("POST", `orders/${withVoucher.id}/payment`, { ...bob, status: 200 });
    const ref = withVoucher.reference + "-1";
    gateway.transactions.set(ref, transaction(ref, "pending", 89100));
    const cancelled = await call("POST", `orders/${withVoucher.id}/cancel`, { ...bob, status: 200 });
    assert.equal(cancelled.json.data.status, "CANCELLED");
    assert.ok(gateway.cancelled.includes(ref));
    assert.equal((await one(db, "SELECT status FROM public.payment_attempts WHERE attempt_ref=$1", [ref])).status, "CANCELLED");
    assert.equal((await call("POST", `orders/${withVoucher.id}/cancel`, { ...bob, status: 200 })).json.data.status, "CANCELLED");
    assert.equal((await call("POST", `orders/${withVoucher.id}/payment`, bob)).status, 409);
    const again = await call("POST", "checkout/quote", { ...bob, body: { templateId, bundleId: bundle, voucherCode: "SEKALI" }, status: 200 });
    assert.equal(again.json.data.discount, "9900");

    // Never opened for payment: cancelled without calling Midtrans.
    const plain = (await call("POST", "orders", { ...bob, body: { templateId, bundleId: bundle, idempotencyKey: "bob-cancel-0002" }, status: 201 })).json.data;
    const before = gateway.cancelled.length;
    await call("POST", `orders/${plain.id}/cancel`, { ...bob, status: 200 });
    assert.equal(await statusOf(plain.id), "CANCELLED");
    assert.equal(gateway.cancelled.length, before);

    // Midtrans refuses to cancel: the order stays payable.
    const stuck = (await call("POST", "orders", { ...bob, body: { templateId, bundleId: bundle, idempotencyKey: "bob-cancel-0003" }, status: 201 })).json.data;
    await call("POST", `orders/${stuck.id}/payment`, { ...bob, status: 200 });
    gateway.transactions.set(stuck.reference + "-1", transaction(stuck.reference + "-1", "pending", 99000));
    gateway.mode = "uncancellable";
    const refused = await call("POST", `orders/${stuck.id}/cancel`, bob);
    gateway.mode = "ok";
    assert.deepEqual([refused.status, refused.json.error.code], [409, "PAYMENT_PENDING"]);
    assert.equal(await statusOf(stuck.id), "PENDING");

    // Paid just before cancelling: the payment wins.
    gateway.transactions.set(stuck.reference + "-1", transaction(stuck.reference + "-1", "settlement", 99000));
    const paid = await call("POST", `orders/${stuck.id}/cancel`, bob);
    assert.deepEqual([paid.status, paid.json.error.code], [409, "INVALID_STATE"]);
    assert.equal(await statusOf(stuck.id), "PAID");
    assert.equal(await invitationsOf(stuck.id), 1);
    assert.equal((await call("POST", `orders/${stuck.id}/cancel`, { token: "alice.verified.token" })).status, 404);
  });

  await t.test("one running payment per cart line; pending orders per customer are bounded", async () => {
    // Same offer again while its order is unpaid: the running order is named and nothing new is created.
    const running = await call("POST", "orders", { body: { templateId, bundleId: bundle, idempotencyKey: "many-orders-0" }, status: 201 });
    const again = await call("POST", "orders", { body: { templateId, bundleId: bundle, idempotencyKey: "many-orders-1" } });
    assert.deepEqual([again.status, again.json.error.code, again.json.error.fields.orderId], [409, "PAYMENT_ACTIVE", running.json.data.id]);

    // Unpaid orders of other offers count towards the limit of five.
    const { n } = await one(db, "SELECT count(*)::int AS n FROM public.orders WHERE user_id=$1 AND status='PENDING'", [alice]);
    for (let index = n; index < 5; index++) {
      await db.query("SELECT public.create_order($1,'PURCHASE',$2,$3,$4,NULL,NULL)", [alice, "TMK-LIMIT-" + index, templates[0].version_id, bundle]);
    }
    const { id: other } = await one(db, "SELECT id FROM public.published_catalog WHERE version_id=$1", [templates[1].version_id]);
    const limited = await call("POST", "orders", { body: { templateId: other, bundleId: bundle, idempotencyKey: "many-orders-2" } });
    assert.deepEqual([limited.status, limited.json.error.code], [422, "LIMIT_REACHED"]);
  });

  await t.test("gateway helpers", () => {
    assert.equal(grossAmount("99000.00"), 99000n);
    assert.equal(grossAmount("99000.50"), null);
    assert.equal(classifyTransaction({ transaction_status: "capture", fraud_status: "challenge" }), "PENDING");
    assert.equal(classifyTransaction({ transaction_status: "capture", fraud_status: "accept" }), "PAID");
    assert.equal(classifyTransaction({ transaction_status: "settlement" }), "PAID");
    assert.equal(classifyTransaction({ transaction_status: "expire" }), "EXPIRED");
    assert.equal(validSignature(transaction("A-1", "pending", 1), serverKey), true);
    assert.equal(validSignature(transaction("A-1", "pending", 1), "SB-Mid-server-other"), false);
    assert.equal(gatewayTime("2026-12-01 10:05:00").toISOString(), "2026-12-01T03:05:00.000Z");
    const now = new Date("2026-12-01T00:00:00Z");
    assert.equal(gatewayTime("2027-01-01 00:00:00", now), now);
    assert.equal(midtransConfig({}), null);
    assert.throws(() => midtransConfig({ MIDTRANS_ENV: "production", MIDTRANS_SERVER_KEY: serverKey }));
    const signatureKeys = [serverKey];
    assert.deepEqual(midtransConfig({ MIDTRANS_SERVER_KEY: serverKey }), { environment: "sandbox", serverKey, signatureKeys });
    // Pasted with spaces, a newline or quotes.
    assert.deepEqual(midtransConfig({ MIDTRANS_ENV: " sandbox\n", MIDTRANS_SERVER_KEY: ` "${serverKey}"\n` }), { environment: "sandbox", serverKey, signatureKeys });
    assert.throws(() => midtransConfig({ MIDTRANS_SERVER_KEY: "SB-Mid-client-abc" }), /Client Key/);
    // Keys may contain characters such as "~".
    assert.equal(midtransConfig({ MIDTRANS_SERVER_KEY: "SB-Mid-server-ab~Cd~eF" }).serverKey, "SB-Mid-server-ab~Cd~eF");
    assert.throws(() => midtransConfig({ MIDTRANS_SERVER_KEY: "SB-Mid-server-ab cd" }));
    // Client key (Snap popup): optional, must belong to the same environment; a wrong one is ignored, never fatal.
    assert.equal(midtransConfig({ MIDTRANS_SERVER_KEY: serverKey, MIDTRANS_CLIENT_KEY: " SB-Mid-client-a~b " }).clientKey, "SB-Mid-client-a~b");
    assert.deepEqual(midtransConfig({ MIDTRANS_SERVER_KEY: serverKey, MIDTRANS_CLIENT_KEY: "Mid-client-prod" }),
      { environment: "sandbox", serverKey, signatureKeys, clientKeyRejected: true });
    assert.equal(midtransConfig({ MIDTRANS_SERVER_KEY: serverKey, MIDTRANS_CLIENT_KEY: serverKey }).clientKey, undefined);
    // Signature Secret Key (Midtrans, since 28 October 2026): replaces the Server Key for signatures; the previous key
    // is still accepted during a rotation; a malformed one is refused.
    assert.deepEqual(midtransConfig({ MIDTRANS_SERVER_KEY: serverKey, MIDTRANS_SIGNATURE_SECRET_KEY: " sig-new " }).signatureKeys, ["sig-new"]);
    assert.deepEqual(midtransConfig({ MIDTRANS_SERVER_KEY: serverKey, MIDTRANS_SIGNATURE_SECRET_KEY: "sig-new",
      MIDTRANS_SIGNATURE_SECRET_KEY_PREVIOUS: "sig-old" }).signatureKeys, ["sig-new", "sig-old"]);
    assert.throws(() => midtransConfig({ MIDTRANS_SERVER_KEY: serverKey, MIDTRANS_SIGNATURE_SECRET_KEY: "sig new" }));
    const signed = { order_id: "A-1", status_code: "200", gross_amount: "99000.00" };
    const byNew = { ...signed, signature_key: notificationSignature(signed, "sig-new") };
    assert.equal(validSignature(byNew, ["sig-new", "sig-old"]), true);
    assert.equal(validSignature({ ...signed, signature_key: notificationSignature(signed, "sig-old") }, ["sig-new", "sig-old"]), true);
    assert.equal(validSignature(byNew, [serverKey]), false, "the Server Key no longer verifies once the keys differ");
    assert.equal(validSignature(byNew, []), false);
    assert.ok(merchantReference().length + 3 <= 50);
    assert.ok(bob);
  });
});
