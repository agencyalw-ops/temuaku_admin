import assert from "node:assert/strict";
import { test } from "node:test";
import { createCatalogApi, createCatalogQueries } from "../../src/lib/server/user-api/catalog.mjs";
import { appOrigin, createDatabase, createTestApi, one } from "./setup.mjs";
import { storageOrigin, templateFixture } from "./engine-fixture.mjs";

test("§05 public catalog and demo preview", async t => {
  const db = await createDatabase();
  t.after(() => db.close());
  const fixture = templateFixture();
  const { rows: published } = await db.query("SELECT slug, version_id FROM public.published_catalog ORDER BY slug");
  for (const row of published) fixture.register(row.version_id);
  const call = createTestApi(db, () => ({
    catalog: createCatalogApi({
      queries: createCatalogQueries({ db, storageOrigin }),
      demo: (versionId, options) => fixture.engine.demo(versionId, options),
      tryOnShell: versionId => fixture.engine.tryOnShell(versionId),
      frameAncestors: () => new Set([appOrigin]),
    }),
  }));
  const get = (path, status = 200) => call("GET", path, { token: null, status });
  const { rows: [draft] } = await db.query("SELECT slug FROM public.templates WHERE status <> 'PUBLISHED' LIMIT 1");

  await t.test("lists only published templates without private data", async () => {
    const { json } = await get("templates?limit=50");
    assert.equal(json.meta.total, published.length);
    assert.ok(json.data.length > 0);
    const slugs = json.data.map(item => item.slug);
    assert.ok(draft && !slugs.includes(draft.slug));
    const text = JSON.stringify(json);
    assert.doesNotMatch(text, /template-files|css_key|manifest_key|object_key|user_id|email/);
    for (const item of json.data) {
      assert.deepEqual(Object.keys(item).sort(), ["category", "description", "id", "name", "previewImageSrcSet", "previewImageUrl", "publishedAt", "slug", "startingPrice", "thumbnailUrl"]);
      assert.ok(item.thumbnailUrl === null || item.thumbnailUrl.startsWith(storageOrigin + "/storage/v1/object/public/template-images/"));
      assert.equal(item.previewImageUrl, null);
      assert.equal(item.previewImageSrcSet, null);
      assert.equal(typeof item.startingPrice, "string");
    }
  });

  await t.test("search, category filter, bounded sort and pagination", async () => {
    const first = published[0].slug;
    const { name } = await one(db, "SELECT name FROM public.templates WHERE slug=$1", [first]);
    assert.ok((await get("templates?search=" + encodeURIComponent(name.slice(0, 5)))).json.data.some(item => item.slug === first));
    const { category_slug } = await one(db, "SELECT category_slug FROM public.published_catalog WHERE slug=$1", [first]);
    const filtered = (await get("templates?limit=50&category=" + category_slug)).json.data;
    assert.ok(filtered.length > 0 && filtered.every(item => item.category.slug === category_slug));
    const asc = (await get("templates?limit=50&sort=price_asc")).json.data.map(item => Number(item.startingPrice));
    assert.deepEqual(asc, [...asc].sort((a, b) => a - b));
    const paged = await get("templates?limit=2&page=2");
    assert.equal(paged.json.data.length, Math.min(2, Math.max(0, published.length - 2)));
    assert.deepEqual(paged.json.meta, { page: 2, limit: 2, total: published.length });
    for (const bad of ["templates?limit=51", "templates?sort=random", "templates?page=0", "templates?category=Bad Slug", "templates?unknown=1"]) {
      assert.equal((await call("GET", bad, { token: null })).status, 422, bad);
    }
  });

  await t.test("detail shows active bundle pricing; drafts and unknown slugs are 404", async () => {
    const { json } = await get("templates/" + published[0].slug);
    assert.equal(json.data.version.id, published[0].version_id);
    assert.ok(json.data.bundles.length > 0);
    const basic = json.data.bundles.find(bundle => bundle.slug === "basic");
    assert.equal(basic.price, "99000");
    assert.equal(basic.maxPhotos, 4);
    assert.ok(json.data.sections.every(section => typeof section.required === "boolean"));
    await get("templates/does-not-exist", 404);
    await get("templates/" + draft.slug, 404);
    await get("templates/BAD%20SLUG", 404);
    await db.query("UPDATE public.bundles SET is_active=false WHERE slug='basic'");
    assert.equal((await get("templates/" + published[0].slug)).json.data.bundles.some(bundle => bundle.slug === "basic"), false);
    await db.query("UPDATE public.bundles SET is_active=true WHERE slug='basic'");
  });

  await t.test("mobile featured: 0–3 admin picks in order, unavailable ones omitted, public fields only", async () => {
    assert.deepEqual((await get("mobile-featured")).json.data, { revision: 0, items: [] });
    const { id: adminId } = await one(db, "SELECT id FROM public.profiles WHERE role='SUPER_ADMIN' LIMIT 1");
    const { rows: picks } = await db.query(
      `SELECT x.id, x.slug FROM public.published_catalog x JOIN public.template_versions v ON v.id = x.version_id
       WHERE EXISTS (SELECT 1 FROM public.template_images i WHERE i.template_version_id = v.id AND i.slot = v.thumbnail_slot)
       ORDER BY x.slug LIMIT 2`);
    assert.equal(picks.length, 2);
    const { id: draftId } = await one(db, "SELECT id FROM public.templates WHERE slug=$1", [draft.slug]);
    for (const [position, id] of [[1, picks[1].id], [2, draftId], [3, picks[0].id]]) {
      await db.query("INSERT INTO public.mobile_featured_templates (template_id, position, updated_by) VALUES ($1, $2, $3)", [id, position, adminId]);
    }
    await db.query("UPDATE public.mobile_featured_state SET revision = 1");
    const { json } = await get("mobile-featured");
    assert.equal(json.data.revision, 1);
    assert.deepEqual(json.data.items.map(item => [item.slug, item.position]), [[picks[1].slug, 1], [picks[0].slug, 3]]);
    for (const item of json.data.items) {
      assert.ok(item.thumbnailUrl.startsWith(storageOrigin + "/storage/v1/object/public/template-images/"));
      assert.equal(typeof item.startingPrice, "string");
      assert.ok(item.category.name);
    }
    assert.doesNotMatch(JSON.stringify(json), /object_key|updated_by|email|template-files/);
    // No active bundle: not purchasable, so hidden from the list.
    await db.query("UPDATE public.template_bundles SET is_active=false WHERE template_id=$1", [picks[0].id]);
    assert.deepEqual((await get("mobile-featured")).json.data.items.map(item => item.slug), [picks[1].slug]);
    await db.query("UPDATE public.template_bundles SET is_active=true WHERE template_id=$1", [picks[0].id]);
    await db.query("DELETE FROM public.mobile_featured_templates");
  });

  await t.test("categories and bundles", async () => {
    const categories = (await get("categories")).json.data;
    assert.ok(categories.length > 0);
    assert.equal(categories.reduce((sum, row) => sum + row.templateCount, 0), published.length);
    const bundles = (await get("bundles")).json.data;
    assert.ok(bundles.some(bundle => bundle.slug === "basic" && bundle.price === "99000"));
  });

  await t.test("collection returns the curated seven in order, or an explicit unavailable state", async () => {
    const { json } = await get("collection");
    assert.equal(json.data.available, true);
    assert.equal(json.data.items.length, 7);
    assert.deepEqual(json.data.items.map(item => item.position), [1, 2, 3, 4, 5, 6, 7]);
    assert.equal(new Set(json.data.items.map(item => item.id)).size, 7);
    const empty = await createDatabase({ seed: false });
    try {
      const queries = createCatalogQueries({ db: empty, storageOrigin });
      assert.deepEqual(await queries.collection(), { available: false, items: [] });
    } finally {
      await empty.close();
    }
  });

  await t.test("demo preview renders sample data, escapes demo names and creates nothing", async () => {
    const before = await one(db, "SELECT count(*)::int AS n FROM public.invitations");
    const demo = await call("GET", "templates/" + published[0].slug + "/preview?groom_name=" + encodeURIComponent("<b>Arka</b>"), { token: null, status: 200 });
    assert.match(demo.json, /&lt;b&gt;Arka&lt;\/b&gt; &amp; Anindya/);
    assert.doesNotMatch(demo.json, /<b>Arka/);
    assert.doesNotMatch(demo.json, /Secret disabled section/);
    assert.match(demo.headers.get("Content-Security-Policy"), new RegExp("frame-ancestors 'self' " + appOrigin));
    assert.equal(demo.headers.get("X-Robots-Tag"), "noindex, nofollow, noimageindex");
    assert.equal((await one(db, "SELECT count(*)::int AS n FROM public.invitations")).n, before.n);
    await get("templates/" + draft.slug + "/preview", 404);
  });

  await t.test("coba edit: markers and samples only, the visitor's values never reach the server", async () => {
    const before = await one(db, "SELECT count(*)::int AS n FROM public.invitations");
    const slug = published[0].slug;
    const detail = (await get("templates/" + slug)).json.data;
    assert.ok(Array.isArray(detail.fields));
    const { json } = await call("GET", "templates/" + slug + "/try-on", { token: null, headers: { Origin: appOrigin } });
    const { html, defaults } = json.data;
    // Every value is a marker the browser replaces; no sample value is baked into the document.
    assert.match(html, /<h1>@@tmk:t:groom_name@@ &amp; @@tmk:t:bride_name@@<\/h1>/);
    assert.match(html, /<p>@@tmk:t:message@@<\/p>/);
    assert.match(html, /src="@@tmk:p:cover_photo@@"/);
    assert.match(html, /href="@@tmk:maps@@"/);
    assert.match(html, /data-countdown-target="@@tmk:event_date_iso@@"/);
    assert.match(html, /<img src="@@tmk:gallery@@" alt="Foto galeri" loading="lazy" decoding="async">/);
    assert.doesNotMatch(html, /\{\{|Aditya/);
    assert.match(html, /data-engine-watermark/);
    assert.match(html, /Pratinjau Coba Edit/);
    assert.match(html, /img-src https:\/\/project\.supabase\.co data:/);
    assert.equal(defaults.text.groom_name, "Aditya");
    assert.equal(defaults.photos.cover_photo, null);
    // Design images are replaceable too: a marker in the document, the template image as default.
    const { manifest } = await one(db, "SELECT manifest FROM public.template_versions WHERE id=$1", [published[0].version_id]);
    assert.deepEqual(detail.fields.filter(field => field.designSlot).map(field => [field.key, field.type]),
      (manifest.images?.slots ?? []).map(slot => ["image_" + slot.slot, "image"]));
    assert.doesNotMatch(html, /image-01\.webp/);
    assert.match(defaults.photos.image_1, /image-01\.webp$/);
    assert.match(defaults.maps, /^https:\/\/www\.google\.com\/maps\/search\//);
    assert.ok(defaults.eventDateIso);
    assert.ok(Array.isArray(defaults.gallery));
    // There is no endpoint that accepts visitor values.
    assert.equal((await call("POST", "templates/" + slug + "/try-on", { token: null, body: { values: { groom_name: "Bima" } } })).status, 405);
    await get("templates/" + draft.slug + "/try-on", 404);
    assert.equal((await one(db, "SELECT count(*)::int AS n FROM public.invitations")).n, before.n);
  });

  await t.test("CORS: allowed frontend origin only", async () => {
    const allowed = await call("GET", "categories", { token: null, headers: { Origin: appOrigin } });
    assert.equal(allowed.headers.get("Access-Control-Allow-Origin"), appOrigin);
    assert.equal((await call("GET", "categories", { token: null, headers: { Origin: "https://evil.example" } })).status, 403);
  });
});
