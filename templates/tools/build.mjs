// Builds every template in templates/NN-slug/ through the real Temuaku pipeline:
//   1. index.html (one-file import standard) → importTemplateHtml, the same importer as Admin › Template › Impor.
//      Any issue fails the build; the only change allowed is dropping the <!doctype>/<html>/<head> wrapper.
//   2. manifest.json (template manifest v2) from the importer's sections/images/components and the standard field
//      definitions (shared/fields.json), checked with parseManifest. Written next to index.html.
//   3. dist/NN-slug/package/: manifest.json, style.css, sections/*.html and assets/*.woff2, the files the admin wizard
//      stores (Supabase Storage today; any object store/CDN works, see README).
//   4. dist/NN-slug/index.html: the document the engine renders (renderDocument) with the demo data, for the local
//      preview; minimal.html: only required fields, no photos, a past date (fallbacks and expired countdown).
//   5. demo-data.json per template and catalog.json.
// Usage: node templates/tools/build.mjs [--origin=http://localhost:4610]
import { mkdir, readdir, readFile, rm, writeFile, copyFile } from "node:fs/promises";
import { importTemplateHtml } from "../../src/lib/server/templates/import.mjs";
import { parseManifest, personalize, previewContext } from "../../src/lib/server/templates/engine/manifest.mjs";
import { renderDocument } from "../../src/lib/server/templates/engine/render.mjs";

