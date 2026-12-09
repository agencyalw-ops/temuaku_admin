import { isDeepStrictEqual } from "node:util";
import { generate, walk } from "css-tree";
import { buckets } from "../../storage/config.mjs";
import { checksum, validateCss, validateHtml } from "../../storage/verify.mjs";
import { EngineError, parseManifest } from "./manifest.mjs";

const decoder = new TextDecoder("utf-8", { fatal: true });
const sha256 = /^[0-9a-f]{64}$/;
const fontKey = /^assets\/[a-z0-9]+(?:-[a-z0-9]+)*\.woff2$/;
const sampleKey = /^samples\/([a-z][a-z0-9_]{0,79})\.webp$/;
const libraryKey = /^photo-library\/[0-9a-f]{32}\.webp$/;
// Photo library roles: a folder photo replaces the version's own design image (image_N) or sample photo (field).
export const photoRoles = Object.freeze(["groom_photo", "bride_photo", "image_1", "image_2", "image_3"]);
export const slotOfRole = role => {
  const match = /^image_([1-3])$/.exec(role ?? "");
  return match ? Number(match[1]) : null;
};
// Asset rows: fonts (template-files) and sample photos for customer photo fields (template-images, preview only).
const isSample = asset => asset.type === "SAMPLE_PHOTO";
export const sampleFieldOf = (asset, prefix) => asset.key.startsWith(prefix) ? sampleKey.exec(asset.key.slice(prefix.length))?.[1] : undefined;
const cacheLimit = 32 * 1024 * 1024;
const cacheEntries = 16;
const parallelDownloads = 4;

function invalidPackage() {
  return new EngineError("INVALID_PACKAGE", "Metadata atau file template tidak sesuai versi.");
}

export async function loadVersionSnapshot(db, id) {
  const { rows: [snapshot] } = await db.query(
    `SELECT v.id,v.template_id,v.version,v.status,v.checksum,v.css_key,v.css_checksum,
            v.manifest_key,v.manifest_checksum,v.manifest,v.thumbnail_slot,
            (SELECT coalesce(jsonb_agg(jsonb_build_object(
              'key',s.section_key,'name',s.name,'file',s.html_key,'order',s.sort_order,
              'required',s.is_required,'enabled',s.is_enabled,'checksum',s.checksum
             ) ORDER BY s.sort_order),'[]'::jsonb) FROM public.template_sections s WHERE s.template_version_id=v.id) AS sections,
            (SELECT coalesce(jsonb_agg(jsonb_build_object(
              'slot',i.slot,'bucket',i.bucket,'key',i.object_key,'mime',i.mime_type,'checksum',i.checksum
             ) ORDER BY i.slot),'[]'::jsonb) FROM public.template_images i WHERE i.template_version_id=v.id) AS images,
            (SELECT coalesce(jsonb_agg(jsonb_build_object(
              'type',a.asset_type,'bucket',a.bucket,'key',a.object_key,'mime',a.mime_type,'checksum',a.checksum
             ) ORDER BY a.object_key),'[]'::jsonb) FROM public.template_assets a WHERE a.template_version_id=v.id) AS assets,
            (SELECT coalesce(jsonb_agg(jsonb_build_object(
              'role',p.role,'bucket',p.bucket,'key',p.object_key,'mime',p.mime_type,'checksum',p.checksum
             ) ORDER BY p.role),'[]'::jsonb) FROM public.templates t JOIN public.photo_folder_items p ON p.folder_id=t.photo_folder_id
             WHERE t.id=v.template_id) AS folder_photos
     FROM public.template_versions v WHERE v.id=$1`, [id],
  );
  return snapshot;
}

export function checkedStorageUrl(value, origin, route, bucket, key) {
  const url = URL.parse(value);
  const expected = "/storage/v1/object/" + route + "/" + bucket + "/" + key.split("/").map(encodeURIComponent).join("/");
  if (!url || url.origin !== origin || url.username || url.password || url.hash || url.pathname !== expected ||
      (route === "sign" ? !url.searchParams.get("token") || [...url.searchParams].length !== 1 : url.search)) {
    throw new EngineError("INVALID_MEDIA_URL", "URL media tidak sah.");
  }
  return url.href;
}

