// User Backend PRD §07/§10: owned invitations — derived state, available actions and read endpoints.
// The derived state uses the server clock on every read, so an invitation whose expiry passed shows as EXPIRED even
// if the scheduled job has not updated the row yet. Every query is scoped to the authenticated owner.
import { z } from "zod";
import { UserError, ok, page, route } from "./http.mjs";

export const invitationSelect = `
  SELECT i.id, i.user_id, i.initial_order_id, i.template_version_id, i.slug, i.personalization, i.section_preferences, i.status,
    i.is_published, i.activation_deadline, i.activation_expired_at, i.first_published_at, i.expired_at, i.revoked_at, i.deleted_at,
    i.purge_at, i.purged_at, i.revision, i.created_at, i.updated_at,
    o.template_name_snapshot, o.bundle_name_snapshot, o.duration_snapshot, o.activation_window_snapshot, o.max_photos_snapshot,
    o.max_music_size_snapshot, o.features_snapshot, o.bundle_id, o.merchant_order_ref, o.status AS order_status, o.paid_at,
    t.status AS template_status, t.slug AS template_slug, b.extension_enabled AND b.extension_price IS NOT NULL AS extension_available, b.extension_price,
    (SELECT r.status FROM public.refunds r WHERE r.order_id = i.initial_order_id ORDER BY r.created_at DESC LIMIT 1) AS refund_status,
    public.refund_eligible_amount(i.initial_order_id) AS refund_eligible,
    (SELECT count(*)::integer FROM public.invitation_media m WHERE m.invitation_id = i.id AND m.media_type = 'PHOTO') AS photo_count,
    clock_timestamp() AS server_now
  FROM public.invitations i
  JOIN public.orders o ON o.id = i.initial_order_id
  JOIN public.template_versions v ON v.id = i.template_version_id
  JOIN public.templates t ON t.id = v.template_id
  JOIN public.bundles b ON b.id = o.bundle_id`;

const openRefund = status => ["REQUESTED", "APPROVED", "PROCESSING"].includes(status);
const time = value => value ? new Date(value).getTime() : null;

// Display lifecycle (PRD §10): DRAFT, PUBLISHED, UNPUBLISHED, EXPIRED, ACTIVATION_EXPIRED, TRASHED, REFUNDED, PURGED.
export function derivedState(row, now = time(row.server_now)) {
  if (row.status === "PURGED") return "PURGED";
  if (row.status === "REVOKED") return "REFUNDED";
  if (row.deleted_at) return "TRASHED";
  if (row.status === "EXPIRED") return row.activation_expired_at ? "ACTIVATION_EXPIRED" : "EXPIRED";
  if (row.status === "DRAFT") return time(row.activation_deadline) <= now ? "ACTIVATION_EXPIRED" : "DRAFT";
  if (time(row.expired_at) <= now) return "EXPIRED";
  return row.is_published ? "PUBLISHED" : "UNPUBLISHED";
}

const allow = () => ({ allowed: true });
const deny = (reason, message) => ({ allowed: false, reason, message });

