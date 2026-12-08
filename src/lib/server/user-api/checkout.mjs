// User Backend PRD §06: quote and order creation for a verified customer.
// The browser only names the template, bundle and optional voucher. Version, price, discount and entitlement terms are
// read from the database at request time (never from the catalog cache) and snapshotted by create_order.
import { randomBytes } from "node:crypto";
import { z } from "zod";
import { readJson } from "../admin-api/http.mjs";
import { requireVerified } from "./auth.mjs";
import { assertNoActivePayment, ensureCartLine, latestLineOrder, ownedCartItem } from "./cart.mjs";
import { UserError, created, ok, route } from "./http.mjs";
import { readIdempotencyKey, withIdempotency } from "./idempotency.mjs";
import { assertSelfServiceOpen } from "./order-settings.mjs";

const voucherCode = z.string().trim().toUpperCase().regex(/^[A-Z0-9_-]{3,40}$/);
const quoteInput = z.strictObject({ templateId: z.uuid(), bundleId: z.uuid(), voucherCode: voucherCode.optional() });
// cartItemId: the cart line this purchase comes from (removed after a verified payment if unchanged).
const orderInput = quoteInput.extend({ idempotencyKey: z.string().optional(), cartItemId: z.uuid().optional() });
const paymentInput = z.strictObject({ idempotencyKey: z.string().optional() });
// expectedAmount: the total the customer confirmed on screen; a different current total answers PRICE_CHANGED.
const retryInput = z.strictObject({ expectedAmount: z.string().regex(/^\d{1,15}$/), idempotencyKey: z.string().optional() });
const maxPendingOrders = 5;
const closedStates = ["CANCELLED", "EXPIRED", "FAILED"];

const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
// TMK-YYMMDD-XXXXXXXXXX (21 chars). Attempt suffixes "-n" keep it inside Midtrans' 50-character order_id.
export function merchantReference(now = new Date()) {
  const date = now.toISOString().slice(2, 10).replaceAll("-", "");
  const random = [...randomBytes(10)].map(byte => alphabet[byte % alphabet.length]).join("");
  return "TMK-" + date + "-" + random;
}

export async function quote(db, actor, { templateId, bundleId, voucherCode: code }) {
  const { rows: [offer] } = await db.query(
    `SELECT x.id AS template_id, x.name AS template_name, x.version_id, b.id AS bundle_id, b.name AS bundle_name,
       coalesce(tb.price_override, b.price) AS price, b.duration_days, b.activation_window_days, b.max_photos, b.max_music_size, b.features
     FROM public.published_catalog x
     JOIN public.template_bundles tb ON tb.template_id = x.id AND tb.is_active
     JOIN public.bundles b ON b.id = tb.bundle_id AND b.is_active
     WHERE x.id = $1 AND b.id = $2`, [templateId, bundleId],
  );
  if (!offer) throw new UserError("NOT_ELIGIBLE", "Template atau paket ini sedang tidak tersedia untuk dibeli.");
  let discount = 0n;
  if (code) {
    const { rows: [voucher] } = await db.query(
      "SELECT discount FROM public.quote_voucher($1,$2,'PURCHASE',$3,$4,$5)", [code, actor.id, bundleId, templateId, offer.price],
    );
    discount = BigInt(voucher.discount);
  }
  const price = BigInt(offer.price);
  return {
    templateId: offer.template_id, templateName: offer.template_name, versionId: offer.version_id,
    bundle: { id: offer.bundle_id, name: offer.bundle_name, durationDays: offer.duration_days, activationWindowDays: offer.activation_window_days,
      maxPhotos: offer.max_photos, maxMusicBytes: String(offer.max_music_size), features: offer.features },
    voucherCode: code ?? null, price: price.toString(), discount: discount.toString(), amount: (price - discount).toString(), currency: "IDR",
  };
}

