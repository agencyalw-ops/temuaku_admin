// Assisted Order PRD v1.4 §6–8, §10 (stage 2a): WhatsApp orders handled by an admin.
// The database functions (migration 20261219000000_assisted_orders) hold every rule under lock: offer price check,
// exact-amount manual payment with one-use receipts, exactly one draft invitation, production transitions with a
// recorded customer approval, publication through the shared publish_invitation. This module validates input, maps
// database errors to API errors, keeps idempotency for order creation and writes the audit log.
import { z } from "zod";
import { merchantReference } from "../user-api/checkout.mjs";
import { editorState } from "../user-api/editor.mjs";
import { withIdempotency } from "../user-api/idempotency.mjs";
import { invitationSelect } from "../user-api/invitations.mjs";
import { readOrderSettings } from "../user-api/order-settings.mjs";
import { normalizePhone } from "../user-api/phone.mjs";
import { ApiError } from "./http.mjs";
import { audit, camelRow, pageQuery } from "./db.mjs";

const uuid = z.uuid().transform(value => value.toLowerCase());
const amount = z.string().regex(/^[1-9]\d{0,14}$/);
const note = z.string().trim().max(500);
const version = z.number().int().min(0);
const requestKey = z.string().regex(/^[A-Za-z0-9_.:-]{8,128}$/);

export const productionStates = ["NEW", "IN_PROGRESS", "READY_FOR_REVIEW", "REVISION", "READY_TO_PUBLISH", "PUBLISHED", "CANCELLED", "EXPIRED"];
export const paymentStates = { UNPAID: "PENDING", PAID: "PAID", CANCELED: "CANCELLED", REFUNDED: "REFUNDED" };

export const manualOrderSchemas = {
  list: z.object({
    page: z.string().regex(/^[1-9]\d{0,6}$/).transform(Number).default(1),
    limit: z.string().regex(/^[1-9]\d{0,2}$/).transform(Number).pipe(z.number().max(100)).default(20),
    search: z.string().trim().max(100).optional(),
    paymentStatus: z.enum(Object.keys(paymentStates)).optional(),
    productionStatus: z.enum(productionStates).optional(),
    assignedAdminId: uuid.optional(),
    from: z.iso.date().optional(),
    to: z.iso.date().optional(),
    sort: z.enum(["newest", "oldest"]).optional(),
  }),
  create: z.strictObject({
    templateId: uuid, bundleId: uuid, expectedAmount: amount,
    contact: z.strictObject({ displayName: z.string().trim().min(1).max(120), whatsappNumber: z.string().trim().min(1).max(32) }),
    // Optional: an existing customer account (by its sign-in email) that will also own the invitation.
    linkEmail: z.email().max(254).optional(),
    idempotencyKey: requestKey,
  }),
  verifyPayment: z.strictObject({
    provider: z.enum(["BANK_TRANSFER", "QRIS"]),
    merchantAccountId: z.string().trim().min(1).max(80),
    merchantTransactionRef: z.string().trim().min(1).max(120),
    amount, receivedAt: z.iso.datetime({ offset: true }),
    notes: note.optional(), reason: note.min(1),
  }),
  assign: z.strictObject({ adminId: uuid.nullable(), version }),
  advance: z.strictObject({ to: z.enum(["IN_PROGRESS", "READY_FOR_REVIEW", "REVISION", "READY_TO_PUBLISH"]), version, note: note.optional() }),
  publish: z.strictObject({ version, slug: z.string().trim().max(60).optional() }),
  cancel: z.strictObject({ version, reason: note.min(1) }),
};

// One row per WhatsApp order with its payment and production state. EXPIRED is read from the invitation.
const listSource = `(SELECT m.order_id AS id, o.merchant_order_ref AS reference, c.display_name AS contact_name,
    c.whatsapp_number AS contact_whatsapp, lp.email AS linked_email, o.template_name_snapshot AS template_name,
    o.bundle_name_snapshot AS bundle_name, o.amount_idr::text AS amount,
    CASE o.status WHEN 'PENDING' THEN 'UNPAID' WHEN 'CANCELLED' THEN 'CANCELED' ELSE o.status::text END AS payment_status,
    CASE WHEN i.status = 'EXPIRED' THEN 'EXPIRED' ELSE m.production_status END AS production_status,
    m.assigned_admin_id, ap.full_name AS assigned_admin_name, m.version, m.created_at, m.updated_at, i.id AS invitation_id, i.slug
  FROM public.manual_orders m
  JOIN public.orders o ON o.id = m.order_id
  JOIN public.order_contacts c ON c.id = m.contact_id
  LEFT JOIN public.profiles lp ON lp.id = c.linked_user_id
  LEFT JOIN public.profiles ap ON ap.id = m.assigned_admin_id
  LEFT JOIN public.invitations i ON i.initial_order_id = m.order_id)`;

