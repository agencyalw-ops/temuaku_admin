import { ApiError } from "./http.mjs";
import { pageQuery } from "./db.mjs";

// Database lifecycle functions raise English check violations; the admin UI needs actionable Indonesian errors.
const databaseErrors = [
  [/A reason is required/, 422, "REASON_REQUIRED", "Alasan wajib diisi.", {reason:"Isi alasan."}],
  [/Refund was already reviewed/, 409, "REFUND_REVIEWED", "Refund ini sudah ditinjau. Muat ulang data."],
  [/Refunds are not available after the invitation is published/, 409, "REFUND_NOT_ALLOWED",
    "Undangan sudah pernah terbit sehingga refund tidak dapat disetujui. Tolak permintaan ini dengan alasan."],
  [/Only unpublished invitations can receive a new activation deadline/, 409, "ACTIVATION_NOT_EXTENDABLE",
    "Batas aktivasi hanya dapat diperpanjang untuk undangan yang belum pernah terbit dan masih menunggu aktivasi."],
  [/The purchase is no longer paid/, 409, "ORDER_NOT_PAID", "Pembelian undangan ini sudah tidak berstatus lunas."],
  [/The new deadline must be later/, 422, "INVALID_DEADLINE", "Batas baru harus setelah sekarang dan setelah batas saat ini.",
    {deadline:"Pilih waktu yang lebih lambat."}],
  [/Only a paid extension order grants extra time/, 409, "EXTENSION_NOT_PAID", "Hanya pesanan perpanjangan yang sudah lunas yang dapat diterapkan."],
  [/Invitation is not eligible for extension/, 409, "INVITATION_NOT_EXTENDABLE",
    "Undangan belum terbit, sudah dicabut, atau berada di Trash sehingga perpanjangan belum dapat diterapkan."],
  [/Template was removed from the catalog/, 409, "TEMPLATE_REMOVED", "Template undangan sudah dikeluarkan dari katalog."],
  [/Refund not found|Invitation not found/, 404, "NOT_FOUND", "Data tidak ditemukan."],
];

function translate(error) {
  if (error instanceof ApiError || !["23514", "P0002"].includes(error?.code)) return error;
  const match = databaseErrors.find(([pattern]) => pattern.test(error.message));
  return match ? new ApiError(match[1], match[2], match[3], match[4]) : error;
}

const text = value => value === null || value === undefined ? null : String(value);
const email = column => `(SELECT p.email FROM public.profiles p WHERE p.id=${column})`;

const orderColumns = `x.id,x.merchant_order_ref,x.order_type,x.status,x.price_snapshot,x.discount_idr,x.amount_idr,x.template_name_snapshot,
  x.bundle_name_snapshot,x.user_id,x.extends_invitation_id,x.paid_at,x.created_at,x.updated_at,${email("x.user_id")} AS customer_email,
  (SELECT v.code FROM public.voucher_redemptions r JOIN public.vouchers v ON v.id=r.voucher_id WHERE r.order_id=x.id) AS voucher_code`;

function orderView(row) {
  return {
    id:row.id, reference:row.merchant_order_ref, type:row.order_type, status:row.status, price:text(row.price_snapshot),
    discount:text(row.discount_idr), amount:text(row.amount_idr), templateName:row.template_name_snapshot, bundleName:row.bundle_name_snapshot,
    customerId:row.user_id, customerEmail:row.customer_email, voucherCode:row.voucher_code ?? null, extendsInvitationId:row.extends_invitation_id,
    paidAt:row.paid_at, createdAt:row.created_at, updatedAt:row.updated_at,
  };
}

const paymentColumns = `x.id,x.order_id,x.gateway,x.gateway_transaction_id,x.method,x.gateway_status,x.status,x.amount_idr,x.verified_at,x.created_at,
  (SELECT o.merchant_order_ref FROM public.orders o WHERE o.id=x.order_id) AS order_ref,
  (SELECT ${email("o.user_id")} FROM public.orders o WHERE o.id=x.order_id) AS customer_email`;

function paymentView(row) {
  return {
    id:row.id, orderId:row.order_id, orderRef:row.order_ref, customerEmail:row.customer_email, gateway:row.gateway,
    transactionId:row.gateway_transaction_id, method:row.method, gatewayStatus:row.gateway_status, status:row.status,
    amount:text(row.amount_idr), verifiedAt:row.verified_at, createdAt:row.created_at,
  };
}