export function orderSummary(row) {
  return {
    id: row.id, reference: row.merchant_order_ref, type: row.order_type, status: row.status, templateName: row.template_name_snapshot,
    bundleName: row.bundle_name_snapshot, price: String(row.price_snapshot), discount: String(row.discount_idr), amount: String(row.amount_idr),
    currency: "IDR", createdAt: row.created_at, paidAt: row.paid_at, extendsInvitationId: row.extends_invitation_id ?? null,
  };
}

// Creates a pending purchase from quoted terms and records where it came from (cart line, restarted order).
async function createPurchaseOrder(db, actor, terms, { retryOf = null, cartItemId = null, cartItemRevision = null } = {}) {
  const { rows: [{ pending }] } = await db.query(
    "SELECT count(*)::integer AS pending FROM public.orders WHERE user_id=$1 AND status='PENDING'", [actor.id],
  );
  if (pending >= maxPendingOrders) {
    throw new UserError("LIMIT_REACHED", "Selesaikan atau tunggu pesanan yang belum dibayar sebelum membuat pesanan baru.");
  }
  const { rows: [{ id }] } = await db.query(
    "SELECT public.create_order($1,'PURCHASE',$2,$3,$4,NULL,$5) AS id",
    [actor.id, merchantReference(), terms.versionId, terms.bundle.id, terms.voucherCode],
  );
  if (retryOf || cartItemId) {
    await db.query(
      "INSERT INTO public.order_origins (order_id, retry_of_order_id, cart_item_id, cart_item_revision) VALUES ($1,$2,$3,$4)",
      [id, retryOf, cartItemId, cartItemRevision],
    );
  }
  const { rows: [row] } = await db.query("SELECT * FROM public.orders WHERE id=$1", [id]);
  return { ...orderSummary(row), voucherCode: terms.voucherCode, retryOfOrderId: retryOf };
}

// "Bayar ulang": a closed (cancelled, expired, failed) purchase is restarted as a new order with a new reference and
// Snap session; the old order, its attempts and events stay as they are. Price, version and voucher are checked
// again; when the total differs from what the customer confirmed, nothing is created and PRICE_CHANGED carries the
// new total. A voucher that no longer applies is dropped (and shows as a price change). The original row lock plus
// UNIQUE(order_origins.retry_of_order_id) let an order be restarted once: a repeated or parallel request gets the
// order that was already created. A late payment on the old order is still settled as LATE_SETTLEMENT for review.
export async function retryOrder(db, actor, orderId, { expectedAmount }) {
  const { rows: [original] } = await db.query("SELECT * FROM public.orders WHERE id=$1 AND user_id=$2 FOR UPDATE", [orderId, actor.id]);
  if (!original) throw new UserError("NOT_FOUND", "Pesanan tidak ditemukan.");
  const { rows: [existing] } = await db.query(
    "SELECT o.* FROM public.order_origins x JOIN public.orders o ON o.id = x.order_id WHERE x.retry_of_order_id=$1", [original.id],
  );
  if (existing) return { ...orderSummary(existing), retryOfOrderId: original.id, replayed: true };
  if (original.order_type !== "PURCHASE" || !closedStates.includes(original.status)) {
    throw new UserError("RETRY_NOT_ELIGIBLE", "Pesanan ini tidak bisa dibayar ulang.");
  }
  const { rows: [source] } = await db.query(
    `SELECT v.template_id, (SELECT vo.code FROM public.voucher_redemptions r JOIN public.vouchers vo ON vo.id = r.voucher_id
       WHERE r.order_id = $1) AS voucher_code,
       (SELECT row_to_json(x) FROM (SELECT cart_item_id, cart_item_revision FROM public.order_origins WHERE order_id = $1) x) AS origin
     FROM public.template_versions v WHERE v.id = $2`, [original.id, original.template_version_id],
  );
  const offer = { templateId: source.template_id, bundleId: original.bundle_id };
  let terms;
  let voucherDropped = false;
  if (source.voucher_code) {
    await db.query("SAVEPOINT retry_voucher");
    try {
      terms = await quote(db, actor, { ...offer, voucherCode: source.voucher_code });
      await db.query("RELEASE SAVEPOINT retry_voucher");
    } catch (error) {
      if (error?.code !== "23514") throw error;
      await db.query("ROLLBACK TO SAVEPOINT retry_voucher");
      voucherDropped = true;
    }
  }
  terms ??= await quote(db, actor, offer);
  if (terms.amount !== expectedAmount) {
    throw new UserError("PRICE_CHANGED", "Harga berubah sejak pesanan sebelumnya. Periksa total baru lalu konfirmasi.", {
      price: terms.price, discount: terms.discount, amount: terms.amount, previousAmount: String(original.amount_idr),
      voucherCode: terms.voucherCode, voucherDropped,
    });
  }
  // The restart stays tied to the original's cart line while that line still holds this offer (locked, at its current
  // revision); a line that is being paid for already blocks a second payment.
  let line = null;
  if (source.origin?.cart_item_id) {
    const { rows: [item] } = await db.query("SELECT * FROM public.cart_items WHERE id=$1 FOR UPDATE", [source.origin.cart_item_id]);
    if (item && item.template_id === offer.templateId && item.bundle_id === offer.bundleId) {
      assertNoActivePayment(await latestLineOrder(db, item.id));
      line = item;
    }
  }
  return createPurchaseOrder(db, actor, terms, { retryOf: original.id, cartItemId: line?.id ?? null, cartItemRevision: line?.revision ?? null });
}