async function fetchFile(storage, bucket, key, digest, mime, limit) {
  if (!sha256.test(digest ?? "")) throw invalidPackage();
  let file;
  try {
    file = await storage.downloadObject(bucket, key, limit);
  } catch {
    throw new EngineError("ASSET_UNAVAILABLE", "Salah satu file template belum dapat dimuat.");
  }
  if (file.bytes.length > limit || checksum(file.bytes) !== digest ||
      file.mimeType?.split(";")[0].trim().toLowerCase() !== mime) throw invalidPackage();
  return file.bytes;
}

async function batches(items, job) {
  const results = [];
  for (let index = 0; index < items.length; index += parallelDownloads) {
    results.push(...await Promise.all(items.slice(index, index + parallelDownloads).map(job)));
  }
  return results;
}

// Folder photos (photo library) used by this version: role -> row. Only roles the manifest uses take part: a design
// slot the manifest declares, or a customer photo field that may show a sample.
export function folderPhotosFor(version, manifest) {
  const slots = new Set(manifest.images.slots.map(item => item.slot));
  const photoFields = new Set(manifest.fields.filter(field => field.type === "image").map(field => field.key));
  const used = new Map();
  for (const item of version.folder_photos ?? []) {
    const slot = slotOfRole(item.role);
    if (slot ? slots.has(slot) : photoFields.has(item.role)) used.set(item.role, item);
  }
  return used;
}

function validateCatalogRows(version, manifest, limits) {
  const prefix = version.template_id + "/" + version.version + "/";
  const folder = folderPhotosFor(version, manifest);
  for (const item of version.folder_photos ?? []) {
    if (!photoRoles.includes(item.role) || item.bucket !== buckets.images || item.mime !== "image/webp" || !libraryKey.test(item.key)) {
      throw invalidPackage();
    }
  }
  const covered = manifest.images.slots.every(item =>
    version.images.some(image => image.slot === item.slot) || folder.has("image_" + item.slot));
  if (version.css_key !== prefix + "style.css" || version.manifest_key !== prefix + "manifest.json" ||
      version.sections.length !== manifest.sections.length || version.sections.length > limits.maxSections ||
      !covered || version.images.length > manifest.images.slots.length || version.images.length > 3 ||
      version.assets.filter(asset => !isSample(asset)).length > limits.maxFonts ||
      (version.thumbnail_slot ?? null) !== (manifest.images.thumbnailSlot ?? null)) throw invalidPackage();

  const sections = new Map(manifest.sections.map(item => [item.key, item]));
  for (const item of version.sections) {
    const declared = sections.get(item.key);
    if (!declared || declared.order !== item.order || declared.required !== item.required ||
        declared.enabled !== item.enabled || item.file !== prefix + "sections/" + item.key + ".html") throw invalidPackage();
  }
  if (version.images.some(item => !manifest.images.slots.some(slot => slot.slot === item.slot) ||
      item.bucket !== buckets.images || item.mime !== "image/webp" || item.key !== prefix + "image-0" + item.slot + ".webp")) {
    throw invalidPackage();
  }
  const photoFields = new Set(manifest.fields.filter(field => field.type === "image").map(field => field.key));
  for (const item of version.assets) {
    if (isSample(item)) {
      if (item.bucket !== buckets.images || item.mime !== "image/webp" || !photoFields.has(sampleFieldOf(item, prefix))) throw invalidPackage();
    } else if (item.bucket !== buckets.files || item.mime !== "font/woff2" ||
      !item.key.startsWith(prefix) || !fontKey.test(item.key.slice(prefix.length))) throw invalidPackage();
  }
  return { prefix, folder };
}