const invitationColumns = `x.id,x.slug,x.status,x.is_published,x.activation_deadline,x.activation_expired_at,x.first_published_at,x.expired_at,
  x.revoked_at,x.deleted_at,x.purge_at,x.purged_at,x.user_id,x.initial_order_id,x.created_at,x.updated_at,${email("x.user_id")} AS customer_email,
  (SELECT o.template_name_snapshot FROM public.orders o WHERE o.id=x.initial_order_id) AS template_name,
  (SELECT o.bundle_name_snapshot FROM public.orders o WHERE o.id=x.initial_order_id) AS bundle_name`;

function baseInvitationView(row) {
  return {
    id:row.id, slug:row.slug, status:row.status, isPublished:row.is_published, activationDeadline:row.activation_deadline,
    activationExpiredAt:row.activation_expired_at, firstPublishedAt:row.first_published_at, expiredAt:row.expired_at,
    revokedAt:row.revoked_at, deletedAt:row.deleted_at, purgeAt:row.purge_at, purgedAt:row.purged_at, customerId:row.user_id,
    customerEmail:row.customer_email, initialOrderId:row.initial_order_id, templateName:row.template_name, bundleName:row.bundle_name,
    createdAt:row.created_at, updatedAt:row.updated_at,
    canExtendActivation:!row.first_published_at && (row.status==="DRAFT" || (row.status==="EXPIRED" && Boolean(row.activation_expired_at))),
  };
}

// pageQuery aliases its table as x, so refunds are joined to their order inside a derived table.
const refundTable = `(SELECT r.*,o.merchant_order_ref,o.amount_idr,o.template_name_snapshot,o.status AS order_status,o.user_id AS customer_id
  FROM public.refunds r JOIN public.orders o ON o.id=r.order_id)`;
const refundColumns = `x.*,${email("x.customer_id")} AS customer_email,${email("x.reviewed_by")} AS reviewer_email,
  (SELECT i.first_published_at FROM public.invitations i WHERE i.initial_order_id=x.order_id) AS published_at`;

function refundView(row) {
  return {
    id:row.id, orderId:row.order_id, orderRef:row.merchant_order_ref, orderStatus:row.order_status, paidAmount:text(row.amount_idr),
    templateName:row.template_name_snapshot, customerEmail:row.customer_email, requestedAmount:text(row.requested_amount),
    approvedAmount:text(row.approved_amount), status:row.status, reason:row.reason, reviewerEmail:row.reviewer_email,
    reviewedAt:row.reviewed_at, reviewReason:row.review_reason, processedAt:row.processed_at, gatewayReference:row.gateway_reference,
    invitationPublished:Boolean(row.published_at), createdAt:row.created_at, updatedAt:row.updated_at,
  };
}

// Customers (role USER) with what they bought. A purchase counts once paid; refunded purchases are listed separately.
const customerTable = `(SELECT p.id,p.full_name,p.email,p.phone,p.status,p.avatar_url,p.created_at,p.updated_at,
  (SELECT count(*) FROM public.orders o WHERE o.user_id=p.id AND o.order_type='PURCHASE' AND o.status='PAID')::integer AS purchases,
  (SELECT count(*) FROM public.orders o WHERE o.user_id=p.id AND o.order_type='PURCHASE' AND o.status='REFUNDED')::integer AS refunded,
  (SELECT coalesce(sum(o.amount_idr),0) FROM public.orders o WHERE o.user_id=p.id AND o.status='PAID') AS total_paid,
  (SELECT string_agg(DISTINCT o.template_name_snapshot,', ') FROM public.orders o
     WHERE o.user_id=p.id AND o.order_type='PURCHASE' AND o.status='PAID') AS templates,
  (SELECT count(*) FROM public.invitations i WHERE i.user_id=p.id AND i.status='ACTIVE')::integer AS active_invitations,
  (SELECT max(o.created_at) FROM public.orders o WHERE o.user_id=p.id) AS last_order_at
  FROM public.profiles p WHERE p.role='USER')`;

function customerView(row) {
  return {
    id:row.id, name:row.full_name, email:row.email, phone:row.phone, status:row.status, avatarUrl:row.avatar_url, purchases:row.purchases,
    refunded:row.refunded, totalPaid:text(row.total_paid), templates:row.templates ? row.templates.split(", ") : [],
    activeInvitations:row.active_invitations, lastOrderAt:row.last_order_at, createdAt:row.created_at, updatedAt:row.updated_at,
  };
}

