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
  const items = rows.map(row => ({
    id: row.id, revision: row.revision, available: row.available, addedAt: row.created_at, updatedAt: row.updated_at,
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
  return { items, count: items.length, estimatedTotal: String(estimatedTotal), currency: "IDR", maxItems: maxCartItems };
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
          const cartId = await lockCart(db, actor.id);
          if (!await offerAvailable(db, input.templateId, input.bundleId)) {
            throw new UserError("ITEM_UNAVAILABLE", "Template atau paket ini sedang tidak tersedia.");
          }
          const { rows: [existing] } = await db.query(
            "SELECT id FROM public.cart_items WHERE cart_id=$1 AND template_id=$2 AND bundle_id=$3", [cartId, input.templateId, input.bundleId],
          );
          if (existing) throw new UserError("ALREADY_IN_CART", "Template dengan paket ini sudah ada di keranjang.", { itemId: existing.id });
          const { rows: [{ count }] } = await db.query("SELECT count(*)::integer AS count FROM public.cart_items WHERE cart_id=$1", [cartId]);
          if (count >= maxCartItems) throw new UserError("LIMIT_REACHED", `Keranjang penuh (maksimal ${maxCartItems} item). Hapus item lain dulu.`);
          const { rows: [row] } = await db.query(
            "INSERT INTO public.cart_items (cart_id, template_id, bundle_id) VALUES ($1,$2,$3) RETURNING id, revision",
            [cartId, input.templateId, input.bundleId],
          );
          return { id: row.id, revision: row.revision, count: count + 1 };
        });
        return created(item);
      }, { limit: { group: "cart-write", max: 30 } }),

      // Change the bundle of a line. revision guards against an edit from another tab or device.
      route("PATCH", "cart/items/:id", async ({ request, actor, params }) => {
        const input = await readJson(request, updateInput, { limit: 1024 });
        return ok(await transact(async db => {
          await lockCart(db, actor.id);
          const item = await ownedCartItem(db, actor.id, params.id);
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
        await db.query("DELETE FROM public.cart_items WHERE id=$1", [item.id]);
        return { id: item.id, deleted: true };
      })), { limit: { group: "cart-write", max: 30 } }),
    ],
  };
}
