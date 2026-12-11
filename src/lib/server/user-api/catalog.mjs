// User Backend PRD §05: public catalog and demo preview (/api/catalog/*, no login).
// Only PUBLISHED templates whose current version is PUBLISHED (views published_catalog/featured_catalog) are returned,
// with safe metadata, public template-image URLs and active bundle prices. thumbnailUrl is the admin-chosen image;
// previewImageUrl is the mobile screenshot of the demo (templates/preview-shots.mjs), null until it is taken.
// No object keys of private files, drafts, customer data or privileged URLs leave this module. Prices here are
// informational: checkout recomputes them.
import { z } from "zod";
import { buckets } from "../storage/config.mjs";
import { validateObjectKey } from "../storage/objects.mjs";
import { customerFields } from "../templates/engine/manifest.mjs";
import { UserError, ok, page, route } from "./http.mjs";
import { publicOrderSettings } from "./order-settings.mjs";

export const catalogQuery = z.strictObject({
  page: z.coerce.number().int().min(1).max(1000).default(1),
  limit: z.coerce.number().int().min(1).max(50).default(12),
  search: z.string().trim().max(100).optional().transform(value => value || undefined),
  category: z.string().regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/).max(80).optional(),
  sort: z.enum(["newest", "oldest", "name", "price_asc", "price_desc"]).default("newest"),
});
const slugParam = z.string().max(120).regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/);

const orderings = {
  newest: "x.published_at DESC NULLS LAST, x.id",
  oldest: "x.published_at ASC NULLS LAST, x.id",
  name: "lower(x.name), x.id",
  price_asc: "starting_price ASC NULLS LAST, lower(x.name), x.id",
  price_desc: "starting_price DESC NULLS LAST, lower(x.name), x.id",
};

const money = value => value === null || value === undefined ? null : String(value);

// Public URL of a template image (public bucket); null without a key.
export function publicImageUrl(storageOrigin, key) {
  return key
    ? storageOrigin + "/storage/v1/object/public/" + buckets.images + "/" + validateObjectKey(key).split("/").map(encodeURIComponent).join("/")
    : null;
}

function previewSrcSet(row, publicImage) {
  if (!row.preview_key) return null;
  const master = `${publicImage(row.preview_key)} ${row.preview_width}w`;
  return row.preview_small_key ? `${publicImage(row.preview_small_key)} ${row.preview_small_width}w, ${master}` : master;
}

