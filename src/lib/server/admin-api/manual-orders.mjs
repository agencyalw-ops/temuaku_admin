// Assisted Order PRD v1.4 §6–8, §10 (stage 2a): WhatsApp orders handled by an admin.
// The database functions (migration 20261219000000_assisted_orders) hold every rule under lock: offer price check,
// exact-amount manual payment with one-use receipts, exactly one draft invitation, production transitions with a
// recorded customer approval, publication through the shared publish_invitation. This module validates input, maps
// database errors to API errors, keeps idempotency for order creation and writes the audit log.
import { randomInt } from "node:crypto";
import { z } from "zod";
import { merchantReference } from "../user-api/checkout.mjs";
import { attachedMedia, editorState, loadManifest, validateContent } from "../user-api/editor.mjs";
import { UserError, userErrorStatus } from "../user-api/http.mjs";
import { withIdempotency } from "../user-api/idempotency.mjs";
import { coupleNames, invitationActions, invitationSelect } from "../user-api/invitations.mjs";
import { createMediaService, mediaCompleteInput, mediaSessionInput } from "../user-api/media.mjs";
import { engineInvitation, mediaResolver, reviewStates } from "../user-api/public-invitation.mjs";
import { readOrderSettings } from "../user-api/order-settings.mjs";
import { normalizePhone } from "../user-api/phone.mjs";
import { slugBase } from "../user-api/slug.mjs";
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
  // Stage 2b: the admin fills in the invitation (same rules as the customer editor) while the order is in production.
  content: z.strictObject({
    revision: version,
    personalization: z.record(z.string(), z.unknown()).optional(),
    sectionPreferences: z.record(z.string(), z.boolean()).optional(),
  }).refine(value => value.personalization !== undefined || value.sectionPreferences !== undefined),
  mediaSession: mediaSessionInput,
  mediaComplete: mediaCompleteInput,
};

// Owner decision (2026-12-08): once paid, the admin may edit (also after publication, changes go live) and publish
// directly; the review steps are optional. Only a cancelled order is closed.
const closedStates = ["CANCELLED"];

// Public slug of a WhatsApp order: a readable part (given by the admin, else the couple names, else the contact) and a
// random code, e.g. "rina-arka-7k3p9x". The database keeps the first slug for good and re-checks reserved words.
const alphabet = "abcdefghijkmnpqrstuvwxyz23456789";
export function manualSlug(text) {
  const code = Array.from({ length: 6 }, () => alphabet[randomInt(alphabet.length)]).join("");
  return slugBase(text).slice(0, 50).replace(/-+$/, "") + "-" + code;
}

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
  // Errors of the shared customer services (editor, media).
  if (error instanceof UserError) return new ApiError(userErrorStatus(error.code) ?? 422, error.code, error.message, error.fields);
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
      ["Photo limit", 422, "LIMIT_REACHED", "Batas foto paket sudah tercapai."],
      ["Music is limited", 422, "LIMIT_REACHED", "Musik hanya satu file sesuai batas ukuran paket."],
      ["editable invitation", 409, "INVALID_STATE", "Media hanya dapat diubah selama undangan masih draf atau aktif."],
    ].find(([needle]) => message.includes(needle));
    if (known) return new ApiError(known[1], known[2], known[3]);
    return new ApiError(422, "INVALID_STATE", "Permintaan tidak memenuhi aturan pesanan.");
  }
  return error;
}

