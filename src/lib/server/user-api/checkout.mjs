// User Backend PRD §06: quote and order creation for a verified customer.
// The browser only names the template, bundle and optional voucher. Version, price, discount and entitlement terms are
// read from the database at request time (never from the catalog cache) and snapshotted by create_order.
import { randomBytes } from "node:crypto";
import { z } from "zod";
import { readJson } from "../admin-api/http.mjs";
import { requireVerified } from "./auth.mjs";
import { UserError, created, ok, route } from "./http.mjs";
import { readIdempotencyKey, withIdempotency } from "./idempotency.mjs";

const voucherCode = z.string().trim().toUpperCase().regex(/^[A-Z0-9_-]{3,40}$/);
const quoteInput = z.strictObject({ templateId: z.uuid(), bundleId: z.uuid(), voucherCode: voucherCode.optional() });
const orderInput = quoteInput.extend({ idempotencyKey: z.string().optional() });
const paymentInput = z.strictObject({ idempotencyKey: z.string().optional() });
const maxPendingOrders = 5;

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
        const payload = { templateId: input.templateId, bundleId: input.bundleId, voucherCode: input.voucherCode };
        const { replayed, result } = await transact(db => withIdempotency(db, { scope: actor.id, operation: "create-order", key, payload }, async () => {
          const { rows: [{ pending }] } = await db.query(
            "SELECT count(*)::integer AS pending FROM public.orders WHERE user_id=$1 AND status='PENDING'", [actor.id],
          );
          if (pending >= maxPendingOrders) {
            throw new UserError("LIMIT_REACHED", "Selesaikan atau tunggu pesanan yang belum dibayar sebelum membuat pesanan baru.");
          }
          const terms = await quote(db, actor, payload);
          const { rows: [{ id }] } = await db.query(
            "SELECT public.create_order($1,'PURCHASE',$2,$3,$4,NULL,$5) AS id",
            [actor.id, merchantReference(), terms.versionId, terms.bundle.id, payload.voucherCode ?? null],
          );
          const { rows: [row] } = await db.query("SELECT * FROM public.orders WHERE id=$1", [id]);
          return { ...orderSummary(row), voucherCode: terms.voucherCode };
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