async function loadPackage(version, storage, limits, origin, sectionKey) {
  const manifest = parseManifest(version.manifest);
  const { prefix, folder } = validateCatalogRows(version, manifest, limits);
  // A folder photo replaces the version's own copy for the same role, so that copy is not downloaded.
  const ownSample = asset => !isSample(asset) || !folder.has(sampleFieldOf(asset, prefix));
  const jobs = [
    { kind: "manifest", key: version.manifest_key, checksum: version.manifest_checksum, mime: "application/json", bucket: buckets.files },
    { kind: "css", key: version.css_key, checksum: version.css_checksum, mime: "text/css", bucket: buckets.files },
    ...version.sections.filter(section => section.enabled || section.key === sectionKey)
      .map(section => ({ ...section, kind: "section", sectionKey: section.key, key: section.file, mime: "text/html", bucket: buckets.files })),
    ...version.assets.filter(ownSample).map(asset => ({ ...asset, kind: isSample(asset) ? "sample" : "font" })),
    ...version.images.filter(image => !folder.has("image_" + image.slot)).map(image => ({ ...image, kind: "image" })),
    ...[...folder.values()].map(item => slotOfRole(item.role)
      ? { ...item, kind: "image", slot: slotOfRole(item.role) }
      : { ...item, kind: "sample", field: item.role }),
  ];
  const files = await batches(jobs, async item => {
    const bytes = await fetchFile(storage, item.bucket, item.key, item.checksum, item.mime, limits.maxFileBytes);
    if (item.kind === "image" || item.kind === "sample") {
      const url = checkedStorageUrl(storage.resolvePublicImageUrl(item.key), origin, "public", item.bucket, item.key);
      return { ...item, url };
    }
    if (item.kind === "font") {
      return { ...item, cssUrl: "data:font/woff2;base64," + bytes.toString("base64") };
    }
    try {
      return { ...item, text: decoder.decode(bytes) };
    } catch {
      throw invalidPackage();
    }
  });

  try {
    const stored = JSON.parse(files.find(item => item.kind === "manifest").text);
    if (!isDeepStrictEqual(stored, version.manifest)) throw invalidPackage();
    const fonts = new Map(files.filter(item => item.kind === "font").map(item => [item.key.slice(prefix.length), item.cssUrl]));
    const ast = validateCss(files.find(item => item.kind === "css").text);
    walk(ast, {
      visit: "Url",
      enter(node) {
        const url = fonts.get(node.value);
        if (!url) throw invalidPackage();
        node.value = url;
      },
    });
    const css = generate(ast);
    if (/<\/style/i.test(css)) throw invalidPackage();
    const sections = files.filter(item => item.kind === "section").map(item => {
      validateHtml(item.text);
      return { key: item.sectionKey, name: item.name, required: item.required, enabled: item.enabled, html: item.text };
    });
    const imageUrls = new Map(files.filter(item => item.kind === "image").map(item => ["image_" + item.slot, item.url]));
    const sampleUrls = new Map(files.filter(item => item.kind === "sample").map(item => [item.field ?? sampleFieldOf(item, prefix), item.url]));
    return { manifest, sections, css, imageUrls, sampleUrls };
  } catch (error) {
    if (error instanceof EngineError) throw error;
    throw invalidPackage();
  }
}

export function createPackageLoader({ storage, limits, origin }) {
  const cache = new Map();
  let bytes = 0;
  return async function packageFor(version, sectionKey) {
    const includesDisabled = sectionKey && version.sections.some(section => section.key === sectionKey && !section.enabled);
    const immutable = !includesDisabled && ["PUBLISHED", "RETIRED"].includes(version.status) && version.checksum;
    // Folder photos can change after publication: their checksums are part of the cache key.
    const photos = (version.folder_photos ?? []).map(item => item.role + "=" + item.key + "@" + item.checksum).join(",");
    const key = immutable ? version.id + ":" + version.checksum + ":" + photos : null;
    if (key && cache.has(key)) {
      const item = cache.get(key);
      cache.delete(key);
      cache.set(key, item);
      return item.value;
    }

    const value = await loadPackage(version, storage, limits, origin, sectionKey);
    const size = Buffer.byteLength(value.css) + Buffer.byteLength(JSON.stringify(value.manifest)) +
      value.sections.reduce((sum, section) => sum + Buffer.byteLength(section.html), 0);
    if (key && size <= cacheLimit) {
      // Concurrent loads may have inserted the same immutable version.
      if (cache.has(key)) {
        bytes -= cache.get(key).size;
        cache.delete(key);
      }
      while (cache.size >= cacheEntries || bytes + size > cacheLimit) {
        const oldest = cache.keys().next().value;
        bytes -= cache.get(oldest).size;
        cache.delete(oldest);
      }
      cache.set(key, { value, size });
      bytes += size;
    }
    return value;
  };
}
