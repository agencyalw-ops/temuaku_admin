import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { PGlite } from "@electric-sql/pglite";
import sharp from "sharp";
import { buckets, bucketDefinitions } from "../src/lib/server/storage/config.mjs";
import { createStorageCleanup } from "../src/lib/server/storage/cleanup.mjs";
import { StorageError, customerMediaKey } from "../src/lib/server/storage/objects.mjs";
import { createUploadService } from "../src/lib/server/storage/sessions.mjs";
import { createSupabaseStorage } from "../src/lib/server/storage/supabase.mjs";
import { verifyObject } from "../src/lib/server/storage/verify.mjs";

const actor = "11111111-1111-4111-8111-111111111111";
const customer = "22222222-2222-4222-8222-222222222222";
const other = "33333333-3333-4333-8333-333333333333";
const limits = {
  maxFileBytes: 64_000, maxMediaBytes: 128_000, maxSections: 3, maxFonts: 1,
  maxImageWidth: 800, maxImageHeight: 800, sessionMinutes: 15,
};
const code = expected => error => error.code === expected;
const readSql = path => readFile(new URL("../prisma/" + path, import.meta.url), "utf8");

function memoryStorage() {
  const files = new Map();
  const name = (bucket, key) => bucket + ":" + key;
  let failAfterCopy = false;
  let failDelete = false;
  return {
    files,
    setFailure({ copy = false, remove = false }) { failAfterCopy = copy; failDelete = remove; },
    put(bucket, key, bytes, mimeType) { files.set(name(bucket, key), { bytes, mimeType }); },
    has(bucket, key) { return files.has(name(bucket, key)); },
    async createSignedUploadUrl(path) { return { url: "https://example.test/" + path, token: "fake", path }; },
    async downloadObject(bucket, key) {
      const file = files.get(name(bucket, key));
      if (!file) throw new StorageError("OBJECT_MISSING", "Missing");
      return file;
    },
    async copyObject(bucket, key, file) {
      if (files.has(name(bucket, key))) throw new StorageError("OBJECT_EXISTS", "Duplicate");
      files.set(name(bucket, key), file);
      if (failAfterCopy) {
        failAfterCopy = false;
        throw new StorageError("STORAGE_UNAVAILABLE", "Interrupted after copy");
      }
    },
    async deleteObject(bucket, key) {
      if (failDelete) throw new StorageError("STORAGE_UNAVAILABLE", "Delete failed");
      files.delete(name(bucket, key));
    },
  };
}

test("bucket access, adapter configuration and uploaded text restrictions", async () => {
  assert.deepEqual(bucketDefinitions(limits).map(({ id, public: published }) => [id, published]), [
    [buckets.files, false], [buckets.images, true], [buckets.staging, false], [buckets.media, false],
  ]);
  assert.throws(() => customerMediaKey(actor, "../bad", "music", customer));
  const scanned = [];
  const sdk = {
    storage: {
      from(bucket) {
        scanned.push(bucket);
        return {
          async createSignedUploadUrl(path, options) {
            assert.equal(options.upsert, false);
            return { data: { signedUrl: "https://example.test", token: "test", path } };
          },
        };
      },
    },
  };
  const adapter = createSupabaseStorage(sdk);
  await assert.rejects(adapter.createSignedUploadUrl("../escaped"), code("INVALID_KEY"));
  await adapter.createSignedUploadUrl("session/asset.webp");
  assert.deepEqual(scanned, [buckets.staging, buckets.staging]);

  const storage = memoryStorage();
  async function verify(kind, mimeType, content) {
    const bytes = Buffer.from(content);
    storage.put(buckets.staging, "session/upload", bytes, mimeType);
    return verifyObject(storage, { stagingKey: "session/upload", input: { kind, mimeType, size: bytes.length } }, limits);
  }
  await verify("section", "text/html", '<section><img src="{{image_1}}" alt=""><h1>Temuaku</h1></section>');
  await verify("css", "text/css", '@font-face{font-family:t;src:url("assets/sample.woff2")}section{color:#123}');
  for (const content of ['<script>test</script>', '<img src="https://other.test/additional.webp">', '<svg></svg>',
    '<section onclick="test()">a</section>', '<html><section>test</section></html>']) {
    await assert.rejects(verify("section", "text/html", content), code("INVALID_CONTENT"));
  }
  await assert.rejects(verify("css", "text/css", '@import "style.css";'), code("INVALID_CONTENT"));
  await assert.rejects(verify("css", "text/css", 'section{background:url("data:image/png;base64,AAA")}'), code("INVALID_CONTENT"));
  await assert.rejects(verify("css", "text/css", 'div{background:image-set("https://other.test/img.webp" 1x)}'), code("INVALID_CONTENT"));
  await assert.rejects(verify("manifest", "application/json", "[]"), code("INVALID_CONTENT"));
});