async function one(db, sql, id, message) {
  const { rows: [row] } = await db.query(sql, [id]);
  if (!row) throw new ApiError(404, "NOT_FOUND", message);
  return row;
}

export function createBusinessApi({ secured, publicUrl = slug => "/" + slug }) {
  const run = (actor, operation) => secured(actor, operation).catch(error => { throw translate(error); });
  // Live invitations carry their full public link (customer domain) for the open/copy buttons.
  const invitationView = row => ({ ...baseInvitationView(row),
    publicUrl:row.is_published && row.slug && row.status === "ACTIVE" ? publicUrl(row.slug) : null });

  async function orderDetail(db, id) {
    const order = await one(db, `SELECT ${orderColumns} FROM public.orders x WHERE x.id=$1`, id, "Pesanan tidak ditemukan.");
    const { rows: payments } = await db.query(`SELECT ${paymentColumns} FROM public.payments x WHERE x.order_id=$1 ORDER BY x.created_at,x.id`, [id]);
    const { rows: refunds } = await db.query(
      `SELECT ${refundColumns} FROM ${refundTable} x WHERE x.order_id=$1 ORDER BY x.created_at DESC,x.id`, [id]);
    const { rows: [invitation] } = await db.query(
      `SELECT ${invitationColumns} FROM public.invitations x WHERE x.initial_order_id=$1 OR x.id=$2`, [id, order.extends_invitation_id]);
    const { rows: [extension] } = await db.query(
      "SELECT previous_expired_at,new_expired_at,applied_by,reason,created_at FROM public.invitation_extensions WHERE order_id=$1", [id]);
    const { rows: [eligible] } = await db.query("SELECT public.refund_eligible_amount($1)::text AS amount", [id]);
    // Cart-first PRD v1.2 §10: the "Bayar ulang" chain this order belongs to (earlier orders it restarts, later orders
    // that restart it), whether it came from a cart line, and every payment attempt with its last gateway status.
    // Snap tokens are never returned.
    const { rows: chain } = await db.query(
      `WITH RECURSIVE back AS (
         SELECT o.order_id, o.retry_of_order_id, 0 AS depth FROM public.order_origins o WHERE o.order_id=$1
         UNION ALL SELECT p.order_id, p.retry_of_order_id, b.depth-1 FROM public.order_origins p JOIN back b ON p.order_id=b.retry_of_order_id
       ), fwd AS (
         SELECT o.order_id, 1 AS depth FROM public.order_origins o WHERE o.retry_of_order_id=$1
         UNION ALL SELECT p.order_id, f.depth+1 FROM public.order_origins p JOIN fwd f ON p.retry_of_order_id=f.order_id
       ), ids AS (
         SELECT retry_of_order_id AS id, depth-1 AS depth FROM back WHERE retry_of_order_id IS NOT NULL
         UNION SELECT $1::uuid, 0 UNION SELECT order_id, depth FROM fwd
       )
       SELECT ${orderColumns}, ids.depth FROM ids JOIN public.orders x ON x.id=ids.id ORDER BY ids.depth LIMIT 50`, [id]);
    const { rows: [origin] } = await db.query("SELECT cart_item_id FROM public.order_origins WHERE order_id=$1", [id]);
    const { rows: attempts } = await db.query(
      `SELECT attempt_ref,status,gateway_status,amount_idr,expires_at,last_checked_at,created_at,updated_at
       FROM public.payment_attempts WHERE order_id=$1 ORDER BY attempt_number`, [id]);
    return {
      ...orderView(order), payments:payments.map(paymentView), refunds:refunds.map(refundView),
      fromCart:Boolean(origin?.cart_item_id),
      retryChain:chain.length > 1 ? chain.map(row => ({ ...orderView(row), current:row.id === id })) : [],
      attempts:attempts.map(row => ({ reference:row.attempt_ref, status:row.status, gatewayStatus:row.gateway_status,
        amount:text(row.amount_idr), expiresAt:row.expires_at, lastCheckedAt:row.last_checked_at ?? row.updated_at, createdAt:row.created_at })),
      invitation:invitation ? invitationView(invitation) : null, refundEligibleAmount:eligible.amount,
      extension:extension ? {previousExpiredAt:extension.previous_expired_at, newExpiredAt:extension.new_expired_at,
        manual:Boolean(extension.applied_by), reason:extension.reason, appliedAt:extension.created_at} : null,
      extensionPending:order.order_type==="EXTENSION" && order.status==="PAID" && !extension,
    };
  }

  async function invitationDetail(db, id) {
    const invitation = await one(db, `SELECT ${invitationColumns} FROM public.invitations x WHERE x.id=$1`, id, "Undangan tidak ditemukan.");
    const { rows: orders } = await db.query(
      `SELECT ${orderColumns} FROM public.orders x WHERE x.id=$1 OR x.extends_invitation_id=$2 ORDER BY x.created_at,x.id`,
      [invitation.initial_order_id, id]);
    const { rows: extensions } = await db.query(
      `SELECT e.order_id,e.previous_expired_at,e.new_expired_at,e.applied_by,e.reason,e.created_at,${email("e.applied_by")} AS admin_email
       FROM public.invitation_extensions e WHERE e.invitation_id=$1 ORDER BY e.created_at,e.id`, [id]);
    const { rows: [media] } = await db.query(
      `SELECT count(*) FILTER (WHERE media_type='PHOTO')::integer AS photos,count(*) FILTER (WHERE media_type='MUSIC')::integer AS music,
         coalesce(sum(file_size),0)::text AS bytes FROM public.invitation_media WHERE invitation_id=$1`, [id]);
    return {
      ...invitationView(invitation), orders:orders.map(orderView), media,
      extensions:extensions.map(row => ({orderId:row.order_id, previousExpiredAt:row.previous_expired_at, newExpiredAt:row.new_expired_at,
        manual:Boolean(row.applied_by), adminEmail:row.admin_email, reason:row.reason, appliedAt:row.created_at})),
    };
  }

  async function customerDetail(db, id) {
    const customer = await one(db, `SELECT x.* FROM ${customerTable} x WHERE x.id=$1`, id, "Pelanggan tidak ditemukan.");
    const { rows: orders } = await db.query(`SELECT ${orderColumns} FROM public.orders x WHERE x.user_id=$1 ORDER BY x.created_at DESC,x.id`, [id]);
    const { rows: invitations } = await db.query(
      `SELECT ${invitationColumns} FROM public.invitations x WHERE x.user_id=$1 ORDER BY x.created_at DESC,x.id`, [id]);
    const byOrder = new Map(invitations.map(row => [row.initial_order_id, invitationView(row)]));
    return {
      ...customerView(customer),
      // Templates bought: every purchase order (any status) with the invitation it granted.
      purchases:orders.filter(row => row.order_type === "PURCHASE").map(row => ({ ...orderView(row), invitation:byOrder.get(row.id) ?? null })),
      orders:orders.map(orderView),
    };
  }

  async function refundDetail(db, id) {
    const refund = await one(db, `SELECT ${refundColumns} FROM ${refundTable} x WHERE x.id=$1`,
      id, "Refund tidak ditemukan.");
    return refundView(refund);
  }

  return {
    listOrders: (actor, query) => run(actor, db => pageQuery(db, query, {
      table:"public.orders", columns:orderColumns, translate:orderView, name:"x.merchant_order_ref",
      search:`concat_ws(' ',x.merchant_order_ref,x.template_name_snapshot,x.bundle_name_snapshot,${email("x.user_id")})`,
      filters:[["x.status", query.status], ["x.order_type", query.type]],
    })),
    orderDetail: (actor, id) => run(actor, db => orderDetail(db, id)),
    applyExtension: (actor, id, { reason }) => run(actor, async db => {
      await one(db, "SELECT id FROM public.orders WHERE id=$1", id, "Pesanan tidak ditemukan.");
      await db.query("SELECT public.apply_invitation_extension($1,$2,$3)", [id, actor, reason]);
      return orderDetail(db, id);
    }),

    listCustomers: (actor, query) => run(actor, db => pageQuery(db, query, {
      table:customerTable, columns:"x.*", translate:customerView, name:"lower(x.full_name)",
      search:"concat_ws(' ',x.full_name,x.email,x.phone,x.templates)",
      filters:[["x.status", query.status], ["(x.purchases>0)", query.buyer]],
    })),
    customerDetail: (actor, id) => run(actor, db => customerDetail(db, id)),

    listPayments: (actor, query) => run(actor, db => pageQuery(db, query, {
      table:"public.payments", columns:paymentColumns, translate:paymentView, name:"x.gateway_transaction_id",
      search:`concat_ws(' ',x.gateway_transaction_id,x.method,(SELECT o.merchant_order_ref FROM public.orders o WHERE o.id=x.order_id))`,
      filters:[["x.status", query.status]],
    })),

    listInvitations: (actor, query) => run(actor, db => pageQuery(db, query, {
      table:"public.invitations", columns:invitationColumns, translate:invitationView, name:"x.slug",
      search:`concat_ws(' ',x.slug,${email("x.user_id")})`, filters:[["x.status", query.status]],
    })),
    invitationDetail: (actor, id) => run(actor, db => invitationDetail(db, id)),
    extendActivation: (actor, id, { deadline, reason }) => run(actor, async db => {
      await db.query("SELECT public.extend_activation_deadline($1,$2,$3,$4)", [actor, id, deadline, reason]);
      return invitationDetail(db, id);
    }),

    listRefunds: (actor, query) => run(actor, db => pageQuery(db, query, {
      table:refundTable, columns:refundColumns, translate:refundView,
      name:"x.merchant_order_ref", search:`concat_ws(' ',x.merchant_order_ref,x.reason,${email("x.customer_id")})`,
      filters:[["x.status", query.status]],
    })),
    refundDetail: (actor, id) => run(actor, db => refundDetail(db, id)),
    reviewRefund: (actor, id, { approve, amount, reason }) => run(actor, async db => {
      const refund = await refundDetail(db, id);
      const approved = approve ? amount ?? refund.requestedAmount : null;
      if (approve && (BigInt(approved) <= 0n || BigInt(approved) > BigInt(refund.requestedAmount))) {
        throw new ApiError(422, "INVALID_AMOUNT", "Nominal disetujui harus lebih dari 0 dan tidak melebihi nominal yang diminta.",
          {amount:"Maksimal "+refund.requestedAmount+"."});
      }
      await db.query("SELECT public.review_refund($1,$2,$3,$4,$5)", [actor, id, approve, approved, reason]);
      return refundDetail(db, id);
    }),

    metrics: actor => run(actor, async db => {
      const { rows: [totals] } = await db.query(`SELECT
        (SELECT count(*)::integer FROM public.orders WHERE status='PAID') AS paid_orders,
        (SELECT count(*)::integer FROM public.orders WHERE status='PENDING') AS pending_orders,
        (SELECT coalesce(sum(amount_idr),0)::text FROM public.orders WHERE status='PAID') AS revenue,
        (SELECT count(*)::integer FROM public.invitations WHERE status='ACTIVE') AS active_invitations,
        (SELECT count(*)::integer FROM public.invitations WHERE status='DRAFT' AND first_published_at IS NULL) AS awaiting_activation,
        (SELECT count(*)::integer FROM public.refunds WHERE status='REQUESTED') AS pending_refunds,
        (SELECT count(*)::integer FROM public.orders o WHERE o.order_type='EXTENSION' AND o.status='PAID'
          AND NOT EXISTS (SELECT 1 FROM public.invitation_extensions e WHERE e.order_id=o.id)) AS pending_extensions,
        (SELECT count(*)::integer FROM public.manual_orders m JOIN public.orders o ON o.id=m.order_id WHERE o.status='PENDING') AS manual_unpaid,
        (SELECT count(*)::integer FROM public.manual_orders m JOIN public.orders o ON o.id=m.order_id
          WHERE o.status='PAID' AND m.production_status IN ('NEW','IN_PROGRESS','REVISION','READY_TO_PUBLISH')) AS manual_in_production,
        (SELECT count(*)::integer FROM public.manual_orders WHERE production_status='READY_FOR_REVIEW') AS manual_in_review`);
      return {paidOrders:totals.paid_orders, pendingOrders:totals.pending_orders, revenue:totals.revenue,
        activeInvitations:totals.active_invitations, awaitingActivation:totals.awaiting_activation,
        pendingRefunds:totals.pending_refunds, pendingExtensions:totals.pending_extensions,
        manualOrders:{unpaid:totals.manual_unpaid, inProduction:totals.manual_in_production, inReview:totals.manual_in_review}};
    }),
  };
}
