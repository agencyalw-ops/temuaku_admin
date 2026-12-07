// Payment Recovery & Cart PRD v1.1 §6–9: the customer's cart (/api/user/cart…).
// A cart line is a template + bundle the customer may buy later. It creates no order, payment, invitation or version
// reservation, and its price is an estimate: checkout (checkout.mjs) recomputes price, version and voucher from the
// database and buys one line per transaction. A line is removed after a verified payment only if it was not changed
// while the customer was paying (revision, see payments.mjs). Only the owner's cart is ever read or changed.
import { z } from "zod";
import { readJson } from "../admin-api/http.mjs";
import { buckets } from "../storage/config.mjs";
import { publicImageUrl } from "./catalog.mjs";
import { UserError, created, ok, route } from "./http.mjs";

export const maxCartItems = 30;
const itemInput = z.strictObject({ templateId: z.uuid(), bundleId: z.uuid() });
const updateInput = z.strictObject({ bundleId: z.uuid(), revision: z.number().int().positive() });
const restoreInput = z.strictObject({ orderId: z.uuid() });
const closedStates = ["CANCELLED", "EXPIRED", "FAILED"];
// Orders not started from the cart (before PRD v1.2, or restarts of those) are listed with the cart while unpaid;
// closed ones only for this long, so old failed attempts do not linger.
const recoveryDays = 14;

// Cart-first PRD v1.2 §3: the latest order started from each cart line (order_origins), with its latest payment
// attempt. This is the line's "checkout group": earlier orders of the line are restarts or past attempts.
async function lineOrders(db, itemIds) {
  if (!itemIds.length) return new Map();
  const { rows } = await db.query(
    `SELECT DISTINCT ON (x.cart_item_id) x.cart_item_id, o.id, o.merchant_order_ref, o.status, o.amount_idr,
       (SELECT a.status FROM public.payment_attempts a WHERE a.order_id = o.id ORDER BY a.attempt_number DESC LIMIT 1) AS attempt_status,
       EXISTS (SELECT 1 FROM public.order_origins r WHERE r.retry_of_order_id = o.id) AS retried
     FROM public.order_origins x JOIN public.orders o ON o.id = x.order_id
     WHERE x.cart_item_id = ANY($1::uuid[])
     ORDER BY x.cart_item_id, o.created_at DESC, o.id DESC`, [itemIds],
  );
  return new Map(rows.map(row => [row.cart_item_id, row]));
}

export async function latestLineOrder(db, itemId) {
  return (await lineOrders(db, [itemId])).get(itemId) ?? null;
}

// A line whose latest order is still unpaid cannot be changed, removed or checked out again: the running payment
// must finish, expire or be cancelled first (one payable session per line).
export function assertNoActivePayment(order) {
  if (order?.status === "PENDING") {
    throw new UserError("PAYMENT_ACTIVE", "Pembayaran untuk item ini masih berjalan. Lanjutkan atau batalkan dulu.", { orderId: order.id });
  }
}

// What the customer sees and may do for a line (PRD v1.2 §3). Derived from the server's order state; never set by
// the client. FAILED/EXPIRED/CANCELLED of the last attempt is shown as information on an unpaid line.
function linePayment(order, available) {
  if (order?.status === "PENDING") {
    const processing = ["CREATING", "AMBIGUOUS"].includes(order.attempt_status);
    return {
      state: processing ? "PROCESSING" : "AWAITING_PAYMENT", orderId: order.id, reference: order.merchant_order_ref,
      amount: String(order.amount_idr), lastOutcome: null, actions: processing ? ["refresh"] : ["continue", "cancel"],
    };
  }
  const lastOutcome = order && closedStates.includes(order.status) ? order.status : null;
  return {
    state: "UNPAID", orderId: lastOutcome ? order.id : null, reference: lastOutcome ? order.merchant_order_ref : null,
    amount: lastOutcome ? String(order.amount_idr) : null, lastOutcome,
    actions: [...(available ? ["checkout", "edit"] : []), "delete"],
  };
}