// payments: createPaymentService(...). Order creation does not call the gateway; the payment step does.
export function createCheckoutApi({ transact, payments }) {
  return {
    routes: [
      route("POST", "checkout/quote", async ({ request, actor }) => {
        const input = await readJson(request, quoteInput, { limit: 4096 });
        return ok(await transact(db => quote(db, actor, input)));
      }, { limit: { group: "quote", max: 30 } }),

      route("POST", "orders", async ({ request, actor }) => {
        requireVerified(actor);
        const input = await readJson(request, orderInput, { limit: 4096 });
        const key = readIdempotencyKey(request, input.idempotencyKey);
        const payload = { templateId: input.templateId, bundleId: input.bundleId, voucherCode: input.voucherCode, cartItemId: input.cartItemId };
        const { replayed, result } = await transact(db => withIdempotency(db, { scope: actor.id, operation: "create-order", key, payload }, async () => {
          // Cart-first (PRD v1.2 §2): every purchase belongs to a cart line. "Beli Sekarang" puts the offer in the cart
          // first (or uses the line that holds it), so a failed payment leaves it there as an unpaid line. With a full
          // cart the purchase goes ahead without a line. In ADMIN_ASSISTED mode no new self-service order is created.
          await assertSelfServiceOpen(db);
          const terms = await quote(db, actor, payload);
          let item = null;
          if (payload.cartItemId) {
            // The line must still name this offer; otherwise it was edited elsewhere and the page is stale.
            item = await ownedCartItem(db, actor.id, payload.cartItemId);
            if (item.template_id !== payload.templateId || item.bundle_id !== payload.bundleId) {
              throw new UserError("STALE_REVISION", "Item keranjang berubah. Muat ulang keranjang.");
            }
          } else {
            item = (await ensureCartLine(db, actor.id, payload.templateId, payload.bundleId)).item;
          }
          if (!item) return createPurchaseOrder(db, actor, terms);
          // One payable order per line (the line row is locked): a running payment is continued, not duplicated. A
          // closed, not yet restarted order of the line is linked as the one this purchase restarts.
          const latest = await latestLineOrder(db, item.id);
          assertNoActivePayment(latest);
          const retryOf = latest && closedStates.includes(latest.status) && !latest.retried ? latest.id : null;
          return createPurchaseOrder(db, actor, terms, { retryOf, cartItemId: item.id, cartItemRevision: item.revision });
        }));
        return replayed ? ok(result) : created(result);
      }, { limit: { group: "order", max: 10 } }),

      // Creates or returns the payable Snap session. Naturally idempotent: while an attempt is payable the same
      // session is returned; the optional idempotencyKey is validated for clients that always send one.
      route("POST", "orders/:id/payment", async ({ request, actor, params }) => {
        requireVerified(actor);
        const input = await readJson(request, paymentInput, { optional: true, limit: 1024 });
        if (input.idempotencyKey !== undefined) readIdempotencyKey(request, input.idempotencyKey);
        if (!z.uuid().safeParse(params.id).success) throw new UserError("NOT_FOUND", "Pesanan tidak ditemukan.");
        return ok(await payments.startPayment(actor, params.id));
      }, { limit: { group: "payment", max: 10 } }),

      // "Bayar ulang" of a cancelled/expired/failed purchase (see retryOrder). The client then starts the payment of
      // the returned order with POST orders/:id/payment.
      route("POST", "orders/:id/retry", async ({ request, actor, params }) => {
        requireVerified(actor);
        const input = await readJson(request, retryInput, { limit: 1024 });
        const key = readIdempotencyKey(request, input.idempotencyKey);
        if (!z.uuid().safeParse(params.id).success) throw new UserError("NOT_FOUND", "Pesanan tidak ditemukan.");
        const payload = { orderId: params.id, expectedAmount: input.expectedAmount };
        const { replayed, result } = await transact(db => withIdempotency(db, { scope: actor.id, operation: "retry-order", key, payload },
          async () => {
            await assertSelfServiceOpen(db);
            return retryOrder(db, actor, params.id, input);
          }));
        return replayed || result.replayed ? ok(result) : created(result);
      }, { limit: { group: "order", max: 10 } }),

      // "Batalkan pesanan": an unpaid order of this customer (see payments.mjs cancelOrder).
      route("POST", "orders/:id/cancel", async ({ actor, params }) => {
        if (!z.uuid().safeParse(params.id).success) throw new UserError("NOT_FOUND", "Pesanan tidak ditemukan.");
        return ok(await payments.cancelOrder(actor, params.id));
      }, { limit: { group: "payment", max: 10 } }),

      // Cancels the pending Midtrans transaction of a chosen method and returns a new Snap session (see payments.mjs).
      route("POST", "orders/:id/payment/change", async ({ actor, params }) => {
        requireVerified(actor);
        if (!z.uuid().safeParse(params.id).success) throw new UserError("NOT_FOUND", "Pesanan tidak ditemukan.");
        return ok(await payments.changeMethod(actor, params.id));
      }, { limit: { group: "payment", max: 10 } }),

      route("POST", "orders/:id/payment/refresh", async ({ actor, params }) => {
        if (!z.uuid().safeParse(params.id).success) throw new UserError("NOT_FOUND", "Pesanan tidak ditemukan.");
        return ok(await payments.refreshOrder(actor, params.id));
      }, { limit: { group: "payment-refresh", max: 12 } }),
    ],
  };
}

// POST /api/webhooks/midtrans: no user session; authenticity comes from the signature plus the status API lookup.
export function createWebhookApi({ payments }) {
  return {
    routes: [
      route("POST", "midtrans", async ({ request }) => {
        let payload;
        try { payload = await readJson(request, z.record(z.string(), z.unknown()), { limit: 64 * 1024 }); }
        catch { return { status: 400, body: { error: { code: "INVALID_JSON", message: "Body JSON tidak valid." } } }; }
        const result = await payments.handleNotification(payload);
        if (result.status === 200) return ok({ received: true });
        const code = { 401: "INVALID_SIGNATURE", 503: "TEMPORARILY_UNAVAILABLE", 500: "PROCESSING_FAILED" }[result.status];
        return { status: result.status, body: { error: { code, message: "Notifikasi belum dapat diproses." } } };
      }, { auth: "none", limit: { group: "midtrans", max: 600 } }),
    ],
  };
}
