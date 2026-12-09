// In-memory template package for customer tests: one manifest v2 version with two visible sections, a disabled one,
// a template image and customer media fields. register(id) exposes the same package under a database version id.
import { buckets } from "../../src/lib/server/storage/config.mjs";
import { checksum } from "../../src/lib/server/storage/verify.mjs";
import { createTemplateEngine } from "../../src/lib/server/templates/engine/service.mjs";

export const storageOrigin = "https://project.supabase.co";

export const manifest = {
  schemaVersion: 2,
  name: "Ivory Vow",
  stylesheet: "style.css",
  images: { maxSlots: 3, thumbnailSlot: 1, slots: [{ slot: 1, key: "image_1", filename: "image-01.webp" }] },
  sections: [
    { key: "cover", file: "sections/cover.html", order: 1, required: true, enabled: true },
    { key: "event", file: "sections/event.html", order: 2, required: false, enabled: true },
    { key: "gallery", file: "sections/gallery.html", order: 3, required: false, enabled: true },
    { key: "extra", file: "sections/extra.html", order: 4, required: false, enabled: false },
  ],
  fields: [
    { key: "groom_name", type: "text", required: true, maxLength: 60, label: "Nama mempelai pria" },
    { key: "bride_name", type: "text", required: true, maxLength: 60, label: "Nama mempelai wanita" },
    { key: "message", type: "textarea", required: false, maxLength: 500 },
    { key: "event_date", type: "datetime", required: true },
    { key: "event_location", type: "location", required: true },
    { key: "cover_photo", type: "image", required: false },
    { key: "photo_gallery", type: "images", required: false, maxItems: 6 },
    { key: "track", type: "audio", required: false },
    { key: "show_countdown", type: "boolean", required: false },
  ],
  components: ["opening", "countdown", "gallery", "music_player", "google_maps"],
};

const html = {
  cover: '<section data-component="opening"><h1>{{groom_name}} &amp; {{bride_name}}</h1><img src="{{image_1}}" alt=""><img src="{{cover_photo}}" alt=""><button data-action="open-invitation">Buka</button></section>',
  event: '<section><p>{{message}}</p><a data-component="google_maps" href="{{maps_url}}">Lokasi</a><time data-component="countdown"></time><div data-component="music_player"></div></section>',
  gallery: '<section><div data-component="gallery"></div></section>',
  extra: "<section>Secret disabled section</section>",
};

export function templateFixture() {
  const objects = new Map();
  const signatures = [];
  const templateId = "00000000-0000-4000-8000-000000000001";
  const prefix = templateId + "/1/";
  const put = (bucket, key, contents, mimeType) => {
    const bytes = Buffer.from(contents);
    objects.set(bucket + "/" + key, { bytes, mimeType });
    return checksum(bytes);
  };
  const base = {
    template_id: templateId, version: 1, status: "PUBLISHED", checksum: "immutable-version",
    css_key: prefix + "style.css", css_checksum: put(buckets.files, prefix + "style.css", "section{color:#123}", "text/css"),
    manifest_key: prefix + "manifest.json", manifest_checksum: put(buckets.files, prefix + "manifest.json", JSON.stringify(manifest), "application/json"),
    manifest, thumbnail_slot: 1,
    sections: manifest.sections.map(({ key, order, enabled, required }) => {
      const file = prefix + "sections/" + key + ".html";
      return { key, name: key, order, enabled, required, file, checksum: put(buckets.files, file, html[key], "text/html") };
    }),
    images: [{ slot: 1, bucket: buckets.images, key: prefix + "image-01.webp", mime: "image/webp",
      checksum: put(buckets.images, prefix + "image-01.webp", "test-webp", "image/webp") }],
    assets: [],
  };
  const versions = new Map();
  const storage = {
    async downloadObject(bucket, key) {
      const object = objects.get(bucket + "/" + key);
      if (!object) throw Object.assign(new Error("missing"), { code: "OBJECT_MISSING" });
      return object;
    },
    resolvePublicImageUrl: key => storageOrigin + "/storage/v1/object/public/template-images/" + key,
    async createSignedDownloadUrl(bucket, key, ttl) {
      signatures.push({ bucket, key, ttl });
      return storageOrigin + "/storage/v1/object/sign/" + bucket + "/" + key + "?token=fixture";
    },
  };
  const engine = createTemplateEngine({
    storage, storageUrl: storageOrigin, limits: { maxFileBytes: 64_000, maxSections: 12, maxFonts: 2 },
    loadVersion: async id => versions.get(id) ?? null,
    requireAdmin: async () => { throw new Error("forbidden"); },
  });
  return {
    engine, storage, objects, signatures, put,
    // extra: snapshot overrides, e.g. folder_photos (photo library) or images.
    register(id, status = "PUBLISHED", extra = {}) {
      versions.set(id, { ...base, id, status, ...extra });
      return id;
    },
  };
}
