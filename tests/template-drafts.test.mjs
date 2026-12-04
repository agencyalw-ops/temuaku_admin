import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { PGlite } from "@electric-sql/pglite";
import { createTemplateDraftService } from "../src/lib/server/templates/drafts.mjs";

const admin = "11111111-1111-4111-8111-111111111111";
const customer = "22222222-2222-4222-8222-222222222222";
const sql = path => readFile(new URL("../prisma/" + path, import.meta.url), "utf8");
const code = expected => error => error.code === expected;

test("template wizard information step", async t => {
  const db = new PGlite();
  t.after(() => db.close());
  await db.exec(await sql("shadow-auth.sql"));
  await db.exec(await sql("migrations/20261204000000_admin_foundation/migration.sql"));
  await db.exec(await sql("migrations/20261204010000_storage_lifecycle/migration.sql"));
  for (const [id, role] of [[admin, "SUPER_ADMIN"], [customer, "USER"]]) {
    await db.query("INSERT INTO auth.users(id,email) VALUES ($1,'person@example.test')", [id]);
    await db.query("INSERT INTO public.profiles(id,full_name,email,role) VALUES ($1,'Tester','person@example.test',$2)", [id, role]);
  }

  const { rows: [active, inactive] } = await db.query(
    `INSERT INTO public.categories(name,slug,is_active)
      VALUES ('Modern','modern',true),('Archived','archived',false) RETURNING id,name,slug`,
  );
  const setup = { transact: work => db.transaction(work), sessionMinutes: 30 };
  const service = createTemplateDraftService(setup);
  const metadata = { name: "Ivory", slug: "ivory", categoryId: active.id, description: "Desain undangan Ivory." };

  await t.test("returns active categories and rejects non-admin, inactive category, and malformed metadata", async () => {
    assert.deepEqual(await service.listActiveCategories(admin), [active]);
    await assert.rejects(service.listActiveCategories(customer), code("FORBIDDEN"));
    await assert.rejects(service.createDraft(customer, metadata, "vip"), code("FORBIDDEN"));
    await assert.rejects(service.createDraft(admin, { ...metadata, categoryId: inactive.id }, "inactive"), code("CATEGORY_UNAVAILABLE"));
    await assert.rejects(service.createDraft(admin, { ...metadata, slug: "../test" }, "malformed"), code("INVALID_METADATA"));
  });

  const draft = await service.createDraft(admin, metadata, "new-template");
  await t.test("creates one draft, first version, and upload session across retries", async () => {
    assert.deepEqual(await service.createDraft(admin, metadata, "new-template"), draft);
    assert.equal(draft.template.status, "DRAFT");
    assert.equal(draft.version.number, 1);
    assert.equal(draft.version.status, "DRAFT");
    assert.equal(draft.uploadSession.status, "OPEN");
    assert.equal(draft.uploadSession.versionId, draft.version.id);
    await assert.rejects(service.createDraft(admin, { ...metadata, name: "Different" }, "new-template"), code("IDEMPOTENCY_CONFLICT"));
    await assert.rejects(service.createDraft(admin, metadata, "another-request"), code("SLUG_TAKEN"));
    const { rows: [counts] } = await db.query(`
      SELECT (SELECT count(*)::int FROM public.templates) AS templates,
             (SELECT count(*)::int FROM public.template_versions) AS versions,
             (SELECT count(*)::int FROM public.upload_sessions) AS sessions`);
    assert.deepEqual(counts, { templates: 1, versions: 1, sessions: 1 });
  });

  await t.test("rolls back template and audit if the upload session cannot be saved", async () => {
    const invalidSession = createTemplateDraftService({ ...setup, sessionMinutes: -1 });
    await assert.rejects(invalidSession.createDraft(admin, { ...metadata, slug: "rollback" }, "second"), code("23514"));
    const { rows: [result] } = await db.query(
      `SELECT (SELECT count(*)::int FROM public.templates WHERE slug='rollback') AS templates,
              (SELECT count(*)::int FROM public.audit_logs WHERE action='CREATE_DRAFT') AS drafts`,
    );
    assert.deepEqual(result, { templates: 0, drafts: 1 });
    const saved = await service.createDraft(admin, { ...metadata, slug: "rollback" }, "second");
    assert.equal(saved.template.slug, "rollback");
  });

  await t.test("tracks metadata changes and invalidates a ready version", async () => {
    const revised = { ...metadata, name: "Ivory Revisi" };
    await db.query("UPDATE public.template_versions SET status='VALIDATING' WHERE id=$1", [draft.version.id]);
    await assert.rejects(service.updateDraftMetadata(admin, draft.template.id, revised), code("VERSION_VALIDATING"));
    await db.query("UPDATE public.template_versions SET status='READY' WHERE id=$1", [draft.version.id]);
    const updated = await service.updateDraftMetadata(admin, draft.template.id, revised);
    assert.equal(updated.name, revised.name);
    assert.deepEqual(await service.updateDraftMetadata(admin, draft.template.id, revised), updated);
    const replay = await service.createDraft(admin, metadata, "new-template");
    assert.equal(replay.template.name, revised.name);
    assert.equal(replay.version.status, "DRAFT");
    const { rows } = await db.query(
      "SELECT previous_values,new_values FROM public.audit_logs WHERE action='UPDATE_DRAFT_METADATA' AND resource_id=$1",
      [draft.template.id],
    );
    assert.equal(rows.length, 1);
    assert.equal(rows[0].previous_values.name, metadata.name);
    assert.equal(rows[0].new_values.name, revised.name);

    await db.query("UPDATE public.templates SET status='ARCHIVED' WHERE id=$1", [draft.template.id]);
    await assert.rejects(service.updateDraftMetadata(admin, draft.template.id, metadata), code("TEMPLATE_NOT_DRAFT"));
  });
});