// Unpaid orders that are not tied to a cart line: pending ones (to continue or cancel) and recently closed purchases
// that were not restarted (to put back in the cart). Extensions only while pending.
async function recoveryOrders(db, userId) {
  const { rows } = await db.query(
    `SELECT o.id, o.merchant_order_ref, o.order_type, o.status, o.amount_idr, o.created_at, o.template_name_snapshot,
       o.bundle_name_snapshot,
       (SELECT a.status FROM public.payment_attempts a WHERE a.order_id = o.id ORDER BY a.attempt_number DESC LIMIT 1) AS attempt_status
     FROM public.orders o
     WHERE o.user_id = $1
       AND NOT EXISTS (SELECT 1 FROM public.order_origins x WHERE x.order_id = o.id AND x.cart_item_id IS NOT NULL)
       AND NOT EXISTS (SELECT 1 FROM public.order_origins r WHERE r.retry_of_order_id = o.id)
       AND (o.status = 'PENDING'
         OR (o.order_type = 'PURCHASE' AND o.status::text = ANY($2::text[]) AND o.created_at > clock_timestamp() - make_interval(days => $3::integer)
           AND NOT EXISTS (SELECT 1 FROM public.cart_items ci JOIN public.carts c ON c.id = ci.cart_id
             JOIN public.template_versions v ON v.id = o.template_version_id
             WHERE c.user_id = o.user_id AND ci.template_id = v.template_id AND ci.bundle_id = o.bundle_id)))
     ORDER BY o.created_at DESC, o.id LIMIT 20`, [userId, closedStates, recoveryDays],
  );
  return rows.map(row => {
    const pending = row.status === "PENDING";
    const processing = pending && ["CREATING", "AMBIGUOUS"].includes(row.attempt_status);
    return {
      id: row.id, reference: row.merchant_order_ref, type: row.order_type, status: row.status, amount: String(row.amount_idr),
      createdAt: row.created_at, templateName: row.template_name_snapshot, bundleName: row.bundle_name_snapshot,
      state: processing ? "PROCESSING" : pending ? "AWAITING_PAYMENT" : "UNPAID", lastOutcome: pending ? null : row.status,
      actions: processing ? ["refresh"] : pending ? ["continue", "cancel"] : ["restore"],
    };
  });
}

// Same offer rule as checkout quote(): published template with a published current version, active bundle link.
export async function offerAvailable(db, templateId, bundleId) {
  const { rows: [offer] } = await db.query(
    `SELECT 1 FROM public.published_catalog x
     JOIN public.template_bundles tb ON tb.template_id = x.id AND tb.is_active
     JOIN public.bundles b ON b.id = tb.bundle_id AND b.is_active
     WHERE x.id = $1 AND b.id = $2`, [templateId, bundleId],
  );
  return Boolean(offer);
}

// The customer's cart id, created on first write. The upsert also locks the cart row, so concurrent adds of one
// customer run one after another (item limit, duplicate check).
async function lockCart(db, userId) {
  const { rows: [cart] } = await db.query(
    `INSERT INTO public.carts (user_id) VALUES ($1)
     ON CONFLICT (user_id) DO UPDATE SET updated_at = clock_timestamp() RETURNING id`, [userId],
  );
  return cart.id;
}

// An owned cart line, locked. Lines of other customers are reported as not found.
export async function ownedCartItem(db, userId, itemId, { lock = true } = {}) {
  if (!z.uuid().safeParse(itemId).success) throw new UserError("NOT_FOUND", "Item keranjang tidak ditemukan.");
  const { rows: [item] } = await db.query(
    `SELECT ci.* FROM public.cart_items ci JOIN public.carts c ON c.id = ci.cart_id
     WHERE ci.id = $1 AND c.user_id = $2 ${lock ? "FOR UPDATE OF ci" : ""}`, [itemId, userId],
  );
  if (!item) throw new UserError("NOT_FOUND", "Item keranjang tidak ditemukan.");
  return item;
}