// Database errors raised by the functions above, as API errors.
function translate(error) {
  if (error instanceof ApiError) return error;
  if (error?.code === "IDEMPOTENCY_CONFLICT") return new ApiError(409, "IDEMPOTENCY_CONFLICT", "Kunci idempotensi sudah dipakai untuk permintaan lain.");
  const message = String(error?.message ?? "");
  if (error?.code === "40001") return new ApiError(409, "STALE_REVISION", "Pesanan sudah diubah admin lain. Muat ulang data.");
  if (error?.code === "P0002") return new ApiError(404, "NOT_FOUND", "Pesanan tidak ditemukan.");
  if (error?.code === "42501") return new ApiError(403, "FORBIDDEN", "Akses admin diperlukan.");
  if (error?.code === "23505") {
    return new ApiError(409, "RECEIPT_ALREADY_USED", "Transaksi ini sudah dipakai untuk pesanan lain atau pesanan sudah dibayar dengan transaksi lain.");
  }
  if (error?.code === "23514") {
    const known = [
      ["Offer price changed", 409, "PRICE_CHANGED", "Harga paket sudah berubah. Periksa harga terbaru lalu konfirmasi ulang ke pelanggan."],
      ["not on sale", 422, "ITEM_UNAVAILABLE", "Template belum atau tidak lagi dijual."],
      ["not offered", 422, "ITEM_UNAVAILABLE", "Paket ini tidak ditawarkan untuk template tersebut."],
      ["Bundle is not available", 422, "ITEM_UNAVAILABLE", "Paket tidak aktif."],
      ["linked account", 422, "ACCOUNT_INACTIVE", "Akun pelanggan yang ditautkan tidak aktif."],
      ["Paid amount", 422, "AMOUNT_MISMATCH", "Jumlah yang diterima harus sama persis dengan total pesanan. Selisih diselesaikan manual."],
      ["in the future", 422, "INVALID_RECEIPT", "Waktu terima dana tidak boleh di masa depan."],
      ["cannot be paid", 409, "INVALID_STATE", "Pesanan ini tidak dapat dibayar lagi."],
      ["Only WhatsApp orders", 422, "INVALID_STATE", "Hanya pesanan WhatsApp yang dibayar manual."],
      ["not paid", 409, "INVALID_STATE", "Pembayaran pesanan belum diverifikasi."],
      ["Invalid production transition", 409, "INVALID_TRANSITION", "Langkah ini tidak tersedia untuk status produksi sekarang."],
      ["approval needs a note", 422, "APPROVAL_NOTE_REQUIRED", "Catat persetujuan pelanggan (siapa, kapan, lewat apa) sebelum siap terbit."],
      ["approval is required", 409, "APPROVAL_REQUIRED", "Persetujuan pelanggan harus dicatat sebelum terbit."],
      ["no invitation", 409, "INVALID_STATE", "Pesanan belum dibayar sehingga belum punya undangan."],
      ["Only unpaid orders", 409, "INVALID_STATE", "Pesanan yang sudah dibayar dibatalkan lewat alur refund."],
      ["refund is in progress", 409, "REFUND_IN_PROGRESS", "Refund sedang diproses; undangan tidak dapat diterbitkan."],
      ["Activation deadline", 409, "DEADLINE_PASSED", "Batas waktu aktivasi sudah lewat."],
      ["has expired", 409, "EXPIRED", "Masa aktif undangan sudah berakhir."],
      ["cannot be published", 409, "INVALID_STATE", "Undangan tidak dapat diterbitkan."],
      ["no longer paid", 409, "INVALID_STATE", "Pesanan tidak lagi berstatus dibayar."],
      ["A reason is required", 422, "REASON_REQUIRED", "Alasan wajib diisi."],
    ].find(([needle]) => message.includes(needle));
    if (known) return new ApiError(known[1], known[2], known[3]);
    return new ApiError(422, "INVALID_STATE", "Permintaan tidak memenuhi aturan pesanan.");
  }
  return error;
}

