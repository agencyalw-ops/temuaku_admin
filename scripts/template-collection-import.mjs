import "dotenv/config";
import { readFile, readdir } from "node:fs/promises";
import { importTemplateHtml } from "../src/lib/server/templates/import.mjs";
import { postgresTransaction, storagePool } from "../src/lib/server/storage/postgres.mjs";
import { createSupabaseStorage, storageClient } from "../src/lib/server/storage/supabase.mjs";
import { readStorageLimits } from "../src/lib/server/storage/config.mjs";
import { createUploadService } from "../src/lib/server/storage/sessions.mjs";
import { createTemplateDraftService } from "../src/lib/server/templates/drafts.mjs";
import { secureDatabase } from "../src/lib/server/admin-api/db.mjs";
import { createAssetApi } from "../src/lib/server/admin-api/assets.mjs";
import { createPackageInspector, createWorkflowApi } from "../src/lib/server/admin-api/workflow.mjs";
import { createPhotoFolderApi } from "../src/lib/server/admin-api/photo-folders.mjs";

// Imports the template collection in templates/NN-slug/ as DRAFT templates, through the same services the Admin wizard
// uses (draft + upload session, sections, signed staging uploads, finalize, package inspection). Nothing is published:
// bundles, price and visibility stay a decision in Admin › Template.
//   node scripts/template-collection-import.mjs                 dry run: checks every package, writes nothing
//   node scripts/template-collection-import.mjs --apply         creates the drafts in the configured Supabase project
//   node scripts/template-collection-import.mjs --only=11,12    limit to some template numbers
//   node scripts/template-collection-import.mjs --apply --publish   also offers the active bundle(s) and publishes the
//     imported drafts (validate, then publish), like Admin › Template › Terbitkan. Preview shots follow from
//     `npm run previews:generate` or the hourly worker step.
// Run `node templates/tools/build.mjs` first (manifest.json per template). A template whose slug already exists is
// skipped unless it is an unfinished draft started by this script (same request key), which is then completed.
// Drafts are created in the name of the oldest active SUPER_ADMIN profile.

const env = process.env;
const apply = process.argv.includes("--apply");
const publish = process.argv.includes("--publish");
const only = process.argv.find(arg => arg.startsWith("--only="))?.slice(7).split(",").map(Number);
const root = new URL("../templates/", import.meta.url);