export async function cartView(db, userId, storageOrigin) {
  const { rows } = await db.query(
    `SELECT ci.id, ci.revision, ci.template_id, ci.bundle_id, ci.created_at, ci.updated_at,
       t.slug, t.name AS template_name, b.name AS bundle_name,
       coalesce(x.id IS NOT NULL AND tb.is_active AND b.is_active, false) AS available,
       coalesce(tb.price_override, b.price) AS price,
       (SELECT i.object_key FROM public.template_versions v JOIN public.template_images i
          ON i.template_version_id = v.id AND i.slot = v.thumbnail_slot AND i.bucket = '${buckets.images}'
        WHERE v.id = x.version_id) AS thumbnail_key,
       (SELECT s.object_key FROM public.template_preview_shots s WHERE s.template_version_id = x.version_id) AS preview_key
     FROM public.cart_items ci
     JOIN public.carts c ON c.id = ci.cart_id AND c.user_id = $1
     JOIN public.templates t ON t.id = ci.template_id
     JOIN public.bundles b ON b.id = ci.bundle_id
     LEFT JOIN public.template_bundles tb ON tb.template_id = ci.template_id AND tb.bundle_id = ci.bundle_id
     LEFT JOIN public.published_catalog x ON x.id = ci.template_id
     ORDER BY ci.created_at DESC, ci.id`, [userId],
  );
  // Bundles a line can switch to: the active offers of its template.
  const templateIds = [...new Set(rows.filter(row => row.available).map(row => row.template_id))];
  const { rows: options } = templateIds.length ? await db.query(
    `SELECT tb.template_id, b.id, b.name, coalesce(tb.price_override, b.price) AS price
     FROM public.template_bundles tb JOIN public.bundles b ON b.id = tb.bundle_id AND b.is_active
     WHERE tb.is_active AND tb.template_id = ANY($1::uuid[])
     ORDER BY coalesce(tb.price_override, b.price), lower(b.name), b.id`, [templateIds],
  ) : { rows: [] };
  const orders = await lineOrders(db, rows.map(row => row.id));
  const items = rows.map(row => ({
    id: row.id, revision: row.revision, available: row.available, addedAt: row.created_at, updatedAt: row.updated_at,
    payment: linePayment(orders.get(row.id), row.available),
    template: { id: row.template_id, slug: row.slug, name: row.template_name,
      thumbnailUrl: row.available ? publicImageUrl(storageOrigin, row.thumbnail_key) : null,
      previewImageUrl: row.available ? publicImageUrl(storageOrigin, row.preview_key) : null },
    bundle: { id: row.bundle_id, name: row.bundle_name },
    // Estimate only; checkout recomputes it (and applies vouchers).
    estimatedPrice: row.available ? String(row.price) : null,
    bundleOptions: options.filter(option => option.template_id === row.template_id)
      .map(option => ({ id: option.id, name: option.name, price: String(option.price) })),
  }));
  const estimatedTotal = items.reduce((sum, item) => sum + (item.available ? BigInt(item.estimatedPrice) : 0n), 0n);
  return {
    items, count: items.length, estimatedTotal: String(estimatedTotal), currency: "IDR", maxItems: maxCartItems,
    orders: await recoveryOrders(db, userId),
  };
}

// Adds an offer to the customer's cart, or returns the line that already holds it. created: false for an existing line.
// Used by "Beli Sekarang" (checkout.mjs) so a purchase that fails comes back as an unpaid cart line.
export async function ensureCartLine(db, userId, templateId, bundleId) {
  const cartId = await lockCart(db, userId);
  const { rows: [existing] } = await db.query(
    "SELECT * FROM public.cart_items WHERE cart_id=$1 AND template_id=$2 AND bundle_id=$3 FOR UPDATE", [cartId, templateId, bundleId],
  );
  if (existing) return { item: existing, created: false };
  const { rows: [{ count }] } = await db.query("SELECT count(*)::integer AS count FROM public.cart_items WHERE cart_id=$1", [cartId]);
  if (count >= maxCartItems) return { item: null, created: false, full: true };
  const { rows: [item] } = await db.query(
    "INSERT INTO public.cart_items (cart_id, template_id, bundle_id) VALUES ($1,$2,$3) RETURNING *", [cartId, templateId, bundleId],
  );
  return { item, created: true, count: count + 1 };
}

