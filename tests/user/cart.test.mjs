import assert from "node:assert/strict";
import { test } from "node:test";
import { createCartApi, maxCartItems } from "../../src/lib/server/user-api/cart.mjs";
import { createCheckoutApi } from "../../src/lib/server/user-api/checkout.mjs";
import { notificationSignature } from "../../src/lib/server/user-api/midtrans.mjs";
import { createOrderApi } from "../../src/lib/server/user-api/orders.mjs";
import { createPaymentService } from "../../src/lib/server/user-api/payments.mjs";
import { alice, catalogItems, createDatabase, createTestApi, one } from "./setup.mjs";

const serverKey = "SB-Mid-server-test-key";

function transaction(orderId, status, amount) {
  const body = { order_id: orderId, transaction_id: "tx-" + orderId, transaction_status: status, status_code: status === "settlement" ? "200" : "201",
    gross_amount: amount + ".00", payment_type: "bank_transfer", currency: "IDR", transaction_time: "2026-12-01 10:00:00",
    ...(status === "settlement" && { settlement_time: "2026-12-01 10:05:00" }) };
  return { ...body, signature_key: notificationSignature(body, serverKey) };
}

function fakeGateway() {
  const transactions = new Map();
  return {
    serverKey, transactions, environment: "sandbox",
    async createTransaction(input) {
      return { token: "snap-" + input.orderId, redirectUrl: "https://app.sandbox.midtrans.com/snap/v4/redirection/" + input.orderId };
    },
    async status(orderId) { return transactions.get(orderId) ?? null; },
    async cancel() { return { statusCode: "412" }; },
  };
}

