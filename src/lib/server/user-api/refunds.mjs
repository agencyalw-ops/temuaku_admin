// User Backend PRD §13: customer refund requests.
// Policy already decided (admin PRD 08): only an initial purchase that was never published is eligible, for 80% of
// the verified paid amount, floored to the configured rupiah unit (refund.rounding_unit), with no extra fee. Refunds
// after publication and for extensions are open policy decisions (§21): they are reported as not eligible with a
// "policy pending" reason, never auto-approved or auto-rejected. The amount is always computed by the database
// (refund_eligible_amount) from the accepted payment. A request only creates a REQUESTED record; publication is frozen
// while it is open; entitlement is revoked only when an admin completes a verified refund. Customers never call the
// gateway refund API.
import { z } from "zod";
import { readJson } from "../admin-api/http.mjs";
import { requireVerified } from "./auth.mjs";
import { UserError, created, ok, page, route } from "./http.mjs";
import { readIdempotencyKey, withIdempotency } from "./idempotency.mjs";
import { ownedOrder } from "./orders.mjs";

const reason = z.string().trim().min(10).max(1000)
  .refine(value => !/<\s*[a-z!/?]/i.test(value) && !/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(value));
const requestInput = z.strictObject({ reason, idempotencyKey: z.string().optional() });
const listQuery = z.strictObject({
  page: z.coerce.number().int().min(1).max(1000).default(1),
  limit: z.coerce.number().int().min(1).max(50).default(20),
});
const openStatuses = ["REQUESTED", "APPROVED", "PROCESSING"];

const refundSelect = `
  SELECT r.id, r.order_id, r.status, r.requested_amount, r.approved_amount, r.reason, r.review_reason, r.created_at,
    r.reviewed_at, r.processed_at, o.merchant_order_ref, o.template_name_snapshot, o.bundle_name_snapshot, o.amount_idr,
    i.id AS invitation_id
  FROM public.refunds r
  JOIN public.orders o ON o.id = r.order_id
  LEFT JOIN public.invitations i ON i.initial_order_id = o.id`;

export function refundView(row) {
  return {
    id: row.id, orderId: row.order_id, orderReference: row.merchant_order_ref, invitationId: row.invitation_id ?? null,
    templateName: row.template_name_snapshot, bundleName: row.bundle_name_snapshot, paidAmount: String(row.amount_idr),
    status: row.status, requestedAmount: String(row.requested_amount),
    approvedAmount: row.approved_amount === null ? null : String(row.approved_amount),
    reason: row.reason, decisionNote: row.review_reason ?? null,
    createdAt: row.created_at, reviewedAt: row.reviewed_at, processedAt: row.processed_at,
  };
}

// Eligibility with the reason shown to the customer. The database re-checks everything when the request is created.
export async function refundEligibility(db, order) {
  const { rows: [state] } = await db.query(
    `SELECT public.refund_eligible_amount($1) AS amount, public.refund_rounding_unit() AS unit,
       (SELECT first_published_at FROM public.invitations WHERE initial_order_id=$1) AS first_published_at,
       (SELECT status FROM public.refunds WHERE order_id=$1 ORDER BY created_at DESC LIMIT 1) AS last_refund`, [order.id],
  );
  const base = { orderId: order.id, paidAmount: String(order.amount_idr), percentage: 80, roundingUnit: state.unit, currency: "IDR" };
  const deny = (code, message) => ({ ...base, eligible: false, eligibleAmount: "0", reason: code, message });
  if (order.order_type !== "PURCHASE") return deny("POLICY_PENDING", "Kebijakan refund untuk perpanjangan belum ditetapkan. Hubungi admin.");
  if (order.status === "REFUNDED" || state.last_refund === "COMPLETED") return deny("REFUNDED", "Pesanan ini sudah direfund.");
  if (order.status !== "PAID") return deny("NOT_PAID", "Refund hanya untuk pesanan yang sudah dibayar.");
  if (openStatuses.includes(state.last_refund)) return deny("REFUND_IN_PROGRESS", "Permintaan refund sedang diproses.");
  if (state.first_published_at) return deny("POLICY_PENDING", "Refund setelah undangan terbit memerlukan keputusan kebijakan. Hubungi admin.");
  if (!(BigInt(state.amount) > 0n)) return deny("NOT_ELIGIBLE", "Pesanan ini tidak memenuhi syarat refund.");
  return { ...base, eligible: true, eligibleAmount: String(state.amount), reason: null, message: null };
}

export function createRefundApi({ transact }) {
  return {
    routes: [
      route("GET", "orders/:id/refund/quote", async ({ actor, params }) =>
        ok(await transact(async db => refundEligibility(db, await ownedOrder(db, actor.id, params.id))))),

      route("POST", "orders/:id/refunds", async ({ request, actor, params }) => {
        requireVerified(actor);
        const input = await readJson(request, requestInput, { limit: 4096 });
        const key = readIdempotencyKey(request, input.idempotencyKey);
        const { replayed, result } = await transact(db => withIdempotency(db,
          { scope: actor.id, operation: "request-refund", key, payload: { orderId: params.id, reason: input.reason } }, async () => {
            const order = await ownedOrder(db, actor.id, params.id);
            // Lock order: invitation row first (same as publish_invitation), then the refund insert.
            await db.query("SELECT 1 FROM public.invitations WHERE initial_order_id=$1 FOR UPDATE", [order.id]);
            const eligibility = await refundEligibility(db, order);
            if (!eligibility.eligible) {
              throw new UserError(eligibility.reason === "REFUND_IN_PROGRESS" ? "INVALID_STATE" : "NOT_ELIGIBLE", eligibility.message,
                { reason: eligibility.reason });
            }
            const { rows: [{ id }] } = await db.query("SELECT public.request_refund($1,$2,$3) AS id", [order.id, actor.id, input.reason]);
            const { rows: [row] } = await db.query(refundSelect + " WHERE r.id=$1", [id]);
            return refundView(row);
          }));
        return replayed ? ok(result) : created(result);
      }, { limit: { group: "refund", max: 5 } }),

      route("GET", "refunds", async ({ request, actor }) => {
        const query = listQuery.parse(Object.fromEntries(new URL(request.url).searchParams));
        return page(await transact(async db => {
          const { rows: [count] } = await db.query(
            "SELECT count(*)::integer AS total FROM public.refunds r JOIN public.orders o ON o.id=r.order_id WHERE o.user_id=$1", [actor.id],
          );
          const { rows } = await db.query(refundSelect + " WHERE o.user_id=$1 ORDER BY r.created_at DESC, r.id LIMIT $2 OFFSET $3",
            [actor.id, query.limit, (query.page - 1) * query.limit]);
          return { data: rows.map(refundView), meta: { page: query.page, limit: query.limit, total: count.total } };
        }));
      }),

      route("GET", "refunds/:id", async ({ actor, params }) => ok(await transact(async db => {
        if (!z.uuid().safeParse(params.id).success) throw new UserError("NOT_FOUND", "Refund tidak ditemukan.");
        const { rows: [row] } = await db.query(refundSelect + " WHERE r.id=$1 AND o.user_id=$2", [params.id, actor.id]);
        if (!row) throw new UserError("NOT_FOUND", "Refund tidak ditemukan.");
        return refundView(row);
      }))),
    ],
  };
}