export function createCartApi({ transact, storageOrigin }) {
  return {
    routes: [
      route("GET", "cart", async ({ actor }) => ok(await transact(db => cartView(db, actor.id, storageOrigin))),
        { limit: { group: "cart-read", max: 60 } }),

      // Badge in the top bar: a cheap count.
      route("GET", "cart/count", async ({ actor }) => {
        const { rows: [row] } = await transact(db => db.query(
          `SELECT count(ci.id)::integer AS count FROM public.carts c JOIN public.cart_items ci ON ci.cart_id = c.id
           WHERE c.user_id = $1`, [actor.id]));
        return ok({ count: row.count });
      }, { limit: { group: "cart-read", max: 60 } }),

      route("POST", "cart/items", async ({ request, actor }) => {
        const input = await readJson(request, itemInput, { limit: 1024 });
        const item = await transact(async db => {
          if (!await offerAvailable(db, input.templateId, input.bundleId)) {
            throw new UserError("ITEM_UNAVAILABLE", "Template atau paket ini sedang tidak tersedia.");
          }
          const line = await ensureCartLine(db, actor.id, input.templateId, input.bundleId);
          if (line.full) throw new UserError("LIMIT_REACHED", `Keranjang penuh (maksimal ${maxCartItems} item). Hapus item lain dulu.`);
          if (!line.created) throw new UserError("ALREADY_IN_CART", "Template dengan paket ini sudah ada di keranjang.", { itemId: line.item.id });
          return { id: line.item.id, revision: line.item.revision, count: line.count };
        });
        return created(item);
      }, { limit: { group: "cart-write", max: 30 } }),

      // Change the bundle of a line. revision guards against an edit from another tab or device.
      route("PATCH", "cart/items/:id", async ({ request, actor, params }) => {
        const input = await readJson(request, updateInput, { limit: 1024 });
        return ok(await transact(async db => {
          await lockCart(db, actor.id);
          const item = await ownedCartItem(db, actor.id, params.id);
          assertNoActivePayment(await latestLineOrder(db, item.id));
          if (item.revision !== input.revision) throw new UserError("STALE_REVISION", "Keranjang berubah di tempat lain. Muat ulang.");
          if (item.bundle_id === input.bundleId) return { id: item.id, revision: item.revision };
          if (!await offerAvailable(db, item.template_id, input.bundleId)) {
            throw new UserError("ITEM_UNAVAILABLE", "Paket ini sedang tidak tersedia untuk template tersebut.");
          }
          const { rows: [duplicate] } = await db.query(
            "SELECT id FROM public.cart_items WHERE cart_id=$1 AND template_id=$2 AND bundle_id=$3", [item.cart_id, item.template_id, input.bundleId],
          );
          if (duplicate) throw new UserError("ALREADY_IN_CART", "Template dengan paket ini sudah ada di keranjang.", { itemId: duplicate.id });
          const { rows: [row] } = await db.query(
            `UPDATE public.cart_items SET bundle_id=$2, revision=revision+1, updated_at=clock_timestamp() WHERE id=$1 RETURNING id, revision`,
            [item.id, input.bundleId],
          );
          return row;
        }));
      }, { limit: { group: "cart-write", max: 30 } }),

      route("DELETE", "cart/items/:id", async ({ actor, params }) => ok(await transact(async db => {
        const item = await ownedCartItem(db, actor.id, params.id);
        assertNoActivePayment(await latestLineOrder(db, item.id));
        await db.query("DELETE FROM public.cart_items WHERE id=$1", [item.id]);
        return { id: item.id, deleted: true };
      })), { limit: { group: "cart-write", max: 30 } }),

      // "Kembalikan ke keranjang" for a closed purchase that is not tied to a cart line (see recoveryOrders): the offer
      // goes (back) into the cart and, when the order has no origin yet, the order is linked to that line, so the next
      // checkout of the line restarts it (retry_of_order_id) and it leaves the recovery list. Repeating it is harmless.
      route("POST", "cart/restore", async ({ request, actor }) => {
        const input = await readJson(request, restoreInput, { limit: 1024 });
        return ok(await transact(async db => {
          const { rows: [order] } = await db.query(
            `SELECT o.*, v.template_id, x.order_id AS has_origin, x.cart_item_id AS origin_item,
               EXISTS (SELECT 1 FROM public.order_origins r WHERE r.retry_of_order_id = o.id) AS retried
             FROM public.orders o JOIN public.template_versions v ON v.id = o.template_version_id
             LEFT JOIN public.order_origins x ON x.order_id = o.id
             WHERE o.id=$1 AND o.user_id=$2 FOR UPDATE OF o`, [input.orderId, actor.id],
          );
          if (!order) throw new UserError("NOT_FOUND", "Pesanan tidak ditemukan.");
          if (order.order_type !== "PURCHASE" || !closedStates.includes(order.status) || order.retried) {
            throw new UserError("RETRY_NOT_ELIGIBLE", "Pesanan ini tidak bisa dikembalikan ke keranjang.");
          }
          if (order.origin_item) {
            const { rows: [line] } = await db.query("SELECT id FROM public.cart_items WHERE id=$1", [order.origin_item]);
            if (line) return { itemId: line.id, restored: false };
          }
          if (!await offerAvailable(db, order.template_id, order.bundle_id)) {
            throw new UserError("ITEM_UNAVAILABLE", "Template atau paket ini sudah tidak dijual.");
          }
          const line = await ensureCartLine(db, actor.id, order.template_id, order.bundle_id);
          if (line.full) throw new UserError("LIMIT_REACHED", `Keranjang penuh (maksimal ${maxCartItems} item). Hapus item lain dulu.`);
          if (!order.has_origin) {
            await db.query(
              "INSERT INTO public.order_origins (order_id, cart_item_id, cart_item_revision) VALUES ($1,$2,$3)",
              [order.id, line.item.id, line.item.revision],
            );
          }
          return { itemId: line.item.id, restored: true };
        }));
      }, { limit: { group: "cart-write", max: 30 } }),
    ],
  };
}