export function createCatalogQueries({ db, storageOrigin }) {
  const publicImage = key => publicImageUrl(storageOrigin, key);
  const columns = `x.id, x.slug, x.name, x.description, x.version_id, x.published_at, c.slug AS category_slug, c.name AS category_name,
    public.version_thumbnail_key(x.version_id) AS thumbnail_key,
    (SELECT s.object_key FROM public.template_preview_shots s WHERE s.template_version_id = x.version_id) AS preview_key,
    (SELECT s.width FROM public.template_preview_shots s WHERE s.template_version_id = x.version_id) AS preview_width,
    (SELECT s.small_key FROM public.template_preview_shots s WHERE s.template_version_id = x.version_id) AS preview_small_key,
    (SELECT s.small_width FROM public.template_preview_shots s WHERE s.template_version_id = x.version_id) AS preview_small_width,
    (SELECT min(coalesce(tb.price_override, b.price)) FROM public.template_bundles tb JOIN public.bundles b ON b.id = tb.bundle_id
     WHERE tb.template_id = x.id AND tb.is_active AND b.is_active) AS starting_price`;
  const item = row => ({
    id: row.id, slug: row.slug, name: row.name, description: row.description,
    category: { slug: row.category_slug, name: row.category_name },
    thumbnailUrl: publicImage(row.thumbnail_key), previewImageUrl: publicImage(row.preview_key),
    // Width-described srcset of the shot (phone variant + master) for responsive card images; null until taken.
    previewImageSrcSet: previewSrcSet(row, publicImage), startingPrice: money(row.starting_price),
    publishedAt: row.published_at, ...(row.position !== undefined && { position: row.position }),
  });

  return {
    async listTemplates(query) {
      const conditions = ["c.is_active"];
      const params = [];
      if (query.search) {
        params.push(query.search.toLowerCase());
        conditions.push(`strpos(lower(concat_ws(' ', x.name, x.slug, x.description, c.name)), $${params.length}) > 0`);
      }
      if (query.category) {
        params.push(query.category);
        conditions.push(`c.slug = $${params.length}`);
      }
      const from = `public.published_catalog x JOIN public.categories c ON c.slug = x.category_slug WHERE ${conditions.join(" AND ")}`;
      const { rows: [count] } = await db.query(`SELECT count(*)::integer AS total FROM ${from}`, params);
      const { rows } = await db.query(
        `SELECT * FROM (SELECT ${columns} FROM ${from}) x ORDER BY ${orderings[query.sort]}
         LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
        [...params, query.limit, (query.page - 1) * query.limit],
      );
      return { data: rows.map(item), meta: { page: query.page, limit: query.limit, total: count.total } };
    },

    async templateDetail(slug) {
      const { rows: [row] } = await db.query(
        `SELECT ${columns}, v.version AS version_number, v.manifest
         FROM public.published_catalog x JOIN public.categories c ON c.slug = x.category_slug
         JOIN public.template_versions v ON v.id = x.version_id WHERE x.slug = $1`, [slug],
      );
      if (!row) return null;
      // Design images per slot (the version's own images and the manifest's slots): the template's photo folder
      // ("Foto Dasar") wins over the version's own copy, as in the rendered invitation (engine/package.mjs).
      const { rows: images } = await db.query(
        `SELECT s.slot, coalesce(i.name, format('image-%s.webp', lpad(s.slot::text, 2, '0'))) AS name,
           coalesce(f.object_key, i.object_key) AS object_key,
           coalesce(f.width, i.width) AS width, coalesce(f.height, i.height) AS height
         FROM (SELECT (e->>'slot')::integer AS slot FROM jsonb_array_elements(coalesce($3::jsonb -> 'images' -> 'slots', '[]'::jsonb)) e
               UNION SELECT slot FROM public.template_images WHERE template_version_id = $1 AND bucket = $2) s
         LEFT JOIN public.template_images i ON i.template_version_id = $1 AND i.slot = s.slot AND i.bucket = $2
         LEFT JOIN public.templates t ON t.id = $4
         LEFT JOIN public.photo_folder_items f ON f.folder_id = t.photo_folder_id AND f.role = 'image_' || s.slot
         WHERE coalesce(f.object_key, i.object_key) IS NOT NULL ORDER BY s.slot`,
        [row.version_id, buckets.images, JSON.stringify(row.manifest ?? {}), row.id],
      );
      const { rows: bundles } = await db.query(
        `SELECT b.id, b.slug, b.name, b.description, coalesce(tb.price_override, b.price) AS price, b.duration_days,
           b.activation_window_days, b.max_photos, b.max_music_size, b.extension_enabled, b.features
         FROM public.template_bundles tb JOIN public.bundles b ON b.id = tb.bundle_id
         WHERE tb.template_id = $1 AND tb.is_active AND b.is_active ORDER BY coalesce(tb.price_override, b.price), b.name`, [row.id],
      );
      const manifest = row.manifest ?? {};
      return {
        ...item(row),
        version: { id: row.version_id, number: row.version_number },
        images: images.map(image => ({ slot: image.slot, name: image.name, url: publicImage(image.object_key), width: image.width, height: image.height })),
        sections: (manifest.sections ?? []).filter(section => section.enabled)
          .sort((a, b) => a.order - b.order).map(section => ({ key: section.key, required: section.required })),
        components: manifest.components ?? [],
        // Customer fields (manifest fields and replaceable design photos), for the "Coba edit" form: labels and types only.
        fields: customerFields(manifest).map(field => ({
          key: field.key, type: field.type, label: field.label ?? null, required: Boolean(field.required),
          ...(field.maxLength && { maxLength: field.maxLength }), ...(field.maxItems && { maxItems: field.maxItems }),
          ...(field.designSlot && { designSlot: field.designSlot }),
        })),
        bundles: bundles.map(bundle => ({
          id: bundle.id, slug: bundle.slug, name: bundle.name, description: bundle.description, price: money(bundle.price),
          durationDays: bundle.duration_days, activationWindowDays: bundle.activation_window_days, maxPhotos: bundle.max_photos,
          maxMusicBytes: money(bundle.max_music_size), extensionEnabled: bundle.extension_enabled, features: bundle.features,
        })),
      };
    },

    async categories() {
      const { rows } = await db.query(
        `SELECT c.slug, c.name, c.description, count(x.id)::integer AS template_count
         FROM public.categories c LEFT JOIN public.published_catalog x ON x.category_slug = c.slug
         WHERE c.is_active GROUP BY c.id ORDER BY c.sort_order, lower(c.name)`,
      );
      return rows.map(row => ({ slug: row.slug, name: row.name, description: row.description, templateCount: row.template_count }));
    },

    // The Collection is exactly what admins curated, in position order. It is never padded or deduplicated here.
    async collection() {
      const { rows: [state] } = await db.query("SELECT active FROM public.featured_collection_state WHERE singleton");
      if (!state?.active) return { available: false, items: [] };
      const { rows } = await db.query(
        `SELECT * FROM (SELECT ${columns}, x.position FROM public.featured_catalog x
         JOIN public.categories c ON c.slug = x.category_slug) x ORDER BY x.position`,
      );
      return { available: true, items: rows.map(item) };
    },

    // Mobile "Template Unggulan": 0–3 admin-chosen templates, in order. Unavailable ones are omitted by the view; the
    // list is never padded. Separate from The Collection above.
    async mobileFeatured() {
      const { rows: [state] } = await db.query("SELECT revision::text FROM public.mobile_featured_state WHERE singleton");
      const { rows } = await db.query(
        `SELECT * FROM (SELECT ${columns}, x.position FROM public.mobile_featured_catalog x
         JOIN public.categories c ON c.slug = x.category_slug) x ORDER BY x.position LIMIT 3`,
      );
      return { revision: Number(state?.revision ?? 0), items: rows.map(item) };
    },

    // Assisted Order PRD v1.4: how the site takes orders (mode and WhatsApp number only).
    orderSettings() {
      return publicOrderSettings(db);
    },
    async bundles() {
      const { rows } = await db.query(
        `SELECT id, slug, name, description, price, duration_days, activation_window_days, max_photos, max_music_size, extension_enabled, features
         FROM public.bundles WHERE is_active ORDER BY price, name`,
      );
      return rows.map(bundle => ({
        id: bundle.id, slug: bundle.slug, name: bundle.name, description: bundle.description, price: money(bundle.price),
        durationDays: bundle.duration_days, activationWindowDays: bundle.activation_window_days, maxPhotos: bundle.max_photos,
        maxMusicBytes: money(bundle.max_music_size), extensionEnabled: bundle.extension_enabled, features: bundle.features,
      }));
    },

    async versionForSlug(slug) {
      const { rows: [row] } = await db.query("SELECT version_id FROM public.published_catalog WHERE slug = $1", [slug]);
      return row?.version_id ?? null;
    },
  };
}

// queries: createCatalogQueries(...) (optionally wrapped by a tag-invalidated cache). demo(versionId, options) renders
// the engine demo. frameAncestors: customer frontend origins allowed to embed the demo in an iframe.
export function createCatalogApi({ queries, demo, tryOnShell, frameAncestors = () => [] }) {
  const notFound = () => new UserError("NOT_FOUND", "Template tidak ditemukan.");
  const query = request => Object.fromEntries(new URL(request.url).searchParams);
  const publicRoute = (method, pattern, handler, limit) => route(method, pattern, handler, { auth: "none", limit });

  return {
    routes: [
      publicRoute("GET", "templates", async ({ request }) => page(await queries.listTemplates(catalogQuery.parse(query(request))))),
      publicRoute("GET", "templates/:slug", async ({ params }) => {
        const detail = slugParam.safeParse(params.slug).success ? await queries.templateDetail(params.slug) : null;
        if (!detail) throw notFound();
        return ok(detail);
      }),
      publicRoute("GET", "templates/:slug/preview", async ({ request, params }) => {
        const versionId = slugParam.safeParse(params.slug).success ? await queries.versionForSlug(params.slug) : null;
        if (!versionId) throw notFound();
        const values = Object.fromEntries([...new URL(request.url).searchParams].slice(0, 10));
        const document = await demo(versionId, { values, frameAncestors: [...frameAncestors()] });
        return { html: document.html, headers: document.headers };
      }, { group: "preview", max: 30 }),
      // "Coba edit": the demo document with markers instead of values, plus the sample values (see engine tryOnShell).
      // The visitor's values stay in the browser; this request carries none.
      publicRoute("GET", "templates/:slug/try-on", async ({ params }) => {
        const versionId = slugParam.safeParse(params.slug).success ? await queries.versionForSlug(params.slug) : null;
        if (!versionId) throw notFound();
        return ok(await tryOnShell(versionId));
      }, { group: "preview", max: 30 }),
      publicRoute("GET", "categories", async () => ok(await queries.categories())),
      publicRoute("GET", "collection", async () => ok(await queries.collection())),
      publicRoute("GET", "mobile-featured", async () => ok(await queries.mobileFeatured())),
      publicRoute("GET", "bundles", async () => ok(await queries.bundles())),
      publicRoute("GET", "order-settings", async () => ok(await queries.orderSettings())),
    ],
  };
}