// Actions and the reason when unavailable. The database functions re-check every rule under lock.
export function invitationActions(row, now = time(row.server_now)) {
  const state = derivedState(row, now);
  const refunding = openRefund(row.refund_status);
  const retained = !["PURGED", "REFUNDED"].includes(state);
  const trashed = state === "TRASHED";
  const removed = row.template_status === "REMOVED";
  const editable = retained && !trashed;
  const mediaEditable = editable && ["DRAFT", "ACTIVE"].includes(row.status) && !(row.status === "DRAFT" && state === "ACTIVATION_EXPIRED");

  let publish = allow();
  if (!retained) publish = deny("NOT_RETAINED", "Undangan ini sudah tidak tersedia.");
  else if (trashed) publish = deny("TRASHED", "Pulihkan undangan dari Sampah terlebih dahulu.");
  else if (refunding) publish = deny("REFUND_IN_PROGRESS", "Refund sedang diproses untuk undangan ini.");
  else if (state === "ACTIVATION_EXPIRED") publish = deny("DEADLINE_PASSED", "Batas waktu aktivasi sudah lewat. Hubungi admin untuk keputusan selanjutnya.");
  else if (state === "EXPIRED") publish = deny("EXPIRED", "Masa aktif sudah berakhir. Perpanjang undangan untuk menerbitkannya lagi.");
  else if (state === "PUBLISHED") publish = deny("ALREADY_PUBLISHED", "Undangan sudah terbit.");

  let extend = allow();
  if (!row.first_published_at) extend = deny("NOT_PUBLISHED", "Perpanjangan tersedia setelah undangan pertama kali terbit.");
  else if (!retained || trashed) extend = deny("NOT_RETAINED", "Undangan ini tidak dapat diperpanjang.");
  else if (removed) extend = deny("TEMPLATE_REMOVED", "Template sudah dihapus dari katalog sehingga tidak dapat diperpanjang.");
  else if (!row.extension_available) extend = deny("EXTENSION_UNAVAILABLE", "Paket ini tidak menyediakan perpanjangan.");
  else if (refunding) extend = deny("REFUND_IN_PROGRESS", "Refund sedang diproses untuk undangan ini.");

  let refund = allow();
  if (refunding) refund = deny("REFUND_IN_PROGRESS", "Refund sedang diproses.");
  else if (row.first_published_at) refund = deny("ALREADY_PUBLISHED", "Refund setelah undangan terbit memerlukan keputusan kebijakan (hubungi admin).");
  else if (!(BigInt(row.refund_eligible ?? 0) > 0n)) refund = deny("NOT_ELIGIBLE", "Pesanan ini tidak memenuhi syarat refund.");

  return {
    state,
    actions: {
      edit: editable ? allow() : deny(trashed ? "TRASHED" : "NOT_RETAINED", trashed ? "Pulihkan undangan dari Sampah terlebih dahulu." : "Undangan ini sudah tidak dapat disunting."),
      uploadMedia: mediaEditable ? allow() : deny("MEDIA_LOCKED", "Media hanya dapat diubah selama undangan masih draf atau aktif."),
      preview: retained ? allow() : deny("NOT_RETAINED", "Pratinjau tidak tersedia."),
      publish,
      unpublish: state === "PUBLISHED" ? allow() : deny("NOT_PUBLISHED", "Undangan sedang tidak terbit."),
      trash: retained && !trashed ? allow() : deny(trashed ? "TRASHED" : "NOT_RETAINED", "Undangan tidak dapat dipindahkan ke Sampah."),
      restore: trashed && row.status !== "PURGED" ? allow() : deny("NOT_TRASHED", "Undangan tidak berada di Sampah."),
      extend,
      refund,
    },
  };
}

// Names shown for an invitation and used for its slug: the first two "*_name" text values (bride/groom first).
export function coupleNames(personalization) {
  const values = personalization && typeof personalization === "object" ? personalization : {};
  const preferred = ["groom_name", "bride_name"];
  const keys = [...preferred.filter(key => key in values), ...Object.keys(values).filter(key => key.endsWith("_name") && !preferred.includes(key)).sort()];
  return keys.map(key => values[key]).filter(value => typeof value === "string" && value.trim()).map(value => value.trim()).slice(0, 2);
}

