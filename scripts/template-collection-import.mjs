import "dotenv/config";
import { isDeepStrictEqual } from "node:util";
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
import { createVersionApi } from "../src/lib/server/admin-api/versions.mjs";
import { checksum } from "../src/lib/server/storage/verify.mjs";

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
// skipped unless this script created it. Then: an unfinished draft is completed; a published template whose package
// differs from the local one (CSS, manifest, section HTML or fonts) gets a new version; an identical one is left alone.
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
  // Latest version of every template, with what is needed to tell whether the local package differs from it.
  const { rows: existingRows } = await pool.query(
    `SELECT t.id AS template_id,t.slug,t.status,l.id AS version_id,l.version,l.status AS version_status,
       l.css_checksum,l.manifest_checksum,
       (SELECT coalesce(jsonb_object_agg(s.section_key,s.checksum),'{}'::jsonb) FROM public.template_sections s
        WHERE s.template_version_id=l.id) AS sections,
       (SELECT coalesce(jsonb_agg(a.checksum ORDER BY a.checksum),'[]'::jsonb) FROM public.template_assets a
        WHERE a.template_version_id=l.id AND a.asset_type='FONT') AS fonts,
       EXISTS (SELECT 1 FROM public.upload_sessions s JOIN public.template_versions v ON v.id=s.template_version_id
        WHERE v.template_id=t.id AND s.idempotency_key=$1||t.slug) AS ours
     FROM public.templates t
     LEFT JOIN LATERAL (SELECT * FROM public.template_versions v WHERE v.template_id=t.id ORDER BY v.version DESC LIMIT 1) l ON true`,
    ["template-draft:tmk-collection-"]);
  const existing = new Map(existingRows.map(row => [row.slug, row]));

  function sameContent(pkg, row) {
    const sections = Object.fromEntries(pkg.imported.sections.map(section => [section.key, checksum(Buffer.from(section.html))]));
    return row.css_checksum === checksum(Buffer.from(pkg.imported.css)) && row.manifest_checksum === checksum(pkg.manifestBytes) &&
      isDeepStrictEqual(sections, row.sections) &&
      isDeepStrictEqual([...pkg.fontBytes.values()].map(bytes => checksum(bytes)).sort(), row.fonts);
  }

  function decide(pkg, found) {
    if (!found) return "create";
    if (!found.ours) return "skip (slug sudah ada)";
    if (!found.css_checksum) {
      if (found.version_status !== "DRAFT") return "error";
      return found.version === 1 ? "resume" : "resume-version";
    }
    if (sameContent(pkg, found)) return found.version_status === "PUBLISHED" ? "up to date" : "check";
    if (found.version_status === "PUBLISHED") return "new-version";
    return "error";
  }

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
      let action = problems.length ? "error" : decide(pkg, found);
      if (action === "error" && !problems.length) {
        problems.push("versi " + found.version + " (" + found.version_status + ") belum selesai atau berbeda dari paket lokal; hapus draft itu di Admin lalu ulangi");
      }
      plan.push({ pkg, files, action, problems, found, category,
        metadata: { name, slug, categoryId: categoryId.get(category), description } });
    } catch (error) {
      plan.push({ pkg: { directory }, action: "error", problems: [error.message] });
    }
  }

  console.log(JSON.stringify({
    mode: apply ? (publish ? "apply+publish" : "apply") : "dry-run", actor: "SUPER_ADMIN tertua", photoFolder: photoFolderName,
    templates: plan.map(item => ({ dir: item.pkg.directory, action: item.action, category: item.category,
      ...(item.found?.version && { latest: item.found.version + " " + item.found.version_status }),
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
    const versions = createVersionApi({ secured, storage, upload, limits });
    const folders = createPhotoFolderApi({ secured, storage });
    const inspect = createPackageInspector({ storage, limits, origin: new URL(env.SUPABASE_URL).origin });
    const workflow = createWorkflowApi({ secured, assets, inspect });
    // Every active bundle at its list price, as on the templates already in the catalog.
    const { rows: bundles } = await pool.query("SELECT id FROM public.bundles WHERE is_active ORDER BY price, id");

    async function publishVersion(slug, versionId, number) {
      if (!bundles.length) throw new Error("tidak ada paket aktif");
      await assets.updateConfig(actor, versionId, { bundleIds: bundles.map(row => row.id) });
      const checked = await workflow.validate(actor, versionId, {});
      if (!checked.valid) throw new Error("validasi gagal: " + checked.findings.map(item => item.message).join("; "));
      await workflow.publish(actor, versionId, { idempotencyKey: "tmk-collection-publish-" + slug + (number > 1 ? "-v" + number : ""),
        expectedRevision: checked.version.revision });
      return true;
    }

    // Section flags of an imported version brought in line with its manifest (also repairs earlier runs).
    async function syncSections(versionId, sections) {
      const wanted = new Map(sections.map(section => [section.key, section]));
      for (const row of await assets.listSections(actor, versionId)) {
        const section = wanted.get(row.sectionKey);
        if (section && (row.isRequired !== section.required || row.isEnabled !== section.enabled)) {
          await assets.updateSection(actor, versionId, row.id, { required: section.required, enabled: section.enabled });
        }
      }
    }

    // Sections, staged uploads and finalize for an empty draft version with an open upload session.
    async function fillVersion(item, templateId, versionId, number, sessionId) {
      const present = new Set((await assets.listSections(actor, versionId)).map(row => row.sectionKey));
      for (const section of item.pkg.imported.sections) {
        if (present.has(section.key)) continue;
        await assets.createSection(actor, versionId, { sectionKey: section.key, name: section.name, type: section.type,
          required: section.required, enabled: section.enabled });
      }
      for (const file of item.files) {
        const { url } = await assets.signedUpload(actor, versionId, { sessionId, ...file.input,
          size: file.bytes.length, sectionKey: file.sectionKey, replace: true });
        await putSigned(url, file.bytes, file.input.mimeType);
      }
      const prefix = templateId + "/" + number + "/";
      await assets.updateConfig(actor, versionId, { sessionId, cssKey: prefix + "style.css",
        manifestKey: prefix + "manifest.json", thumbnailSlot });
      await syncSections(versionId, item.pkg.imported.sections);
    }

    async function finish(item, templateId, versionId, number) {
      const { findings } = await secured(actor, db => inspect(db, versionId));
      return { slug: item.metadata.slug, templateId, versionId, version: number, findings,
        ...(publish && !findings.length && { published: await publishVersion(item.metadata.slug, versionId, number) }) };
    }

    const report = [];
    for (const item of plan.filter(entry => !["error", "up to date"].includes(entry.action) && !entry.action.startsWith("skip"))) {
      const slug = item.metadata.slug;
      try {
        let entry;
        if (item.action === "check") {
          await syncSections(item.found.version_id, item.pkg.imported.sections);
          entry = await finish(item, item.found.template_id, item.found.version_id, item.found.version);
        } else if (item.action === "create" || item.action === "resume") {
          const { template, version, uploadSession } = await drafts.createDraft(actor, item.metadata, requestKey(slug));
          if (uploadSession.status !== "OPEN") throw new Error("sesi upload draft tidak lagi terbuka (" + uploadSession.status + "); hapus draft di Admin lalu ulangi");
          await folders.assign(actor, template.id, { folderId: folder.id });
          await fillVersion(item, template.id, version.id, version.number, uploadSession.id);
          entry = await finish(item, template.id, version.id, version.number);
        } else {
          // A new version of a published template (or an unfinished one this script started before).
          const templateId = item.found.template_id;
          let versionId = item.found.version_id, number = item.found.version;
          if (item.action === "new-version") {
            number += 1;
            versionId = (await versions.createVersion(actor, templateId, { version: number, releaseNotes: "Paket dari templates/" + item.pkg.directory })).id;
          }
          const key = "tmk-collection-v" + number + "-" + slug;
          let session = await upload.createUploadSession(versionId, actor, key);
          // An earlier run lost its session (expired or discarded): open a fresh one and upload everything again.
          if (session.status !== "OPEN" || new Date(session.expiresAt) <= new Date()) {
            session = await upload.createUploadSession(versionId, actor, key + "-r" + Date.now().toString(36));
          }
          await fillVersion(item, templateId, versionId, number, session.id);
          entry = await finish(item, templateId, versionId, number);
        }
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