export function createManualOrderApi({ secured, publicUrl = slug => "/" + slug }) {
  const run = (actor, operation) => secured(actor, operation).catch(error => { throw translate(error); });

  async function detail(db, id) {
    const { rows: [row] } = await db.query(`SELECT x.* FROM ${listSource} x WHERE x.id=$1`, [id]);
    if (!row) throw new ApiError(404, "NOT_FOUND", "Pesanan tidak ditemukan.");
    const { rows: [order] } = await db.query(
      `SELECT o.template_version_id, o.bundle_id, o.duration_snapshot, o.activation_window_snapshot, o.max_photos_snapshot,
         o.price_snapshot::text AS price, o.paid_at, m.service_mode, m.approved_at, m.approval_note, ab.full_name AS approved_by_name,
         i.status AS invitation_status, i.is_published, i.first_published_at, i.expired_at, i.activation_deadline
       FROM public.manual_orders m JOIN public.orders o ON o.id=m.order_id
       LEFT JOIN public.profiles ab ON ab.id=m.approved_by
       LEFT JOIN public.invitations i ON i.initial_order_id=m.order_id WHERE m.order_id=$1`, [id]);
    const { rows: [receipt] } = await db.query(
      `SELECT r.provider, r.merchant_account_id, r.merchant_transaction_ref, r.amount_idr::text AS amount, r.received_at,
         r.verified_at, r.notes, p.full_name AS verified_by_name
       FROM public.manual_payment_receipts r JOIN public.profiles p ON p.id=r.verified_by WHERE r.order_id=$1`, [id]);
    const { rows: events } = await db.query(
      `SELECT e.id, e.event_type, e.old_state, e.new_state, e.reason, e.created_at, p.full_name AS actor_name
       FROM public.production_events e JOIN public.profiles p ON p.id=e.actor_id WHERE e.order_id=$1 ORDER BY e.created_at, e.id`, [id]);
    const published = order.is_published && row.slug && row.production_status === "PUBLISHED";
    return {
      ...camelRow(row), ...camelRow(order),
      publicUrl: published ? publicUrl(row.slug) : null,
      receipt: receipt ? camelRow(receipt) : null,
      events: events.map(camelRow),
    };
  }

  async function locked(db, id) {
    const { rows: [row] } = await db.query("SELECT * FROM public.manual_orders WHERE order_id=$1 FOR UPDATE", [id]);
    if (!row) throw new ApiError(404, "NOT_FOUND", "Pesanan tidak ditemukan.");
    return row;
  }

  return {
    list: (actor, query) => run(actor, db => {
      // from/to are validated ISO dates (YYYY-MM-DD), so they can be written into the query as literals.
      const bounds = [query.from && `y.created_at >= '${query.from}'::date`, query.to && `y.created_at < '${query.to}'::date + 1`].filter(Boolean);
      const table = bounds.length ? `(SELECT y.* FROM ${listSource} y WHERE ${bounds.join(" AND ")})` : listSource;
      return pageQuery(db, query, {
        table, date: "x.updated_at",
        filters: [["x.payment_status", query.paymentStatus], ["x.production_status", query.productionStatus], ["x.assigned_admin_id", query.assignedAdminId]],
        search: "concat_ws(' ',x.reference,x.contact_name,x.contact_whatsapp,x.template_name,x.linked_email)",
      });
    }),

    detail: (actor, id) => run(actor, db => detail(db, id)),

    create: (actor, input) => run(actor, async db => {
      const whatsapp = normalizePhone(input.contact.whatsappNumber);
      if (!whatsapp) {
        throw new ApiError(422, "INVALID_WHATSAPP", "Nomor WhatsApp pelanggan tidak valid.", { "contact.whatsappNumber": "Gunakan nomor HP Indonesia." });
      }
      const payload = { ...input, idempotencyKey: undefined, contact: { ...input.contact, whatsappNumber: whatsapp } };
      const { result } = await withIdempotency(db, { scope: actor, operation: "manual-order", key: input.idempotencyKey, payload }, async () => {
        let linked = null;
        if (input.linkEmail) {
          const { rows: [profile] } = await db.query(
            "SELECT id FROM public.profiles WHERE lower(email)=lower($1) AND role='USER' AND status='ACTIVE'", [input.linkEmail]);
          if (!profile) throw new ApiError(422, "ACCOUNT_NOT_FOUND", "Tidak ada akun pelanggan aktif dengan email ini.", { linkEmail: "Akun tidak ditemukan." });
          linked = profile.id;
        }
        const { rows: [template] } = await db.query(
          "SELECT current_version_id FROM public.templates WHERE id=$1 AND status='PUBLISHED'", [input.templateId]);
        if (!template?.current_version_id) throw new ApiError(422, "ITEM_UNAVAILABLE", "Template belum atau tidak lagi dijual.");
        const { rows: [contact] } = await db.query(
          `INSERT INTO public.order_contacts (display_name, whatsapp_number, linked_user_id, created_by) VALUES ($1,$2,$3,$4) RETURNING id`,
          [input.contact.displayName, whatsapp, linked, actor]);
        const { serviceMode } = await readOrderSettings(db);
        const { rows: [created] } = await db.query("SELECT public.create_manual_order($1,$2,$3,$4,$5,$6,$7) AS id",
          [actor, contact.id, merchantReference(), template.current_version_id, input.bundleId, input.expectedAmount, serviceMode]);
        await audit(db, actor, "CREATE_MANUAL_ORDER", "order", created.id,
          { after: { templateId: input.templateId, bundleId: input.bundleId, amount: input.expectedAmount, linked: Boolean(linked) } });
        return { id: created.id };
      });
      return detail(db, result.id);
    }),

    verifyPayment: (actor, id, input) => run(actor, async db => {
      const { rows: [result] } = await db.query(
        "SELECT * FROM public.confirm_manual_payment($1,$2,$3,$4,$5,$6,$7,NULL,$8)",
        [actor, id, input.provider, input.merchantAccountId, input.merchantTransactionRef, input.amount, input.receivedAt, input.notes ?? null]);
      if (!result.replayed) {
        await audit(db, actor, "VERIFY_MANUAL_PAYMENT", "order", id, {
          after: { provider: input.provider, amount: input.amount, invitationId: result.invitation_id }, reason: input.reason });
      }
      return detail(db, id);
    }),

    assign: (actor, id, input) => run(actor, async db => {
      const row = await locked(db, id);
      if (row.version !== input.version) throw new ApiError(409, "STALE_REVISION", "Pesanan sudah diubah admin lain. Muat ulang data.");
      if (input.adminId) {
        const { rows: [admin] } = await db.query("SELECT 1 FROM public.profiles WHERE id=$1 AND role='SUPER_ADMIN' AND status='ACTIVE'", [input.adminId]);
        if (!admin) throw new ApiError(422, "INVALID_ADMIN", "Admin tidak ditemukan.");
      }
      await db.query("UPDATE public.manual_orders SET assigned_admin_id=$2, version=version+1, updated_at=clock_timestamp() WHERE order_id=$1",
        [id, input.adminId]);
      await db.query(
        `INSERT INTO public.production_events (order_id, event_type, actor_id, reason) VALUES ($1,'ASSIGNED',$2,$3)`,
        [id, actor, input.adminId ? "Ditugaskan" : "Penugasan dilepas"]);
      return detail(db, id);
    }),

    advance: (actor, id, input) => run(actor, async db => {
      await db.query("SELECT public.advance_manual_order($1,$2,$3,$4,$5)", [actor, id, input.version, input.to, input.note ?? null]);
      return detail(db, id);
    }),

    publish: (actor, id, input) => run(actor, async db => {
      // Same completeness rules as the customer editor: required fields, media and bundle limits.
      const { rows: [invitation] } = await db.query(invitationSelect + " WHERE i.initial_order_id=$1", [id]);
      if (invitation) {
        const { completeness } = await editorState(db, invitation);
        if (!completeness.ready) throw new ApiError(422, "INCOMPLETE_CONTENT", "Isi undangan belum lengkap untuk diterbitkan.", completeness.issues);
      }
      await db.query("SELECT public.publish_manual_order($1,$2,$3,$4)", [actor, id, input.version, input.slug || null]);
      const result = await detail(db, id);
      await audit(db, actor, "PUBLISH_MANUAL_ORDER", "order", id, { after: { slug: result.slug } });
      return result;
    }),

    cancel: (actor, id, input) => run(actor, async db => {
      await db.query("SELECT public.cancel_manual_order($1,$2,$3,$4)", [actor, id, input.version, input.reason]);
      await audit(db, actor, "CANCEL_MANUAL_ORDER", "order", id, { reason: input.reason });
      return detail(db, id);
    }),
  };
}
