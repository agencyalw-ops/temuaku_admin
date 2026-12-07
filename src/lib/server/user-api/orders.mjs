// User Backend PRD §07: purchase history, order detail, invoice and the customer dashboard.
// History always shows the snapshot labels stored on the order, so it stays readable after a template is removed or
// an invitation is purged. Payment, order and refund statuses are reported separately. Only the owner's rows are read.
import { z } from "zod";
import { orderSummary } from "./checkout.mjs";
import { UserError, ok, page, route } from "./http.mjs";
import { invitationSelect, invitationView } from "./invitations.mjs";

const listQuery = z.strictObject({
  page: z.coerce.number().int().min(1).max(1000).default(1),
  limit: z.coerce.number().int().min(1).max(50).default(20),
  status: z.enum(["PENDING", "PAID", "FAILED", "EXPIRED", "CANCELLED", "REFUNDED"]).optional(),
  type: z.enum(["PURCHASE", "EXTENSION"]).optional(),
  // history (default): orders that were paid at some point, including refunded ones (Cart-first PRD v1.2 §3). Unpaid,
  // failed and expired orders are shown with the cart instead; all: every order of the customer.
  scope: z.enum(["history", "all"]).default("history"),
});
const everPaid = "(paid_at IS NOT NULL OR status IN ('PAID','REFUNDED'))";

export async function ownedOrder(db, actorId, id) {
  if (!z.uuid().safeParse(id).success) throw new UserError("NOT_FOUND", "Pesanan tidak ditemukan.");
  const { rows: [order] } = await db.query("SELECT * FROM public.orders WHERE id=$1 AND user_id=$2", [id, actorId]);
  if (!order) throw new UserError("NOT_FOUND", "Pesanan tidak ditemukan.");
  return order;
}

export async function orderDetail(db, order) {
  const { rows: payments } = await db.query(
    `SELECT method, gateway_status, status, amount_idr, verified_at FROM public.payments WHERE order_id=$1 ORDER BY created_at`, [order.id],
  );
  const { rows: [attempt] } = await db.query(
    `SELECT attempt_ref, status, gateway_status, expires_at FROM public.payment_attempts WHERE order_id=$1 ORDER BY attempt_number DESC LIMIT 1`,
    [order.id],
  );
  const { rows: refunds } = await db.query(
    `SELECT id, status, requested_amount, approved_amount, created_at, reviewed_at, processed_at FROM public.refunds
     WHERE order_id=$1 ORDER BY created_at`, [order.id],
  );
  const { rows: [invitation] } = await db.query(
    "SELECT id, status FROM public.invitations WHERE id = coalesce($2, (SELECT id FROM public.invitations WHERE initial_order_id=$1))",
    [order.id, order.extends_invitation_id],
  );
  const { rows: [extension] } = await db.query(
    "SELECT previous_expired_at, new_expired_at FROM public.invitation_extensions WHERE order_id=$1", [order.id],
  );
  // "Bayar ulang": the order this one restarts, and the order that restarted this one (at most one).
  const { rows: [links] } = await db.query(
    `SELECT (SELECT retry_of_order_id FROM public.order_origins WHERE order_id=$1) AS retry_of,
       (SELECT order_id FROM public.order_origins WHERE retry_of_order_id=$1) AS retried_by`, [order.id],
  );
  return {
    ...orderSummary(order),
    terms: { durationDays: order.duration_snapshot, activationWindowDays: order.activation_window_snapshot,
      maxPhotos: order.max_photos_snapshot, maxMusicBytes: String(order.max_music_size_snapshot), features: order.features_snapshot },
    payment: {
      verified: payments.find(row => ["VERIFIED", "REFUNDED"].includes(row.status)) ?? null,
      attempt: attempt ? { reference: attempt.attempt_ref, status: attempt.status, gatewayStatus: attempt.gateway_status, expiresAt: attempt.expires_at } : null,
    },
    refunds: refunds.map(row => ({ id: row.id, status: row.status, requestedAmount: String(row.requested_amount),
      approvedAmount: row.approved_amount === null ? null : String(row.approved_amount), createdAt: row.created_at,
      reviewedAt: row.reviewed_at, processedAt: row.processed_at })),
    invitation: invitation ? { id: invitation.id, status: invitation.status } : null,
    extension: extension ? { previousExpiredAt: extension.previous_expired_at, newExpiredAt: extension.new_expired_at } : null,
    invoiceAvailable: ["PAID", "REFUNDED"].includes(order.status),
    retry: {
      eligible: order.order_type === "PURCHASE" && ["CANCELLED", "EXPIRED", "FAILED"].includes(order.status) && !links.retried_by,
      orderId: links.retried_by ?? null,
      retryOfOrderId: links.retry_of ?? null,
    },
  };
}

