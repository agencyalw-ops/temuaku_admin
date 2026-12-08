// User Backend PRD §12: duration extension.
// An extension is an EXTENSION order on the existing invitation (never a new invitation), priced from the bundle's
// current extension price and renewing the original bundle's duration snapshot. Eligibility is checked at quote, at
// order creation (create_order) and again when the verified payment is applied (apply_invitation_extension, once per
// order via invitation_extensions + the EXTENDED entitlement event). New expiry = max(server now, expired_at) + duration.
// An active invitation stays published; an expired one returns ACTIVE but unpublished until the owner republishes.
// Slug and first_published_at never change. Payment reuses the order payment endpoints (§06).
import { z } from "zod";
import { readJson } from "../admin-api/http.mjs";
import { requireVerified } from "./auth.mjs";
import { merchantReference, orderSummary } from "./checkout.mjs";
import { UserError, created, ok, route } from "./http.mjs";
import { readIdempotencyKey, withIdempotency } from "./idempotency.mjs";
import { invitationActions, ownedInvitation } from "./invitations.mjs";
import { assertSelfServiceOpen } from "./order-settings.mjs";

const voucherCode = z.string().trim().toUpperCase().regex(/^[A-Z0-9_-]{3,40}$/);
const quoteInput = z.strictObject({ voucherCode: voucherCode.optional() });
const orderInput = quoteInput.extend({ idempotencyKey: z.string().optional() });
const day = 24 * 60 * 60 * 1000;
const maxPendingOrders = 5;

async function pendingExtension(db, invitationId) {
  const { rows: [order] } = await db.query(
    "SELECT id FROM public.orders WHERE extends_invitation_id=$1 AND status='PENDING' ORDER BY created_at DESC LIMIT 1", [invitationId],
  );
  return order?.id ?? null;
}

export async function quoteExtension(db, actor, row, code) {
  const { actions } = invitationActions(row);
  const base = { invitationId: row.id, currentExpiredAt: row.expired_at, durationDays: row.duration_snapshot,
    pendingOrderId: await pendingExtension(db, row.id) };
  if (!actions.extend.allowed) return { ...base, eligible: false, reason: actions.extend.reason, message: actions.extend.message };
  const price = BigInt(row.extension_price);
  let discount = 0n;
  if (code) {
    const { rows: [version] } = await db.query("SELECT template_id FROM public.template_versions WHERE id=$1", [row.template_version_id]);
    const { rows: [voucher] } = await db.query(
      "SELECT discount FROM public.quote_voucher($1,$2,'EXTENSION',$3,$4,$5)", [code, actor.id, row.bundle_id, version.template_id, price.toString()],
    );
    discount = BigInt(voucher.discount);
  }
  const now = new Date(row.server_now).getTime();
  const from = Math.max(now, new Date(row.expired_at).getTime());
  return {
    ...base, eligible: true, voucherCode: code ?? null, price: price.toString(), discount: discount.toString(),
    amount: (price - discount).toString(), currency: "IDR",
    // Projection at the current server time; the final value is computed when the verified payment is applied.
    projectedExpiredAt: new Date(from + row.duration_snapshot * day).toISOString(),
    republishRequired: row.status === "EXPIRED" || new Date(row.expired_at).getTime() <= now,
  };
}

export function createExtensionApi({ transact }) {
  return {
    routes: [
      // GET ?voucherCode= or POST {voucherCode?} (the PRD contract uses POST).
      route("GET", "invitations/:id/extension/quote", async ({ request, actor, params }) => {
        const raw = new URL(request.url).searchParams.get("voucherCode");
        const code = raw ? voucherCode.safeParse(raw) : null;
        if (code && !code.success) throw new UserError("INVALID_INPUT", "Kode voucher tidak valid.", { voucherCode: "Periksa nilai bidang ini." });
        return ok(await transact(async db => quoteExtension(db, actor, await ownedInvitation(db, actor.id, params.id), code?.data)));
      }, { limit: { group: "quote", max: 30 } }),
      route("POST", "invitations/:id/extension/quote", async ({ request, actor, params }) => {
        const input = await readJson(request, quoteInput, { optional: true, limit: 512 });
        return ok(await transact(async db => quoteExtension(db, actor, await ownedInvitation(db, actor.id, params.id), input.voucherCode)));
      }, { limit: { group: "quote", max: 30 } }),

      route("POST", "invitations/:id/extension/orders", async ({ request, actor, params }) => {
        requireVerified(actor);
        const input = await readJson(request, orderInput, { limit: 1024 });
        const key = readIdempotencyKey(request, input.idempotencyKey);
        const payload = { invitationId: params.id, voucherCode: input.voucherCode };
        const { replayed, result } = await transact(db => withIdempotency(db, { scope: actor.id, operation: "create-extension", key, payload }, async () => {
          await assertSelfServiceOpen(db);
          // Lock order: invitation first, then orders (create_order).
          const row = await ownedInvitation(db, actor.id, params.id, { lock: true });
          const { actions } = invitationActions(row);
          if (!actions.extend.allowed) throw new UserError("NOT_ELIGIBLE", actions.extend.message, { action: actions.extend.reason });
          const pending = await pendingExtension(db, row.id);
          if (pending) {
            throw new UserError("PAYMENT_PENDING", "Masih ada perpanjangan yang menunggu pembayaran untuk undangan ini.", { orderId: pending });
          }
          const { rows: [{ count }] } = await db.query(
            "SELECT count(*)::integer AS count FROM public.orders WHERE user_id=$1 AND status='PENDING'", [actor.id],
          );
          if (count >= maxPendingOrders) {
            throw new UserError("LIMIT_REACHED", "Selesaikan atau tunggu pesanan yang belum dibayar sebelum membuat pesanan baru.");
          }
          const { rows: [{ id }] } = await db.query(
            "SELECT public.create_order($1,'EXTENSION',$2,$3,$4,$5,$6) AS id",
            [actor.id, merchantReference(), row.template_version_id, row.bundle_id, row.id, input.voucherCode ?? null],
          );
          const { rows: [order] } = await db.query("SELECT * FROM public.orders WHERE id=$1", [id]);
          return { ...orderSummary(order), voucherCode: input.voucherCode ?? null, durationDays: order.duration_snapshot };
        }));
        return replayed ? ok(result) : created(result);
      }, { limit: { group: "order", max: 10 } }),
    ],
  };
}