// storage, mediaLimits: the customer media pipeline (stage 2b); engine: shared renderer for the admin preview;
// reviewTokens + reviewUrl: signed review links for the customer.
export function createManualOrderApi({ secured, publicUrl = slug => "/" + slug, storage, mediaLimits, engine, reviewTokens, reviewUrl }) {
  const run = (actor, operation) => secured(actor, operation).catch(error => { throw translate(error); });
  const media = storage && mediaLimits ? createMediaService({ storage, mediaLimits }) : null;

  // The invitation of a WhatsApp order with its production state and the owner segment of its media keys.
  async function manualInvitation(db, orderId, { lock = false } = {}) {
    const { rows: [manual] } = await db.query(
      `SELECT m.production_status, i.id AS invitation_id, public.invitation_media_owner(i.id) AS media_owner
       FROM public.manual_orders m LEFT JOIN public.invitations i ON i.initial_order_id=m.order_id WHERE m.order_id=$1`, [orderId]);
    if (!manual) throw new ApiError(404, "NOT_FOUND", "Pesanan tidak ditemukan.");
    if (!manual.invitation_id) throw new ApiError(409, "INVALID_STATE", "Undangan dibuat setelah pembayaran diverifikasi.");
    if (lock) await db.query("SELECT 1 FROM public.invitations WHERE id=$1 FOR UPDATE", [manual.invitation_id]);
    const { rows: [row] } = await db.query(invitationSelect + " WHERE i.id=$1", [manual.invitation_id]);
    return { ...row, production_status: manual.production_status, media_owner: manual.media_owner };
  }

  function assertWritable(row) {
    if (closedStates.includes(row.production_status)) {
      throw new ApiError(409, "INVALID_STATE", "Pesanan sudah dibatalkan; isi undangan tidak dapat diubah.");
    }
    const { actions } = invitationActions(row);
    if (!actions.edit.allowed) throw new ApiError(409, "INVALID_STATE", actions.edit.message);
  }

  async function editor(db, id) {
    const row = await manualInvitation(db, id);
    return { ...await editorState(db, row), productionStatus: row.production_status, writable: !closedStates.includes(row.production_status) && invitationActions(row).actions.edit.allowed };
  }

  // Media calls go through the customer pipeline with the admin as uploader. id: the order id.
  const mediaAccess = (actor, id) => ({
    transact: work => secured(actor, work),
    load: (db, _id, options) => manualInvitation(db, id, options),
    assertWritable: (_db, row) => assertWritable(row),
    uploader: { userId: null, adminId: actor },
    ownerId: row => row.media_owner,
  });
  const mediaCall = (operation) => {
    if (!media) return Promise.reject(new ApiError(503, "SERVICE_UNAVAILABLE", "Penyimpanan media belum dikonfigurasi."));
    return operation().catch(error => { throw translate(error); });
  };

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
      let base = null;
      if (invitation) {
        const { completeness } = await editorState(db, invitation);
        if (!completeness.ready) throw new ApiError(422, "INCOMPLETE_CONTENT", "Isi undangan belum lengkap untuk diterbitkan.", completeness.issues);
        if (!invitation.slug) {
          const { rows: [contact] } = await db.query(
            "SELECT c.display_name FROM public.manual_orders m JOIN public.order_contacts c ON c.id=m.contact_id WHERE m.order_id=$1", [id]);
          const names = coupleNames(invitation.personalization);
          base = manualSlug(input.slug || (names.length ? names.join(" ") : contact?.display_name));
        }
      }
      await db.query("SELECT public.publish_manual_order($1,$2,$3,$4)", [actor, id, input.version, base]);
      const result = await detail(db, id);
      await audit(db, actor, "PUBLISH_MANUAL_ORDER", "order", id, { after: { slug: result.slug } });
      return result;
    }),

    editor: (actor, id) => run(actor, db => editor(db, id)),

    // Replaces personalization and/or section preferences at the expected invitation revision.
    saveContent: (actor, id, input) => run(actor, async db => {
      const row = await manualInvitation(db, id, { lock: true });
      assertWritable(row);
      if (row.revision !== input.revision) {
        throw new ApiError(409, "STALE_REVISION", "Isi undangan sudah berubah. Muat ulang untuk melihat versi terbaru.", { revision: String(row.revision) });
      }
      const manifest = await loadManifest(db, row.template_version_id);
      const changes = validateContent(manifest, input, await attachedMedia(db, row.id));
      await db.query(
        `UPDATE public.invitations SET personalization=coalesce($3::jsonb, personalization),
           section_preferences=coalesce($4::jsonb, section_preferences), updated_at=clock_timestamp()
         WHERE id=$1 AND revision=$2`,
        [row.id, input.revision, changes.personalization === undefined ? null : JSON.stringify(changes.personalization),
          changes.sectionPreferences === undefined ? null : JSON.stringify(changes.sectionPreferences)]);
      // Content itself is personal data: the audit log only records that it changed.
      await audit(db, actor, "UPDATE_MANUAL_ORDER_CONTENT", "order", id, { after: { invitationId: row.id } });
      return editor(db, id);
    }),

    mediaSession: (actor, id, input) => mediaCall(() => media.startSession(mediaAccess(actor, id), id, input)),
    mediaComplete: (actor, id, input) => mediaCall(() => media.complete(mediaAccess(actor, id), id, input.sessionId)),
    mediaCancel: (actor, id, uploadId) => mediaCall(() => media.cancelUpload(mediaAccess(actor, id), id, uploadId)),
    mediaRemove: (actor, id, mediaId) => mediaCall(() => media.remove(mediaAccess(actor, id), id, mediaId)),
    mediaList: (actor, id) => mediaCall(() => media.list(mediaAccess(actor, id), id)),

    // Admin preview of the saved draft with the production renderer (opened in the admin app only).
    preview: (actor, id) => run(actor, async db => {
      if (!engine) throw new ApiError(503, "SERVICE_UNAVAILABLE", "Renderer belum tersedia.");
      const row = await manualInvitation(db, id);
      if (!invitationActions(row).actions.preview.allowed) throw new ApiError(409, "INVALID_STATE", "Pratinjau tidak tersedia.");
      const { rows: [owner] } = row.user_id ? await db.query("SELECT status FROM public.profiles WHERE id=$1", [row.user_id]) : { rows: [{}] };
      const contact = row.user_id ? null : row.media_owner;
      return engine.ownerPreview(engineInvitation({ ...row, manual_contact_id: contact, owner_status: owner?.status }, "DRAFT"),
        { resolveMedia: mediaResolver(db) });
    }),

    // Signed link the admin sends to the customer for review (72 hours, closed when the order leaves review).
    reviewLink: (actor, id) => run(actor, async db => {
      if (!reviewTokens || !reviewUrl) throw new ApiError(503, "SERVICE_UNAVAILABLE", "Tautan pratinjau belum dikonfigurasi.");
      const row = await manualInvitation(db, id);
      if (!reviewStates.includes(row.production_status)) {
        throw new ApiError(409, "INVALID_STATE", "Tautan pratinjau tersedia sampai undangan terbit; setelah terbit gunakan link undangan.");
      }
      const { token, expiresAt } = reviewTokens.issue(row.id, id);
      await audit(db, actor, "CREATE_MANUAL_REVIEW_LINK", "order", id, { after: { expiresAt } });
      return { url: reviewUrl(token), expiresAt };
    }),

    cancel: (actor, id, input) => run(actor, async db => {
      await db.query("SELECT public.cancel_manual_order($1,$2,$3,$4)", [actor, id, input.version, input.reason]);
      await audit(db, actor, "CANCEL_MANUAL_ORDER", "order", id, { reason: input.reason });
      return detail(db, id);
    }),
  };
}