export function invitationView(row, { publicUrl = slug => "/" + slug } = {}) {
  const now = time(row.server_now);
  const { state, actions } = invitationActions(row, now);
  const until = state === "DRAFT" ? row.activation_deadline : ["PUBLISHED", "UNPUBLISHED"].includes(state) ? row.expired_at : null;
  const names = coupleNames(row.personalization);
  return {
    id: row.id, slug: row.slug, title: names.length ? names.join(" & ") : row.template_name_snapshot,
    status: row.status, state, isPublished: row.is_published && state === "PUBLISHED",
    publicUrl: state === "PUBLISHED" && row.slug ? publicUrl(row.slug) : null,
    template: { name: row.template_name_snapshot, versionId: row.template_version_id, removed: row.template_status === "REMOVED" },
    bundle: { name: row.bundle_name_snapshot, durationDays: row.duration_snapshot, maxPhotos: row.max_photos_snapshot,
      maxMusicBytes: String(row.max_music_size_snapshot), features: row.features_snapshot },
    order: { id: row.initial_order_id, reference: row.merchant_order_ref, status: row.order_status, paidAt: row.paid_at },
    refund: row.refund_status ? { status: row.refund_status } : null,
    activationDeadline: row.activation_deadline, firstPublishedAt: row.first_published_at, expiredAt: row.expired_at,
    deletedAt: row.deleted_at, purgeAt: row.purge_at, purgedAt: row.purged_at, revision: row.revision,
    photos: { used: row.photo_count, max: row.max_photos_snapshot },
    // Draft countdown is the activation deadline; the active countdown starts at first publication.
    countdown: until ? { kind: state === "DRAFT" ? "ACTIVATION" : "ACTIVE", until,
      remainingSeconds: Math.max(0, Math.floor((time(until) - now) / 1000)) } : null,
    actions, createdAt: row.created_at, updatedAt: row.updated_at, serverNow: row.server_now,
  };
}

// Locks and returns one owned invitation row (404 for missing or foreign ids).
export async function ownedInvitation(db, actorId, id, { lock = false } = {}) {
  if (!z.uuid().safeParse(id).success) throw new UserError("NOT_FOUND", "Undangan tidak ditemukan.");
  if (lock) await db.query("SELECT 1 FROM public.invitations WHERE id=$1 AND user_id=$2 FOR UPDATE", [id, actorId]);
  const { rows: [row] } = await db.query(invitationSelect + " WHERE i.id=$1 AND i.user_id=$2", [id, actorId]);
  if (!row) throw new UserError("NOT_FOUND", "Undangan tidak ditemukan.");
  return row;
}

const filters = {
  draft: "i.status = 'DRAFT' AND i.deleted_at IS NULL",
  active: "i.status = 'ACTIVE' AND i.deleted_at IS NULL",
  expired: "i.status = 'EXPIRED' AND i.deleted_at IS NULL",
  trashed: "i.deleted_at IS NOT NULL AND i.status <> 'PURGED'",
  refunded: "i.status = 'REVOKED'",
  purged: "i.status = 'PURGED'",
};
const listQuery = z.strictObject({
  page: z.coerce.number().int().min(1).max(1000).default(1),
  limit: z.coerce.number().int().min(1).max(50).default(20),
  filter: z.enum(Object.keys(filters)).optional(),
});

export async function listInvitations(db, actorId, query, options) {
  const where = "i.user_id = $1" + (query.filter ? " AND " + filters[query.filter] : "");
  const { rows: [count] } = await db.query(`SELECT count(*)::integer AS total FROM public.invitations i WHERE ${where}`, [actorId]);
  const { rows } = await db.query(`${invitationSelect} WHERE ${where} ORDER BY i.created_at DESC, i.id LIMIT $2 OFFSET $3`,
    [actorId, query.limit, (query.page - 1) * query.limit]);
  return { data: rows.map(row => invitationView(row, options)), meta: { page: query.page, limit: query.limit, total: count.total } };
}

export function createInvitationApi({ transact, publicUrl }) {
  const options = { publicUrl };
  return {
    routes: [
      route("GET", "invitations", async ({ request, actor }) => {
        const query = listQuery.parse(Object.fromEntries(new URL(request.url).searchParams));
        return page(await transact(db => listInvitations(db, actor.id, query, options)));
      }),
      route("GET", "invitations/:id", async ({ actor, params }) =>
        ok(await transact(async db => invitationView(await ownedInvitation(db, actor.id, params.id), options)))),
    ],
  };
}
