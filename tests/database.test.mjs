import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { PGlite } from "@electric-sql/pglite";
import { seedDatabase } from "../prisma/seed-data.mjs";

const actor = "11111111-1111-4111-8111-111111111111";
const customer = "22222222-2222-4222-8222-222222222222";
const readSql = (name) => readFile(new URL("../prisma/" + name, import.meta.url), "utf8");
const pgError = (code) => (error) => error.code === code;

test("admin database migration and demo seed", async (t) => {
  const db = new PGlite();
  t.after(() => db.close());
  await db.exec(await readSql("shadow-auth.sql"));
  await db.exec(await readSql("migrations/20261204000000_admin_foundation/migration.sql"));
  await db.query("INSERT INTO auth.users (id, email) VALUES ($1, 'admin@example.test'), ($2, 'user@example.test')", [actor, customer]);
  await db.query(
    `INSERT INTO public.profiles (id, full_name, email, role)
     VALUES ($1, 'Admin Uji', 'admin@example.test', 'SUPER_ADMIN'), ($2, 'Pelanggan Uji', 'user@example.test', 'USER')`,
    [actor, customer],
  );

  async function rows(sql, params) {
    return (await db.query(sql, params)).rows;
  }

  await t.test("seeds categories, a configured Basic package and reusable demo catalog", async () => {
    await seedDatabase(db);
    assert.equal((await rows("SELECT * FROM public.categories")).length, 5);
    assert.equal((await rows("SELECT * FROM public.bundles")).length, 0);
    const basic = { price: "99000", activationWindow: 10, maxMusicSize: "0" };
    await seedDatabase(db, { basic, demoActorId: actor });
    const before = await rows("SELECT * FROM public.featured_catalog ORDER BY position");
    assert.deepEqual(before.map(({ position }) => position), [1, 2, 3, 4, 5, 6, 7]);
    assert.equal(before[0].name, "Ivory Vow");
    assert.equal((await rows("SELECT * FROM public.template_bundles")).length, 7);
    const [bundle] = await rows("SELECT price::text, duration_days, max_photos FROM public.bundles");
    assert.deepEqual(bundle, { price: "99000", duration_days: 7, max_photos: 4 });

    const beforeAudit = (await rows("SELECT * FROM public.audit_logs")).length;
    await seedDatabase(db, { basic, demoActorId: actor });
    assert.deepEqual(await rows("SELECT * FROM public.featured_catalog ORDER BY position"), before);
    assert.equal((await rows("SELECT * FROM public.audit_logs")).length, beforeAudit);
    assert.equal((await rows("SELECT * FROM public.templates WHERE status = 'DRAFT'")).length, 1);
  });

  const [{ id: draftId, version_id: versionId, category_id: categoryId }] = await rows(
    `SELECT t.id, t.category_id, v.id AS version_id
     FROM public.templates t JOIN public.template_versions v ON v.template_id = t.id WHERE t.slug = 'demo-draft-contoh'`,
  );
  const [published] = await rows("SELECT id, version_id FROM public.featured_catalog ORDER BY position LIMIT 1");

  await t.test("validates slug, version, section, slots and current version", async () => {
    await assert.rejects(db.query(
      "SELECT public.create_template_draft($1, $2, 'Duplicate', 'demo-draft-contoh', '')", [actor, categoryId],
    ), pgError("23505"));
    await assert.rejects(db.query(
      "INSERT INTO public.template_versions (template_id, version, created_by) VALUES ($1, 1, $2)", [draftId, actor],
    ), pgError("23505"));
    await assert.rejects(db.query(
      "INSERT INTO public.template_sections (template_version_id, section_key, name, section_type, html_key, sort_order) VALUES ($1, 'cover', 'Dup', 'COVER', 'x', 99)",
      [versionId],
    ), pgError("23505"));
    await assert.rejects(db.query(
      "UPDATE public.template_sections SET is_enabled = false WHERE template_version_id = $1 AND is_required", [versionId],
    ), pgError("23514"));
    await assert.rejects(db.query(
      `INSERT INTO public.template_images (template_version_id, slot, name, bucket, object_key, mime_type, file_size, width, height, checksum)
       VALUES ($1, 4, 'Slot 4', 'template-images', 'slot-4.webp', 'image/webp', 1, 1, 1, 'demo')`, [versionId],
    ), pgError("23514"));
    await assert.rejects(db.query(
      "UPDATE public.templates SET current_version_id = $1 WHERE id = $2", [published.version_id, draftId],
    ), pgError("23503"));
    await assert.rejects(db.query(
      "UPDATE public.templates SET current_version_id = $1, status = 'PUBLISHED' WHERE id = $2", [versionId, draftId],
    ), pgError("23514"));
    await assert.rejects(db.query(
      "UPDATE public.template_versions SET thumbnail_slot = 3 WHERE id = $1", [versionId],
    ), pgError("23503"));
  });

  await t.test("reorders only a complete draft permutation and records the change", async () => {
    const sections = () => rows("SELECT id FROM public.template_sections WHERE template_version_id = $1 ORDER BY sort_order", [versionId]);
    const before = await sections();
    const reversed = before.toReversed();
    await assert.rejects(db.query(
      "SELECT public.reorder_template_sections($1, $2, $3::uuid[])", [customer, versionId, reversed.map(({ id }) => id)],
    ), pgError("42501"));
    await assert.rejects(db.query(
      "SELECT public.reorder_template_sections($1, $2, $3::uuid[])", [actor, versionId, reversed.map(() => reversed[0].id)],
    ), pgError("23514"));
    assert.deepEqual(await sections(), before);
    await db.query("SELECT public.reorder_template_sections($1, $2, $3::uuid[])", [actor, versionId, reversed.map(({ id }) => id)]);
    assert.deepEqual(await sections(), reversed);
    assert.equal((await rows("SELECT * FROM public.audit_logs WHERE action = 'REORDER_SECTIONS'")).length, 1);
  });

  await t.test("keeps published versions immutable and only allows valid featured changes", async () => {
    await assert.rejects(db.query(
      "UPDATE public.template_versions SET css_key = 'overwrite.css' WHERE id = $1", [published.version_id],
    ), pgError("23514"));
    await assert.rejects(db.query(
      "DELETE FROM public.template_sections WHERE template_version_id = $1", [published.version_id],
    ), pgError("23514"));
    await assert.rejects(db.query(
      "UPDATE public.templates SET status = 'ARCHIVED' WHERE id = $1", [published.id],
    ), pgError("23514"));
    await assert.rejects(db.query("DELETE FROM public.featured_collection WHERE position = 1"), pgError("23514"));
    const before = await rows("SELECT id FROM public.featured_catalog ORDER BY position");
    await assert.rejects(db.query(
      "SELECT public.replace_featured_collection($1::uuid[], $2)", [before.map(() => published.id), actor],
    ), pgError("23514"));
    await assert.rejects(db.query(
      "SELECT public.replace_featured_collection($1::uuid[], $2)", [[draftId, ...before.slice(1).map(({ id }) => id)], actor],
    ), pgError("23514"));
    assert.deepEqual(await rows("SELECT id FROM public.featured_catalog ORDER BY position"), before);
    await assert.rejects(db.query("DELETE FROM public.audit_logs"), pgError("23514"));
  });

  await t.test("archives a featured template and installs a replacement in the same transaction", async () => {
    const oldCollection = await rows("SELECT id FROM public.featured_catalog ORDER BY position");
    await db.query("BEGIN");
    try {
      await db.query(
        `INSERT INTO public.template_images
         (template_version_id, slot, name, bucket, object_key, mime_type, file_size, width, height, checksum)
         VALUES ($1, 1, 'Dummy', 'template-images', 'replacement.webp', 'image/webp', 1, 1, 1, 'demo')`, [versionId],
      );
      await db.query(
        `UPDATE public.template_versions SET status = 'VALIDATING', css_key = 'replacement.css',
         manifest_key = 'replacement.json', manifest = '{}', thumbnail_slot = 1, checksum = 'demo' WHERE id = $1`, [versionId],
      );
      await db.query("UPDATE public.template_versions SET status = 'READY' WHERE id = $1", [versionId]);
      await db.query("UPDATE public.template_versions SET status = 'PUBLISHED', published_at = now() WHERE id = $1", [versionId]);
      await db.query("UPDATE public.templates SET status = 'PUBLISHED', current_version_id = $1 WHERE id = $2", [versionId, draftId]);
      await db.query("UPDATE public.templates SET status = 'ARCHIVED' WHERE id = $1", [published.id]);
      const replacement = [draftId, ...oldCollection.slice(1).map(({ id }) => id)];
      await db.query("SELECT public.replace_featured_collection($1::uuid[], $2)", [replacement, actor]);
      await db.query("COMMIT");
    } catch (error) {
      await db.query("ROLLBACK");
      throw error;
    }
    const newCollection = await rows("SELECT id FROM public.featured_catalog ORDER BY position");
    assert.deepEqual(newCollection, [{ id: draftId }, ...oldCollection.slice(1)]);
    assert.equal((await rows("SELECT status FROM public.template_versions WHERE id = $1", [published.version_id]))[0].status, "PUBLISHED");
  });

  await t.test("exposes only published catalog and does not grant clients access to write functions", async () => {
    await db.exec("SET ROLE anon");
    try {
      const catalog = await rows("SELECT * FROM public.published_catalog");
      assert.equal(catalog.length, 7);
      assert.equal(Object.hasOwn(catalog[0], "manifest"), false);
      assert.equal(Object.hasOwn(catalog[0], "css_key"), false);
      await assert.rejects(db.query("SELECT * FROM public.template_versions"), pgError("42501"));
      await assert.rejects(db.query("SELECT public.require_database_admin($1)", [actor]), pgError("42501"));
    } finally {
      await db.exec("RESET ROLE");
    }

    await db.exec("SET ROLE authenticated");
    try {
      await db.query("SELECT set_config('request.jwt.claim.sub', $1, false)", [customer]);
      assert.deepEqual(await rows("SELECT id FROM public.profiles"), [{ id: customer }]);
      await assert.rejects(db.query("UPDATE public.profiles SET role = 'SUPER_ADMIN'"), pgError("42501"));
      await assert.rejects(db.query(
        "SELECT public.create_template_draft($1, $2, 'Illegal', 'illegal', '')", [actor, categoryId],
      ), pgError("42501"));
    } finally {
      await db.exec("RESET ROLE");
    }
  });
});
