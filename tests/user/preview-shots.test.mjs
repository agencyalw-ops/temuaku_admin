import assert from "node:assert/strict";
import { test } from "node:test";
import sharp from "sharp";
import { createCatalogApi, createCatalogQueries } from "../../src/lib/server/user-api/catalog.mjs";
import { createPreviewShots, shotViewport } from "../../src/lib/server/templates/preview-shots.mjs";
import { createDatabase, createTestApi } from "./setup.mjs";
import { storageOrigin } from "./engine-fixture.mjs";

// Catalog card images: mobile screenshots of the public demo, stored once per published version.
test("preview shots of published versions", async t => {
  const db = await createDatabase();
  t.after(() => db.close());
  const { rows: published } = await db.query("SELECT slug, version_id FROM public.published_catalog ORDER BY slug");
  assert.ok(published.length >= 2);
  const png = await sharp({ create: { width: 780, height: 1688, channels: 3, background: "#e8dccb" } }).png().toBuffer();
  const objects = new Map();
  const storage = {
    async copyObject(bucket, key, verified) {
      if (objects.has(bucket + "/" + key)) throw Object.assign(new Error("exists"), { code: "OBJECT_EXISTS" });
      objects.set(bucket + "/" + key, verified);
    },
    async deleteObject(bucket, key) { objects.delete(bucket + "/" + key); },
  };
  const rendered = [];
  const failing = new Set();
  let launches = 0, closed = 0, captured = 0;
  const launch = async () => {
    launches++;
    return {
      async newPage() {
        let html = "";
        return {
          async setViewport(viewport) { assert.deepEqual(viewport, shotViewport); },
          async setContent(value) { html = value; },
          async screenshot() {
            if (failing.has(html)) throw new Error("render failed");
            return png;
          },
          async close() {},
        };
      },
      async close() { closed++; },
    };
  };
  const shots = createPreviewShots({
    db, storage, launch, settleMs: 0, log: { error() {} }, onCaptured: () => { captured++; },
    demo: async versionId => { rendered.push(versionId); return { html: "<html>" + versionId + "</html>" }; },
  });

  await t.test("nothing pending means no browser", async () => {
    assert.deepEqual(await shots.capture([]), { captured: 0, failed: 0 });
    assert.equal(launches, 0);
  });

  await t.test("captures the newest pending versions once, as WebP under previews/", async () => {
    failing.add("<html>" + published[1].version_id + "</html>");
    const report = await shots.run({ limit: 10 });
    assert.equal(report.failed, 1);
    assert.equal(report.captured, published.length - 1);
    assert.equal(launches, 1);
    assert.equal(closed, 1);
    assert.equal(captured, 1);
    const { rows } = await db.query("SELECT * FROM public.template_preview_shots");
    assert.equal(rows.length, published.length - 1);
    for (const row of rows) {
      assert.match(row.object_key, new RegExp("^previews/" + row.template_version_id + "-[0-9a-f]{12}\.webp$"));
      assert.equal(row.width, 780);
      assert.equal(row.height, 1688);
      const stored = objects.get("template-images/" + row.object_key);
      assert.equal(stored.mimeType, "image/webp");
      assert.equal((await sharp(stored.bytes).metadata()).format, "webp");
    }
    // The failed version stays pending and is retried; the others are not shot again.
    failing.clear();
    rendered.length = 0;
    assert.deepEqual(await shots.pending(10), [published[1].version_id]);
    assert.deepEqual(await shots.run({ limit: 10 }), { captured: 1, failed: 0 });
    assert.deepEqual(rendered, [published[1].version_id]);
    assert.deepEqual(await shots.run({ limit: 10 }), { captured: 0, failed: 0 });
    assert.deepEqual(await shots.captureVersion(published[0].version_id), { captured: 0, failed: 0 });
  });

  await t.test("captureVersion ignores versions that are not the current published one", async () => {
    const { rows: [draft] } = await db.query(
      "SELECT v.id FROM public.template_versions v WHERE NOT EXISTS (SELECT 1 FROM public.published_catalog x WHERE x.version_id = v.id) LIMIT 1");
    if (draft) assert.deepEqual(await shots.captureVersion(draft.id), { captured: 0, failed: 0 });
    const before = launches;
    await shots.captureVersion("00000000-0000-4000-8000-000000000000");
    assert.equal(launches, before);
  });

  await t.test("catalog exposes the shot as previewImageUrl next to thumbnailUrl", async () => {
    const call = createTestApi(db, () => ({
      catalog: createCatalogApi({ queries: createCatalogQueries({ db, storageOrigin }), demo: async () => ({ html: "" }) }),
    }));
    const { json } = await call("GET", "templates?limit=50", { token: null });
    const { rows } = await db.query("SELECT template_version_id, object_key FROM public.template_preview_shots");
    for (const item of json.data) {
      assert.ok(item.previewImageUrl.startsWith(storageOrigin + "/storage/v1/object/public/template-images/previews/"));
    }
    assert.equal(rows.length, json.data.length);
    const detail = (await call("GET", "templates/" + published[0].slug, { token: null })).json.data;
    assert.ok(detail.previewImageUrl.endsWith(".webp"));
  });

  await t.test("the table is server-only and keys must live under previews/", async () => {
    await assert.rejects(db.query(
      "INSERT INTO public.template_preview_shots (template_version_id, object_key, width, height, checksum) VALUES ($1,'x/y.webp',1,1,'c')",
      [published[0].version_id]));
  });
});