// The collection's style labels (meta.json "category") mapped onto the categories that exist in the catalog.
// The label stays in the manifest; the category can be changed in Admin while the template is a draft.
const categoryBySlug = {
  "maison-blanche": "classic", "botanical-garden": "botanical", "eternal-java": "traditional",
  "modern-romance": "minimalist", "cinematic-love": "modern", "the-newspaper": "classic", "dear-diary": "modern",
  "french-countryside": "classic", "japanese-zen": "minimalist", "golden-heritage": "traditional",
  "ocean-breeze": "modern", "fine-art": "minimalist", "midnight-promise": "classic", "tropical-escape": "botanical",
  "retro-film": "classic", "the-love-letter": "classic", "architectural": "modern", "watercolor-bloom": "botanical",
  "celestial": "modern", "nusantara-contemporary": "traditional",
};
const photoFolderName = "Foto dasar Temuaku";
const thumbnailSlot = 1;
const fontUrl = /url\((["']?)assets\/([a-z0-9-]+)\.woff2\1\)/g;
const requestKey = slug => "tmk-collection-" + slug;

async function readPackage(directory) {
  const base = new URL(directory + "/", root);
  const meta = JSON.parse(await readFile(new URL("meta.json", base), "utf8"));
  const html = await readFile(new URL("index.html", base), "utf8");
  const manifestBytes = await readFile(new URL("manifest.json", base));
  const imported = importTemplateHtml(html);
  if (!imported.valid) throw new Error("import: " + imported.issues.join("; "));
  // Section flags come from the manifest (build.mjs marks the first section required), so the rows match the
  // package the engine checks.
  const declared = new Map(JSON.parse(manifestBytes.toString("utf8")).sections.map(item => [item.key, item]));
  for (const section of imported.sections) {
    const entry = declared.get(section.key);
    if (!entry) throw new Error("manifest tidak memuat section " + section.key);
    Object.assign(section, { required: entry.required, enabled: entry.enabled });
  }
  const fonts = [...new Set([...imported.css.matchAll(fontUrl)].map(match => match[2]))];
  const fontBytes = new Map();
  for (const name of fonts) fontBytes.set(name, await readFile(new URL("shared/fonts/" + name + ".woff2", root)));
  return { directory, meta, imported, manifestBytes, fontBytes };
}

function uploads(pkg) {
  return [
    ...pkg.imported.sections.map(section => ({ label: "section " + section.key, bytes: Buffer.from(section.html),
      input: { kind: "section", mimeType: "text/html" }, sectionKey: section.key })),
    { label: "style.css", bytes: Buffer.from(pkg.imported.css), input: { kind: "css", mimeType: "text/css" } },
    { label: "manifest.json", bytes: pkg.manifestBytes, input: { kind: "manifest", mimeType: "application/json" } },
    ...[...pkg.fontBytes].map(([name, bytes]) => ({ label: "font " + name, bytes,
      input: { kind: "font", name, mimeType: "font/woff2" } })),
  ];
}

async function putSigned(url, bytes, mimeType) {
  const target = new URL(url);
  if (target.protocol !== "https:" && !["localhost", "127.0.0.1"].includes(target.hostname)) throw new Error("URL upload tidak valid.");
  const response = await fetch(target, { method: "PUT", headers: { "Content-Type": mimeType, "x-upsert": "false" },
    body: bytes, redirect: "error", signal: AbortSignal.timeout(60_000) });
  if (!response.ok) throw new Error("upload HTTP " + response.status + " " + (await response.text()).slice(0, 200));
}

const directories = (await readdir(root, { withFileTypes: true }))
  .filter(entry => entry.isDirectory() && /^\d{2}-[a-z0-9-]+$/.test(entry.name)).map(entry => entry.name).sort()
  .filter(name => !only || only.includes(Number(name.slice(0, 2))));

const limits = readStorageLimits(env);
const pool = storagePool(env);
try {
  const { rows: [owner] } = await pool.query(
    "SELECT id FROM public.profiles WHERE role='SUPER_ADMIN' AND status='ACTIVE' ORDER BY created_at, id LIMIT 1");
  if (!owner) throw new Error("Tidak ada profil SUPER_ADMIN aktif.");
  const actor = owner.id;
  const { rows: categories } = await pool.query("SELECT id,slug FROM public.categories WHERE is_active");
  const categoryId = new Map(categories.map(row => [row.slug, row.id]));
  const { rows: [folder] } = await pool.query("SELECT id FROM public.photo_folders WHERE name=$1", [photoFolderName]);
  if (!folder) throw new Error("Folder foto \"" + photoFolderName + "\" tidak ditemukan.");
  const { rows: existingRows } = await pool.query(
    `SELECT t.slug,t.status,v.id AS version_id,v.status AS version_status,v.css_checksum IS NOT NULL AS finished,
       EXISTS (SELECT 1 FROM public.upload_sessions s WHERE s.template_version_id=v.id AND s.idempotency_key=$1||t.slug) AS ours
     FROM public.templates t LEFT JOIN public.template_versions v ON v.template_id=t.id AND v.version=1`,
    ["template-draft:tmk-collection-"]);
  const existing = new Map(existingRows.map(row => [row.slug, row]));

  const plan = [];
  for (const directory of directories) {
    try {
      const pkg = await readPackage(directory);
      const { slug, name, description } = pkg.meta;
      const category = categoryBySlug[slug];
      const problems = [];
      if (!categoryId.has(category)) problems.push("kategori \"" + category + "\" tidak aktif/tidak ada");
      const files = uploads(pkg);
      for (const file of files) if (file.bytes.length > limits.maxFileBytes) problems.push(file.label + " melewati batas ukuran");
      if (pkg.imported.sections.length > limits.maxSections) problems.push("jumlah section melewati batas");
      if (pkg.fontBytes.size > limits.maxFonts) problems.push("jumlah font melewati batas");
      const found = existing.get(slug);
      const action = problems.length ? "error" : !found ? "create" : !found.ours ? "skip (slug sudah ada)"
        : !found.finished && found.version_status === "DRAFT" ? "resume" : "check";
      plan.push({ pkg, files, action, problems, metadata: { name, slug, categoryId: categoryId.get(category), description }, category });
    } catch (error) {
      plan.push({ pkg: { directory }, action: "error", problems: [error.message] });
    }
  }

  console.log(JSON.stringify({
    mode: apply ? "apply" : "dry-run", actor: "SUPER_ADMIN tertua", photoFolder: photoFolderName,
    templates: plan.map(item => ({ dir: item.pkg.directory, action: item.action, category: item.category,
      sections: item.pkg.imported?.sections.length, fonts: item.pkg.fontBytes?.size,
      kb: item.files && Math.round(item.files.reduce((sum, file) => sum + file.bytes.length, 0) / 1024),
      ...(item.problems?.length && { problems: item.problems }) })),
  }, null, 2));

  if (apply) {
    const storage = createSupabaseStorage(storageClient(env));
    const transact = postgresTransaction(pool);
    const secured = secureDatabase(transact);
    const upload = createUploadService({ transact, storage, limits });
    const drafts = createTemplateDraftService({ transact, sessionMinutes: limits.sessionMinutes });
    const assets = createAssetApi({ secured, upload, storage, limits });
    const folders = createPhotoFolderApi({ secured, storage });
    const inspect = createPackageInspector({ storage, limits, origin: new URL(env.SUPABASE_URL).origin });
    const report = [];
    const workflow = createWorkflowApi({ secured, assets, inspect });
    // Every active bundle at its list price, as on the templates already in the catalog. Then validate and publish.
    const { rows: bundles } = await pool.query("SELECT id FROM public.bundles WHERE is_active ORDER BY price, id");
    async function publishVersion(slug, versionId) {
      if (found(slug)?.status === "PUBLISHED") return "sudah terbit";
      if (!bundles.length) throw new Error("tidak ada paket aktif");
      await assets.updateConfig(actor, versionId, { bundleIds: bundles.map(row => row.id) });
      const checked = await workflow.validate(actor, versionId, {});
      if (!checked.valid) throw new Error("validasi gagal: " + checked.findings.map(item => item.message).join("; "));
      await workflow.publish(actor, versionId, { idempotencyKey: "tmk-collection-publish-" + slug,
        expectedRevision: checked.version.revision });
      return true;
    }
    const found = slug => existing.get(slug);
    // Section flags of an imported draft brought in line with its manifest (also repairs earlier runs).
    async function syncSections(versionId, sections) {
      const wanted = new Map(sections.map(section => [section.key, section]));
      for (const row of await assets.listSections(actor, versionId)) {
        const section = wanted.get(row.sectionKey);
        if (section && (row.isRequired !== section.required || row.isEnabled !== section.enabled)) {
          await assets.updateSection(actor, versionId, row.id, { required: section.required, enabled: section.enabled });
        }
      }
    }
    for (const item of plan.filter(entry => entry.action === "check")) {
      const slug = item.metadata.slug;
      try {
        const row = found(slug);
        await syncSections(row.version_id, item.pkg.imported.sections);
        const { findings } = await secured(actor, db => inspect(db, row.version_id));
        const entry = { slug, versionId: row.version_id, checked: true, findings,
          ...(publish && !findings.length && { published: await publishVersion(slug, row.version_id) }) };
        report.push(entry);
        console.log(JSON.stringify(entry));
      } catch (error) {
        const entry = { slug, error: error.code ? error.code + ": " + error.message : error.message };
        report.push(entry);
        console.log(JSON.stringify(entry));
      }
    }
    for (const item of plan.filter(entry => entry.action === "create" || entry.action === "resume")) {
      const slug = item.metadata.slug;
      try {
        const { template, version, uploadSession } = await drafts.createDraft(actor, item.metadata, requestKey(slug));
        if (uploadSession.status !== "OPEN") throw new Error("sesi upload draft tidak lagi terbuka (" + uploadSession.status + "); hapus draft di Admin lalu ulangi");
        await folders.assign(actor, template.id, { folderId: folder.id });
        const present = new Set((await assets.listSections(actor, version.id)).map(row => row.sectionKey));
        for (const section of item.pkg.imported.sections) {
          if (present.has(section.key)) continue;
          await assets.createSection(actor, version.id, { sectionKey: section.key, name: section.name, type: section.type,
            required: section.required, enabled: section.enabled });
        }
        for (const file of item.files) {
          const { url } = await assets.signedUpload(actor, version.id, { sessionId: uploadSession.id, ...file.input,
            size: file.bytes.length, sectionKey: file.sectionKey, replace: true });
          await putSigned(url, file.bytes, file.input.mimeType);
        }
        const prefix = template.id + "/" + version.number + "/";
        await assets.updateConfig(actor, version.id, { sessionId: uploadSession.id, cssKey: prefix + "style.css",
          manifestKey: prefix + "manifest.json", thumbnailSlot });
        await syncSections(version.id, item.pkg.imported.sections);
        const { findings } = await secured(actor, db => inspect(db, version.id));
        const entry = { slug, templateId: template.id, versionId: version.id, files: item.files.length, findings };
        report.push(entry);
        console.log(JSON.stringify(entry));
      } catch (error) {
        const entry = { slug, error: error.code ? error.code + ": " + error.message : error.message };
        report.push(entry);
        console.log(JSON.stringify(entry));
      }
    }
    console.log(JSON.stringify({ done: report.filter(entry => !entry.error).length, failed: report.filter(entry => entry.error).length }));
  }
} finally {
  await pool.end();
}