// Invoice for a verified paid order. No tax lines are invented; amounts come from the order snapshot.
export async function invoice(db, actor, order) {
  if (!["PAID", "REFUNDED"].includes(order.status)) throw new UserError("INVALID_STATE", "Invoice tersedia setelah pembayaran terverifikasi.");
  const { rows: [payment] } = await db.query(
    "SELECT method, gateway_transaction_id, verified_at FROM public.payments WHERE order_id=$1 AND status IN ('VERIFIED','REFUNDED')", [order.id],
  );
  if (!payment) throw new UserError("INVALID_STATE", "Invoice tersedia setelah pembayaran terverifikasi.");
  const { rows: [profile] } = await db.query("SELECT full_name, email FROM public.profiles WHERE id=$1", [actor.id]);
  const description = (order.order_type === "EXTENSION" ? "Perpanjangan " : "") + order.template_name_snapshot + " — paket " + order.bundle_name_snapshot;
  return {
    number: order.merchant_order_ref, issuedAt: order.paid_at, currency: "IDR", seller: "Temuaku",
    customer: { name: profile.full_name, email: profile.email },
    items: [{ description, quantity: 1, unitPrice: String(order.price_snapshot), amount: String(order.price_snapshot) }],
    subtotal: String(order.price_snapshot), discount: String(order.discount_idr), total: String(order.amount_idr),
    payment: { method: payment.method, transactionId: payment.gateway_transaction_id, verifiedAt: payment.verified_at },
    status: order.status,
  };
}

export function createOrderApi({ transact, publicUrl }) {
  return {
    routes: [
      route("GET", "orders", async ({ request, actor }) => {
        const query = listQuery.parse(Object.fromEntries(new URL(request.url).searchParams));
        return page(await transact(async db => {
          const conditions = ["user_id=$1", ...(query.scope === "history" ? [everPaid] : [])];
          const params = [actor.id];
          for (const [column, value] of [["status", query.status], ["order_type", query.type]]) {
            if (value === undefined) continue;
            params.push(value);
            conditions.push(`${column}=$${params.length}`);
          }
          const where = conditions.join(" AND ");
          const { rows: [count] } = await db.query(`SELECT count(*)::integer AS total FROM public.orders WHERE ${where}`, params);
          const { rows } = await db.query(
            `SELECT * FROM public.orders WHERE ${where} ORDER BY created_at DESC, id LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
            [...params, query.limit, (query.page - 1) * query.limit],
          );
          return { data: rows.map(orderSummary), meta: { page: query.page, limit: query.limit, total: count.total } };
        }));
      }),
      route("GET", "orders/:id", async ({ actor, params }) =>
        ok(await transact(async db => orderDetail(db, await ownedOrder(db, actor.id, params.id))))),
      route("GET", "orders/:id/invoice", async ({ actor, params }) =>
        ok(await transact(async db => invoice(db, actor, await ownedOrder(db, actor.id, params.id))))),

      route("GET", "dashboard", async ({ actor }) => ok(await transact(async db => {
        const { rows: [profile] } = await db.query("SELECT full_name, email, avatar_url FROM public.profiles WHERE id=$1", [actor.id]);
        const { rows: invitations } = await db.query(
          `${invitationSelect} WHERE i.user_id=$1 AND i.status <> 'PURGED' ORDER BY i.created_at DESC, i.id LIMIT 50`, [actor.id],
        );
        const views = invitations.map(row => invitationView(row, { publicUrl }));
        const counts = { total: views.length };
        for (const view of views) counts[view.state] = (counts[view.state] ?? 0) + 1;
        const { rows: orders } = await db.query(
          `SELECT * FROM public.orders WHERE user_id=$1 AND ${everPaid} ORDER BY created_at DESC, id LIMIT 5`, [actor.id],
        );
        const { rows: pending } = await db.query(
          "SELECT * FROM public.orders WHERE user_id=$1 AND status='PENDING' ORDER BY created_at DESC, id", [actor.id],
        );
        const { rows: [{ server_now }] } = await db.query("SELECT clock_timestamp() AS server_now");
        return {
          serverNow: server_now, timezone: "Asia/Jakarta",
          profile: { fullName: profile.full_name, email: profile.email, avatarUrl: profile.avatar_url, emailVerified: actor.emailVerified },
          counts, invitations: views, pendingOrders: pending.map(orderSummary), recentOrders: orders.map(orderSummary),
        };
      }))),
    ],
  };
}