test("Payment Recovery & Cart PRD v1.1: cart, checkout from the cart and Bayar ulang", async t => {
  const db = await createDatabase();
  t.after(() => db.close());
  const gateway = fakeGateway();
  const payments = createPaymentService({ transact: work => db.transaction(work), gateway, log: { error() {} } });
  const call = createTestApi(db, ({ transact }) => ({
    cart: createCartApi({ transact, storageOrigin: "https://storage.temuaku.test" }),
    checkout: createCheckoutApi({ transact, payments }),
    orders: createOrderApi({ transact, publicUrl: slug => "https://temuaku.test/" + slug }),
  }));
  const bob = { token: "bob.verified.token" };
  const { bundle, templates } = await catalogItems(db);
  const templateId = (await one(db, "SELECT id FROM public.published_catalog WHERE version_id=$1", [templates[0].version_id])).id;
  const otherTemplate = (await one(db, "SELECT id FROM public.published_catalog WHERE version_id=$1", [templates[1].version_id])).id;
  const { id: premium } = await one(db, `INSERT INTO public.bundles (name, slug, description, price, duration_days, activation_window_days,
      max_photos, max_music_size, features) VALUES ('Premium','premium','Premium',149000,30,30,8,5000000,'{}') RETURNING id`);
  await db.query("INSERT INTO public.template_bundles (template_id, bundle_id) VALUES ($1,$2)", [templateId, premium]);
  const paySettled = async order => {
    await call("POST", `orders/${order.id}/payment`, { status: 200 });
    const ref = (await one(db, "SELECT attempt_ref FROM public.payment_attempts WHERE order_id=$1 ORDER BY attempt_number DESC LIMIT 1", [order.id])).attempt_ref;
    gateway.transactions.set(ref, transaction(ref, "settlement", order.amount));
    return (await call("POST", `orders/${order.id}/payment/refresh`, { status: 200 })).json.data;
  };

  let line;
  await t.test("customers keep a cart: add, no duplicates, change bundle with a revision, owner only", async () => {
    assert.equal((await call("GET", "cart", { token: null })).status, 401);
    const empty = await call("GET", "cart", { status: 200 });
    assert.deepEqual([empty.json.data.count, empty.json.data.estimatedTotal, empty.json.data.items], [0, "0", []]);

    const added = await call("POST", "cart/items", { body: { templateId, bundleId: bundle }, status: 201 });
    line = added.json.data;
    assert.deepEqual([line.revision, line.count], [1, 1]);
    const duplicate = await call("POST", "cart/items", { body: { templateId, bundleId: bundle } });
    assert.deepEqual([duplicate.status, duplicate.json.error.code, duplicate.json.error.fields.itemId], [409, "ALREADY_IN_CART", line.id]);
    // The same design with another bundle is a different line.
    const second = (await call("POST", "cart/items", { body: { templateId, bundleId: premium }, status: 201 })).json.data;
    const unknown = await call("POST", "cart/items", { body: { templateId: crypto.randomUUID(), bundleId: bundle } });
    assert.deepEqual([unknown.status, unknown.json.error.code], [422, "ITEM_UNAVAILABLE"]);
    assert.equal((await call("POST", "cart/items", { body: { templateId, bundleId: bundle, price: 1 } })).status, 422);

    const view = (await call("GET", "cart", { status: 200 })).json.data;
    assert.equal(view.count, 2);
    assert.equal(view.estimatedTotal, "248000");
    const first = view.items.find(item => item.id === line.id);
    assert.equal(first.available, true);
    assert.equal(first.template.slug, templates[0].slug);
    assert.deepEqual(first.bundleOptions.map(option => [option.name, option.price]), [["Basic", "99000"], ["Premium", "149000"]]);
    assert.equal((await call("GET", "cart/count", { status: 200 })).json.data.count, 2);

    // Switching to a bundle that is already a line of this design is refused; a stale revision too.
    const clash = await call("PATCH", `cart/items/${line.id}`, { body: { bundleId: premium, revision: 1 } });
    assert.deepEqual([clash.status, clash.json.error.code], [409, "ALREADY_IN_CART"]);
    await call("DELETE", `cart/items/${second.id}`, { status: 200 });
    const changed = await call("PATCH", `cart/items/${line.id}`, { body: { bundleId: premium, revision: 1 }, status: 200 });
    assert.equal(changed.json.data.revision, 2);
    const stale = await call("PATCH", `cart/items/${line.id}`, { body: { bundleId: bundle, revision: 1 } });
    assert.deepEqual([stale.status, stale.json.error.code], [409, "STALE_REVISION"]);
    line = (await call("PATCH", `cart/items/${line.id}`, { body: { bundleId: bundle, revision: 2 }, status: 200 })).json.data;
    assert.equal(line.revision, 3);

    // Another customer sees an empty cart and cannot touch this one.
    assert.equal((await call("GET", "cart", { ...bob, status: 200 })).json.data.count, 0);
    assert.equal((await call("DELETE", `cart/items/${line.id}`, bob)).status, 404);
    assert.equal((await call("PATCH", `cart/items/${line.id}`, { ...bob, body: { bundleId: premium, revision: 3 } })).status, 404);

    // An unpublished bundle link makes the line unavailable instead of silently changing it.
    await db.query("UPDATE public.template_bundles SET is_active=false WHERE template_id=$1 AND bundle_id=$2", [templateId, bundle]);
    const hidden = (await call("GET", "cart", { status: 200 })).json.data.items[0];
    assert.deepEqual([hidden.available, hidden.estimatedPrice, hidden.template.thumbnailUrl], [false, null, null]);
    await db.query("UPDATE public.template_bundles SET is_active=true WHERE template_id=$1 AND bundle_id=$2", [templateId, bundle]);
  });

  await t.test("the cart has a size limit", async () => {
    const cart = (await one(db, "SELECT id FROM public.carts WHERE user_id=$1", [alice])).id;
    // Fill up with direct rows (one line per template + bundle), then the API refuses one more.
    for (let index = 1; index < maxCartItems; index++) {
      const { id: extra } = await one(db, `INSERT INTO public.bundles (name, slug, description, price, duration_days, activation_window_days,
        max_photos, max_music_size, features) VALUES ($1,$1,'x',1000,7,7,4,1000,'{}') RETURNING id`, ["extra-" + index]);
      await db.query("INSERT INTO public.cart_items (cart_id, template_id, bundle_id) VALUES ($1,$2,$3)", [cart, templateId, extra]);
    }
    const full = await call("POST", "cart/items", { body: { templateId: otherTemplate, bundleId: bundle } });
    assert.deepEqual([full.status, full.json.error.code], [422, "LIMIT_REACHED"]);
    await db.query("DELETE FROM public.cart_items WHERE cart_id=$1 AND id<>$2", [cart, line.id]);
  });

  await t.test("checkout from the cart: the line goes after a verified payment, a line being paid is locked", async () => {
    const mismatch = await call("POST", "orders", { body: { templateId, bundleId: premium, cartItemId: line.id, idempotencyKey: "cart-order-0001" } });
    assert.deepEqual([mismatch.status, mismatch.json.error.code], [409, "STALE_REVISION"]);
    assert.equal((await call("POST", "orders", { ...bob, body: { templateId, bundleId: bundle, cartItemId: line.id, idempotencyKey: "cart-order-0002" } })).status, 404);

    const order = (await call("POST", "orders", { body: { templateId, bundleId: bundle, cartItemId: line.id, idempotencyKey: "cart-order-0003" }, status: 201 })).json.data;
    // Starting checkout does not empty the cart.
    assert.equal((await call("GET", "cart/count", { status: 200 })).json.data.count, 1);
    assert.equal((await paySettled(order)).status, "PAID");
    assert.equal((await call("GET", "cart/count", { status: 200 })).json.data.count, 0);

    // Cart-first (PRD v1.2): while a line is being paid for it cannot be changed, removed or checked out again, and
    // paying it removes only that line.
    const kept = (await call("POST", "cart/items", { body: { templateId, bundleId: bundle }, status: 201 })).json.data;
    const other = (await call("POST", "cart/items", { body: { templateId, bundleId: premium }, status: 201 })).json.data;
    const second = (await call("POST", "orders", { body: { templateId, bundleId: bundle, cartItemId: kept.id, idempotencyKey: "cart-order-0004" }, status: 201 })).json.data;
    const locked = await call("PATCH", `cart/items/${kept.id}`, { body: { bundleId: premium, revision: 1 } });
    assert.deepEqual([locked.status, locked.json.error.code, locked.json.error.fields.orderId], [409, "PAYMENT_ACTIVE", second.id]);
    assert.equal((await call("DELETE", `cart/items/${kept.id}`)).json.error.code, "PAYMENT_ACTIVE");
    const twice = await call("POST", "orders", { body: { templateId, bundleId: bundle, cartItemId: kept.id, idempotencyKey: "cart-order-0005" } });
    assert.deepEqual([twice.status, twice.json.error.code], [409, "PAYMENT_ACTIVE"]);
    const paying = (await call("GET", "cart", { status: 200 })).json.data.items.find(item => item.id === kept.id).payment;
    assert.deepEqual([paying.state, paying.orderId, paying.actions], ["AWAITING_PAYMENT", second.id, ["continue", "cancel"]]);
    assert.equal((await paySettled(second)).status, "PAID");
    assert.deepEqual((await call("GET", "cart", { status: 200 })).json.data.items.map(item => item.id), [other.id]);
    // Bought designs can be bought again (another invitation); paying twice never grants anything twice.
    assert.equal((await one(db, "SELECT count(*)::int AS n FROM public.invitations WHERE user_id=$1", [alice])).n, 2);
  });

  await t.test("Bayar ulang: a closed order restarts once as a new linked order; price changes need a confirmation", async () => {
    await db.query(`INSERT INTO public.vouchers (code, discount_type, value, valid_from, valid_until, usage_limit, per_user_limit, eligibility, status)
      VALUES ('ULANG10','PERCENT',10, now() - interval '1 day', now() + interval '1 day', 10, 10, '{}', 'ACTIVE')`);
    const line2 = (await call("POST", "cart/items", { ...bob, body: { templateId: otherTemplate, bundleId: bundle }, status: 201 })).json.data;
    const order = (await call("POST", "orders", { ...bob, body: { templateId: otherTemplate, bundleId: bundle, voucherCode: "ULANG10",
      cartItemId: line2.id, idempotencyKey: "bob-retry-0001" }, status: 201 })).json.data;
    assert.equal(order.amount, "89100");

    // Still payable: no restart.
    const early = await call("POST", `orders/${order.id}/retry`, { ...bob, body: { expectedAmount: "89100", idempotencyKey: "bob-retry-0002" } });
    assert.deepEqual([early.status, early.json.error.code], [409, "RETRY_NOT_ELIGIBLE"]);
    await call("POST", `orders/${order.id}/cancel`, { ...bob, status: 200 });
    let detail = (await call("GET", `orders/${order.id}`, { ...bob, status: 200 })).json.data;
    assert.deepEqual(detail.retry, { eligible: true, orderId: null, retryOfOrderId: null });
    assert.equal((await call("POST", `orders/${order.id}/retry`, { body: { expectedAmount: "89100", idempotencyKey: "alice-retry-0001" } })).status, 404);

    // The price went up since: nothing is created until the customer confirms the new total.
    await db.query("UPDATE public.bundles SET price=109000 WHERE id=$1", [bundle]);
    const changed = await call("POST", `orders/${order.id}/retry`, { ...bob, body: { expectedAmount: "89100", idempotencyKey: "bob-retry-0003" } });
    assert.deepEqual([changed.status, changed.json.error.code], [409, "PRICE_CHANGED"]);
    assert.deepEqual([changed.json.error.fields.amount, changed.json.error.fields.previousAmount, changed.json.error.fields.voucherCode],
      ["98100", "89100", "ULANG10"]);
    assert.equal((await one(db, "SELECT count(*)::int AS n FROM public.orders WHERE user_id=(SELECT id FROM public.profiles WHERE email='bob@temuaku.test')")).n, 1);

    const restarted = await call("POST", `orders/${order.id}/retry`, { ...bob, body: { expectedAmount: "98100", idempotencyKey: "bob-retry-0004" }, status: 201 });
    const retry = restarted.json.data;
    assert.notEqual(retry.id, order.id);
    assert.notEqual(retry.reference, order.reference);
    assert.deepEqual([retry.status, retry.amount, retry.voucherCode, retry.retryOfOrderId], ["PENDING", "98100", "ULANG10", order.id]);
    // Repeated or parallel requests get the same new order, never a second payable one.
    const again = await call("POST", `orders/${order.id}/retry`, { ...bob, body: { expectedAmount: "98100", idempotencyKey: "bob-retry-0005" }, status: 200 });
    assert.equal(again.json.data.id, retry.id);
    detail = (await call("GET", `orders/${order.id}`, { ...bob, status: 200 })).json.data;
    assert.deepEqual(detail.retry, { eligible: false, orderId: retry.id, retryOfOrderId: null });
    assert.equal((await call("GET", `orders/${retry.id}`, { ...bob, status: 200 })).json.data.retry.retryOfOrderId, order.id);
    // The old order and its records stay untouched.
    assert.equal((await one(db, "SELECT status FROM public.orders WHERE id=$1", [order.id])).status, "CANCELLED");

    // The restarted order still carries the cart line: paying it clears the line.
    await call("POST", `orders/${retry.id}/payment`, { ...bob, status: 200 });
    const ref = retry.reference + "-1";
    gateway.transactions.set(ref, transaction(ref, "settlement", "98100"));
    assert.equal((await call("POST", `orders/${retry.id}/payment/refresh`, { ...bob, status: 200 })).json.data.status, "PAID");
    assert.equal((await call("GET", "cart/count", { ...bob, status: 200 })).json.data.count, 0);

    // A paid order cannot be restarted.
    const paid = await call("POST", `orders/${retry.id}/retry`, { ...bob, body: { expectedAmount: "98100", idempotencyKey: "bob-retry-0006" } });
    assert.deepEqual([paid.status, paid.json.error.code], [409, "RETRY_NOT_ELIGIBLE"]);
  });

  await t.test("a voucher that no longer applies is dropped and shown as a price change", async () => {
    const order = (await call("POST", "orders", { body: { templateId: otherTemplate, bundleId: bundle, voucherCode: "ULANG10", idempotencyKey: "alice-retry-0002" }, status: 201 })).json.data;
    await call("POST", `orders/${order.id}/cancel`, { status: 200 });
    await db.query("UPDATE public.vouchers SET valid_until = now() - interval '1 second' WHERE code='ULANG10'");
    const changed = await call("POST", `orders/${order.id}/retry`, { body: { expectedAmount: order.amount, idempotencyKey: "alice-retry-0003" } });
    assert.deepEqual([changed.status, changed.json.error.code, changed.json.error.fields.voucherDropped, changed.json.error.fields.amount],
      [409, "PRICE_CHANGED", true, "109000"]);
    const retry = (await call("POST", `orders/${order.id}/retry`, { body: { expectedAmount: "109000", idempotencyKey: "alice-retry-0004" }, status: 201 })).json.data;
    assert.deepEqual([retry.amount, retry.voucherCode], ["109000", null]);
  });

  await t.test("cart-first (PRD v1.2): Beli Sekarang goes through the cart, failures come back unpaid, history shows paid orders", async () => {
    // "Beli Sekarang" (no cart line given): the offer is put in the cart and the order is tied to it.
    const direct = (await call("POST", "orders", { ...bob, body: { templateId, bundleId: premium, idempotencyKey: "bob-direct-0001" }, status: 201 })).json.data;
    let view = (await call("GET", "cart", { ...bob, status: 200 })).json.data;
    assert.equal(view.count, 1);
    let [line] = view.items;
    assert.deepEqual([line.payment.state, line.payment.orderId, line.payment.actions], ["AWAITING_PAYMENT", direct.id, ["continue", "cancel"]]);

    // Cancelled: the line is unpaid again and shows the last outcome; the next checkout of the line restarts that order.
    await call("POST", `orders/${direct.id}/cancel`, { ...bob, status: 200 });
    view = (await call("GET", "cart", { ...bob, status: 200 })).json.data;
    [line] = view.items;
    assert.deepEqual([line.payment.state, line.payment.lastOutcome, line.payment.orderId, line.payment.actions],
      ["UNPAID", "CANCELLED", direct.id, ["checkout", "edit", "delete"]]);
    assert.deepEqual(view.orders, []);
    const next = (await call("POST", "orders", { ...bob, body: { templateId, bundleId: premium, cartItemId: line.id, idempotencyKey: "bob-direct-0002" }, status: 201 })).json.data;
    assert.equal(next.retryOfOrderId, direct.id);

    // Purchase history lists only orders that were paid; every order stays available with scope=all.
    const history = (await call("GET", "orders", { ...bob, status: 200 })).json.data;
    assert.ok(history.length > 0 && history.every(order => ["PAID", "REFUNDED"].includes(order.status)));
    const all = (await call("GET", "orders?scope=all", { ...bob, status: 200 })).json.data.map(order => order.id);
    assert.ok(all.includes(direct.id) && all.includes(next.id));

    // An unpaid order that is not tied to the cart (made before cart-first) is listed with the cart: continue or
    // cancel while pending, then put back in the cart.
    const { id: bobId } = await one(db, "SELECT id FROM public.profiles WHERE email='bob@temuaku.test'");
    const { id: legacy } = await one(db, "SELECT public.create_order($1,'PURCHASE',$2,$3,$4,NULL,NULL) AS id",
      [bobId, "TMK-LEGACY-0001", templates[1].version_id, bundle]);
    view = (await call("GET", "cart", { ...bob, status: 200 })).json.data;
    assert.deepEqual(view.orders.map(order => [order.id, order.state, order.actions]), [[legacy, "AWAITING_PAYMENT", ["continue", "cancel"]]]);
    await call("POST", `orders/${legacy}/cancel`, { ...bob, status: 200 });
    view = (await call("GET", "cart", { ...bob, status: 200 })).json.data;
    assert.deepEqual(view.orders.map(order => [order.id, order.state, order.lastOutcome, order.actions]), [[legacy, "UNPAID", "CANCELLED", ["restore"]]]);
    assert.equal((await call("POST", "cart/restore", { body: { orderId: legacy } })).status, 404);
    const restored = (await call("POST", "cart/restore", { ...bob, body: { orderId: legacy }, status: 200 })).json.data;
    assert.equal(restored.restored, true);
    view = (await call("GET", "cart", { ...bob, status: 200 })).json.data;
    assert.deepEqual(view.orders, []);
    const back = view.items.find(item => item.id === restored.itemId);
    assert.deepEqual([back.template.id, back.payment.lastOutcome, back.payment.orderId], [otherTemplate, "CANCELLED", legacy]);
    assert.deepEqual((await call("POST", "cart/restore", { ...bob, body: { orderId: legacy }, status: 200 })).json.data, { itemId: restored.itemId, restored: false });
  });
});