test("upload sessions, immutable copies, crash recovery and cleanup", async t => {
  const db = new PGlite();
  t.after(() => db.close());
  await db.exec(await readSql("shadow-auth.sql"));
  await db.exec(await readSql("migrations/20261204000000_admin_foundation/migration.sql"));
  await db.exec(await readSql("migrations/20261204010000_storage_lifecycle/migration.sql"));
  await db.exec(await readSql("migrations/20261204020000_template_engine_digests/migration.sql"));
  for (const [id, role] of [[actor, "SUPER_ADMIN"], [customer, "USER"], [other, "SUPER_ADMIN"]]) {
    await db.query("INSERT INTO auth.users(id,email) VALUES ($1,'person@example.test')", [id]);
    await db.query("INSERT INTO public.profiles(id,full_name,email,role) VALUES ($1,'Tester','person@example.test',$2)", [id, role]);
  }
  const { rows: [category] } = await db.query("INSERT INTO public.categories(name,slug) VALUES ('Test','test') RETURNING id");
  const transact = work => db.transaction(work);
  const storage = memoryStorage();
  const upload = createUploadService({ transact, storage, limits });
  const worker = createStorageCleanup({ transact, storage, limits });
  const draft = async slug => {
    const { rows: [record] } = await db.query("SELECT * FROM public.create_template_draft($1,$2,'Test',$3,'')",
      [actor, category.id, slug]);
    return record;
  };

  async function stage(session, input, bytes) {
    const request = { ...input, size: bytes.length };
    const signed = await upload.createSignedUploadUrl(actor, session.id, request);
    storage.put(buckets.staging, signed.path, bytes, input.mimeType);
    return signed.path;
  }

  const png = await sharp({
    create: { width: 8, height: 8, channels: 4, background: "#336327" },
  }).png().toBuffer();
  const image = { kind: "image", slot: 1, mimeType: "image/png" };
  const css = { kind: "css", mimeType: "text/css" };
  const section = { kind: "section", mimeType: "text/html",
    section: { sectionKey: "cover", name: "Sampul", sectionType: "COVER", sortOrder: 1, required: true } };

  await t.test("authorizes each operation, rejects slot 4, and finalizes only once", async () => {
    const { template_id, version_id } = await draft("first");
    await assert.rejects(upload.createUploadSession(version_id, customer, "no"), code("FORBIDDEN"));
    const session = await upload.createUploadSession(version_id, actor, "first");
    assert.equal((await upload.createUploadSession(version_id, actor, "first")).id, session.id);
    await assert.rejects(upload.createUploadSession(version_id, other, "overlap"), code("SESSION_ACTIVE"));
    await assert.rejects(upload.createSignedUploadUrl(other, session.id, { ...image, size: png.length }), code("SESSION_NOT_FOUND"));
    await assert.rejects(upload.createSignedUploadUrl(actor, session.id, { ...image, slot: 4, size: png.length }), code("INVALID_UPLOAD"));
    const staging = await stage(session, image, png);
    assert.match(staging, new RegExp("^" + session.id + "/[a-f0-9-]+\\.png$"));
    await stage(session, section, Buffer.from("<section>Sampul</section>"));
    await stage(session, css, Buffer.from("section{color:#123}"));
    await stage(session, { kind: "manifest", mimeType: "application/json" }, Buffer.from('{"schemaVersion":2}'));
    assert.equal((await upload.finalizeUploadSession(actor, session.id)).status, "COMPLETED");
    assert.equal((await upload.finalizeUploadSession(actor, session.id)).status, "COMPLETED");
    const { rows: [row] } = await db.query("SELECT mime_type, object_key, width, height FROM public.template_images WHERE template_version_id=$1",
      [version_id]);
    assert.deepEqual(row, { mime_type: "image/webp", object_key: template_id + "/1/image-01.webp", width: 8, height: 8 });
    assert.equal((await db.query("SELECT status FROM public.template_versions WHERE id=$1", [version_id])).rows[0].status, "DRAFT");
    assert.equal((await db.query("SELECT count(*)::int AS count FROM public.audit_logs WHERE action='FINALIZE_UPLOAD' AND resource_id=$1",
      [version_id])).rows[0].count, 1);
    assert.equal(await worker.cleanupStagingFiles(), false);
    await db.query("UPDATE public.storage_jobs SET next_attempt_at=now() WHERE upload_session_id=$1", [session.id]);
    while (await worker.cleanupStagingFiles()) { /* drain due jobs */ }
    assert.equal(storage.has(buckets.staging, staging), false);
    assert.equal(storage.has(buckets.images, row.object_key), true);
  });

  await t.test("recovers a copied object after database rollback", async () => {
    const { template_id, version_id } = await draft("retry");
    const session = await upload.createUploadSession(version_id, actor, "retry");
    await stage(session, css, Buffer.from("body{color:red}"));
    storage.setFailure({ copy: true });
    await assert.rejects(upload.finalizeUploadSession(actor, session.id), code("STORAGE_UNAVAILABLE"));
    const key = template_id + "/1/style.css";
    assert.equal(storage.has(buckets.files, key), true);
    assert.equal((await db.query("SELECT css_key FROM public.template_versions WHERE id=$1", [version_id])).rows[0].css_key, null);
    assert.equal((await upload.finalizeUploadSession(actor, session.id)).status, "COMPLETED");
    assert.equal((await db.query("SELECT css_key FROM public.template_versions WHERE id=$1", [version_id])).rows[0].css_key, key);
  });

  await t.test("expires idle sessions and permits a new upload for the same draft", async () => {
    const { version_id } = await draft("expire");
    const session = await upload.createUploadSession(version_id, actor, "expire");
    await stage(session, css, Buffer.from("section{color:black}"));
    await db.query(
      `UPDATE public.upload_sessions SET created_at=now()-interval '2 minutes',
       expires_at=now()-interval '1 minute' WHERE id=$1`, [session.id],
    );
    assert.equal(await worker.expireOneSession(), true);
    assert.equal((await upload.createUploadSession(version_id, actor, "expire")).status, "EXPIRED");
    assert.equal((await upload.createUploadSession(version_id, actor, "expire-retry")).status, "OPEN");
    const { rows: [job] } = await db.query(
      "SELECT job_type,next_attempt_at > now() AS waits_for_token FROM public.storage_jobs WHERE upload_session_id=$1", [session.id],
    );
    assert.deepEqual(job, { job_type: "DELETE_STAGE", waits_for_token: true });
  });

  await t.test("cleans abandoned copies and retries a storage failure", async () => {
    const { template_id, version_id } = await draft("abandon");
    const session = await upload.createUploadSession(version_id, actor, "abandon");
    await stage(session, css, Buffer.from("body{color:blue}"));
    storage.setFailure({ copy: true });
    await assert.rejects(upload.finalizeUploadSession(actor, session.id), code("STORAGE_UNAVAILABLE"));
    const key = template_id + "/1/style.css";
    await upload.cancelUploadSession(actor, session.id);
    await db.query("UPDATE public.storage_jobs SET next_attempt_at=now() WHERE job_type='DELETE_ORPHAN' AND upload_session_id=$1", [session.id]);
    storage.setFailure({ remove: true });
    assert.equal(await worker.cleanupStagingFiles(), true);
    const { rows: [job] } = await db.query("SELECT id,retry_count,status FROM public.storage_jobs WHERE object_key=$1", [key]);
    assert.equal(job.retry_count, 1);
    assert.equal(job.status, "PENDING");
    assert.equal(storage.has(buckets.files, key), true);
    storage.setFailure({});
    await db.query("UPDATE public.storage_jobs SET next_attempt_at=now() WHERE id=$1", [job.id]);
    assert.equal(await worker.cleanupStagingFiles(), true);
    assert.equal(storage.has(buckets.files, key), false);
  });
});