const root = new URL("../", import.meta.url);
const origin = process.argv.find(arg => arg.startsWith("--origin="))?.slice(9) ?? "http://localhost:4610";
const fieldDefinitions = JSON.parse(await readFile(new URL("shared/fields.json", root), "utf8"));
const images = JSON.parse(await readFile(new URL("shared/assets/images/images.json", root), "utf8"));
const imageUrl = role => {
  if (!images[role]) throw new Error("Unknown demo image role " + role);
  return origin + "/shared/assets/images/" + images[role].file;
};
const gallery = ["gallery-01", "gallery-02", "gallery-03", "gallery-04", "gallery-05", "gallery-06", "gallery-07"];
const fieldOrder = Object.keys(fieldDefinitions);
const fontUrl = /url\((["']?)(assets\/[a-z0-9-]+\.woff2)\1\)/g;

const directories = (await readdir(root, { withFileTypes: true }))
  .filter(entry => entry.isDirectory() && /^\d\d-[a-z0-9-]+$/.test(entry.name)).map(entry => entry.name).sort();
const only = process.argv.find(arg => arg.startsWith("--only="))?.slice(7);
const catalog = [];
let failures = 0;

for (const directory of directories) {
  if (only && !directory.startsWith(only)) continue;
  const base = new URL(directory + "/", root);
  const meta = JSON.parse(await readFile(new URL("meta.json", base), "utf8"));
  const source = await readFile(new URL("index.html", base), "utf8");
  const problems = [];
  const imported = importTemplateHtml(source);
  problems.push(...imported.issues);
  const unexpected = imported.changes.filter(text => !/^Deklarasi <!doctype>/.test(text) && !/elemen <img> diarahkan/.test(text));
  problems.push(...unexpected.map(text => "importer change: " + text));
  if (imported.images.some(image => !image.existing)) problems.push("design images must use {{image_N}} placeholders");

  const keys = new Set(imported.fields.map(field => field.key));
  const unknown = [...keys].filter(key => !fieldDefinitions[key]);
  if (unknown.length) problems.push("unknown fields: " + unknown.join(", "));
  const fields = fieldOrder.filter(key => keys.has(key)).map(key => ({ key, ...fieldDefinitions[key] }));
  const sections = imported.sections.map((section, index) => ({
    key: section.key, file: "sections/" + section.key + ".html", order: index + 1, required: index === 0, enabled: true,
  }));
  const manifest = {
    schemaVersion: 2, name: meta.name, version: meta.version, category: meta.category, stylesheet: "style.css",
    images: {
      maxSlots: 3, thumbnailSlot: 1,
      slots: imported.images.map(image => ({
        slot: image.slot, key: "image_" + image.slot, filename: "image-0" + image.slot + ".webp",
        label: meta.imageSlots?.["image_" + image.slot]?.label ?? image.label,
      })),
    },
    sections, fields, components: imported.components,
  };
  try { parseManifest(manifest); } catch (error) { problems.push("manifest: " + error.message); }

  const fonts = new Map();
  for (const match of imported.css.matchAll(fontUrl)) fonts.set(match[2], match[2].slice("assets/".length));
  for (const name of fonts.values()) {
    try { await readFile(new URL("shared/fonts/" + name, root)); } catch { problems.push("missing font " + name); }
  }
  if (problems.length) {
    failures++;
    console.error("✗ " + directory + "\n  - " + problems.join("\n  - "));
    catalog.push({ ...summary(meta, directory, manifest), status: "failed", problems });
    continue;
  }

  // Package (what the admin wizard stores) and manifest next to the source.
  const dist = new URL("dist/" + directory + "/", root);
  await rm(dist, { recursive: true, force: true });
  await mkdir(new URL("package/sections/", dist), { recursive: true });
  await mkdir(new URL("package/assets/", dist), { recursive: true });
  const manifestText = JSON.stringify(manifest, null, 2) + "\n";
  await writeFile(new URL("manifest.json", base), manifestText);
  await writeFile(new URL("package/manifest.json", dist), manifestText);
  await writeFile(new URL("package/style.css", dist), imported.css);
  for (const section of imported.sections) await writeFile(new URL("package/sections/" + section.key + ".html", dist), section.html);
  for (const [path, name] of fonts) await copyFile(new URL("shared/fonts/" + name, root), new URL("package/" + path, dist));

  // Rendered documents (engine output) for the local preview.
  const fontData = new Map();
  for (const [path, name] of fonts) {
    fontData.set(path, "data:font/woff2;base64," + (await readFile(new URL("shared/fonts/" + name, root))).toString("base64"));
  }
  const css = imported.css.replace(fontUrl, (_, quote, path) => "url(" + fontData.get(path) + ")");
  const slotImages = Object.fromEntries(manifest.images.slots.map(slot => [slot.key, meta.demoImages[slot.key]]));
  const imageUrls = new Map(Object.entries(slotImages).map(([key, role]) => [key, imageUrl(role)]));
  const sampleUrls = new Map([["groom_photo", imageUrl("groom")], ["bride_photo", imageUrl("bride")]]);
  const information = { manifest, css, imageUrls, sampleUrls, sections: sections.map(row => ({ ...row, html: imported.sections.find(item => item.key === row.key).html })) };

  const demo = previewContext(information);
  demo.gallery = gallery.map(imageUrl); // A customer gallery of 7 photos (the public renderer fills it from gallery_photos).
  const { html } = renderDocument(information, { context: demo, origin, mode: "demo" });
  await writeFile(new URL("index.html", dist), html);

  const minimalValues = { mempelai: "Raka & Sekar", groom_name: "Raka", bride_name: "Sekar", event_date: "2024-02-10T09:00:00+07:00", event_location: "Bandung" };
  const minimal = personalize(manifest, Object.fromEntries(fields.filter(field => field.required).map(field => [field.key, minimalValues[field.key]])), { maxPhotos: 0 });
  const minimalHtml = renderDocument(information, { context: { ...minimal, gallery: [], music: null }, origin, mode: "demo" }).html;
  await writeFile(new URL("minimal.html", dist), minimalHtml);

  const demoData = {
    template: meta.slug,
    note: "Demo values come from the engine's sample values (engine/manifest.mjs previewValues). Design slots show the shared " +
      "photo library; the gallery simulates a customer gallery of 7 photos.",
    text: Object.fromEntries([...demo.text].filter(([key]) => keys.has(key) || key === "event_date_iso")),
    designImages: slotImages,
    samplePhotos: { groom_photo: "groom", bride_photo: "bride" },
    gallery,
    music: null,
  };
  await writeFile(new URL("demo-data.json", base), JSON.stringify(demoData, null, 2) + "\n");
  catalog.push({ ...summary(meta, directory, manifest), status: "built", fontFiles: [...fonts.values()], cssBytes: Buffer.byteLength(css), htmlBytes: Buffer.byteLength(html) });
  console.log("✓ " + directory + "  sections " + sections.length + ", fields " + fields.length + ", slots " + manifest.images.slots.length + ", components " + manifest.components.join("/"));
}

function summary(meta, directory, manifest) {
  return {
    id: meta.id, number: meta.number, slug: meta.slug, name: meta.name, directory, description: meta.description,
    category: meta.category, style: meta.style, version: meta.version, palette: meta.palette, fonts: meta.fonts, motion: meta.motion,
    thumbnail: directory + "/thumbnail.webp", source: directory + "/index.html", preview: "dist/" + directory + "/index.html",
    sections: manifest.sections.map(section => section.key), imageSlots: manifest.images.slots, galleryCapacity: fieldDefinitions.gallery_photos.maxItems,
  };
}

if (!only) {
  const previous = JSON.parse(await readFile(new URL("catalog.json", root), "utf8").catch(() => "{}"));
  const qa = new Map((previous.templates ?? []).map(item => [item.slug, item.qa]));
  await writeFile(new URL("catalog.json", root), JSON.stringify({
    generatedBy: "templates/tools/build.mjs", engineManifestSchema: 2,
    templates: catalog.map(item => ({ ...item, ...(qa.get(item.slug) && { qa: qa.get(item.slug) }) })),
  }, null, 2) + "\n");
}
console.log((catalog.length - failures) + "/" + catalog.length + " templates built");
if (failures) process.exitCode = 1;
