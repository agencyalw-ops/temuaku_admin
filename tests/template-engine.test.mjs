import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";
import { test } from "node:test";
import { parse } from "parse5";
import { PGlite } from "@electric-sql/pglite";
import { buckets } from "../src/lib/server/storage/config.mjs";
import { customerMediaKey } from "../src/lib/server/storage/objects.mjs";
import { requireStorageAdmin } from "../src/lib/server/storage/postgres.mjs";
import { checksum } from "../src/lib/server/storage/verify.mjs";
import { loadVersionSnapshot } from "../src/lib/server/templates/engine/package.mjs";
import { createTemplateEngine } from "../src/lib/server/templates/engine/service.mjs";

const ids = Object.fromEntries(["admin","customer","guest","template","version","invitation","photo","photo2","photo3","photo4","photo5","music"]
  .map((name, index) => [name, "00000000-0000-4000-8000-" + String(index + 1).padStart(12, "0")]));
const origin = "https://project.supabase.co";
const homeUrl = "https://temuaku.test/";
const baseTime = Date.parse("2027-01-10T10:00:00Z");
const prefix = ids.template + "/1/";
const coverHtml = '<section data-component="opening"><h1 title="{{groom_name}}">{{groom_name}} dan {{bride_name}}</h1><img src="{{image_1}}" alt=""><button data-action="open-invitation">Buka</button></section>';
const eventHtml = '<section><a data-component="google_maps" href="{{maps_url}}">Lokasi</a><time data-component="countdown"></time><div data-component="gallery"></div><div data-component="music_player"></div><img src="{{bride_photo}}" alt=""></section>';
const limits = { maxFileBytes: 64_000, maxSections: 12, maxFonts: 2 };
const allowedCode = code => error => error.code === code;

function fixture() {
  const objects = new Map();
  const fetches = new Map();
  const signatures = [];
  const assets = new Map();
  const manifest = {
    schemaVersion: 2,
    name: "Ivory Vow",
    stylesheet: "style.css",
    images: { maxSlots: 3, thumbnailSlot: 1, slots: [{ slot: 1, key: "image_1", filename: "image-01.webp" }] },
    sections: [
      { key: "cover", file: "sections/01-cover.html", order: 1, required: true, enabled: true },
      { key: "event", file: "sections/event.html", order: 2, required: false, enabled: true },
      { key: "extra", file: "sections/extra.html", order: 3, required: false, enabled: false },
    ],
    fields: [
      { key: "groom_name", type: "text", required: true, maxLength: 120 },
      { key: "bride_name", type: "text", required: true },
      { key: "event_date", type: "datetime", required: true },
      { key: "event_location", type: "location", required: true },
      { key: "bride_photo", type: "image", required: false },
      { key: "photo_gallery", type: "images", required: false },
      { key: "track", type: "audio", required: false },
    ],
    components: ["opening", "countdown", "gallery", "music_player", "google_maps"],
  };
  function put(bucket, key, contents, mimeType) {
    const bytes = Buffer.from(contents);
    objects.set(bucket + "/" + key, { bytes, mimeType });
    return checksum(bytes);
  }
  const css = "section{color:#123}";
  const version = {
    id: ids.version, template_id: ids.template, version: 1, status: "PUBLISHED", checksum: "immutable-version",
    css_key: prefix + "style.css", css_checksum: put(buckets.files, prefix + "style.css", css, "text/css"),
    manifest_key: prefix + "manifest.json", manifest_checksum: put(buckets.files, prefix + "manifest.json", JSON.stringify(manifest), "application/json"),
    manifest, thumbnail_slot: 1,
    sections: [coverHtml, eventHtml, "<section>Secret disabled section</section>"].map((html, index) => {
      const { key, order, enabled, required } = manifest.sections[index];
      const file = prefix + "sections/" + key + ".html";
      return { key, name: key, order, enabled, required, file, checksum: put(buckets.files, file, html, "text/html") };
    }),
    images: [{
      slot: 1, bucket: buckets.images, key: prefix + "image-01.webp", mime: "image/webp",
      checksum: put(buckets.images, prefix + "image-01.webp", "test-webp", "image/webp"),
    }],
    assets: [],
  };
  const storage = {
    async downloadObject(bucket, key) {
      const identity = bucket + "/" + key;
      fetches.set(identity, (fetches.get(identity) ?? 0) + 1);
      const object = objects.get(identity);
      if (!object) throw new Error("missing");
      return object;
    },
    resolvePublicImageUrl(key) { return origin + "/storage/v1/object/public/template-images/" + key; },
    async createSignedDownloadUrl(bucket, key, ttl) {
      signatures.push({ bucket, key, ttl });
      return origin + "/storage/v1/object/sign/" + bucket + "/" + key + "?token=fixture";
    },
  };
  const values = {
    groom_name: 'Adi <script>alert("text")</script> "', bride_name: "Anindya",
    event_date: "2027-01-15T10:00:00+07:00", event_location: "Jakarta & Kota",
  };
  const invitation = {
    id: ids.invitation, ownerId: ids.customer, slug: "wedding", versionId: version.id, status: "PUBLISHED",
    isPublic: true, ownerActive: true, passwordRequired: false,
    publishedAt: "2027-01-01T10:00:00Z", expiresAt: "2027-01-17T10:00:00Z",
    maxPhotos: 4, maxMusicBytes: "4194304", hiddenSections: [], values,
  };
  const counts = { versions: 0, invitations: 0 };
  const engine = createTemplateEngine({ storage, storageUrl: origin, limits,
    async loadVersion(id) { counts.versions++; return id === version.id ? version : null; },
    async requireAdmin(actorId) { if (actorId !== ids.admin) throw new Error("forbidden"); },
  });
  const publicRender = engine.publicRenderer({
    async resolveInvitation() { counts.invitations++; return invitation; },
    async verifyPassword(id, password) { return id === invitation.id && password === "correct"; },
    async resolveMedia({ ownerId, invitationId, kind, fileId }) {
      return assets.get(fileId) ?? {
        ownerId, invitationId, kind, fileId, bucket: buckets.media,
        key: customerMediaKey(ownerId, invitationId, kind, fileId), size: "1024",
      };
    },
    homeUrl, now: () => baseTime,
  });
  return { version, invitation, engine, publicRender, counts, fetches, put, objects, assets, signatures };
}

function elements(node, tag) {
  return (node.tagName === tag ? [node] : []).concat((node.childNodes ?? []).flatMap(child => elements(child, tag)));
}

test("preview has an independent admin gate and can render a specific disabled section", async () => {
  const f = fixture();
  await assert.rejects(f.engine.preview(ids.customer, ids.version), /forbidden/);
  assert.equal(f.fetches.size, 0);
  const result = await f.engine.preview(ids.admin, ids.version);
  assert.match(result.html, /Aditya dan Anindya/);
  assert.doesNotMatch(result.html, /Secret disabled section/);
  assert.match(result.headers["Content-Security-Policy"], /sandbox allow-scripts/);
  assert.match(result.headers["Content-Security-Policy"], /frame-ancestors 'self'/);
  assert.doesNotMatch(result.headers["Content-Security-Policy"], /allow-same-origin/);
  assert.equal(f.fetches.has(buckets.files + "/" + prefix + "sections/extra.html"), false);
  assert.match((await f.engine.preview(ids.admin, ids.version, "extra")).html, /Secret disabled section/);
  await assert.rejects(f.engine.preview(ids.admin, ids.version, "missing"), allowedCode("SECTION_NOT_FOUND"));
});

test("public uses the pinned immutable version and does not cache personal data or authorization", async () => {
  const f = fixture();
  const first = await f.publicRender({ slug: "wedding" });
  assert.equal(first.kind, "document");
  const head = elements(parse(first.html), "h1")[0];
  assert.equal(head.childNodes[0].value, f.invitation.values.groom_name + " dan Anindya");
  assert.equal(head.attrs.find(attr => attr.name === "title").value, f.invitation.values.groom_name);
  assert.equal(elements(parse(first.html), "script").length, 1);
  assert.match(first.html, /https:\/\/www\.google\.com\/maps\/search\//);
  assert.match(first.html, /data-countdown-target="2027-01-15T03:00:00.000Z"/);
  assert.equal(first.headers["Cache-Control"], "private, no-store");

  f.invitation.hiddenSections = ["cover", "event"];
  f.invitation.values = { ...f.invitation.values, groom_name: "Bayu" };
  f.version.status = "RETIRED";
  const second = await f.publicRender({ slug: "wedding" });
  assert.match(second.html, /Bayu dan Anindya/);
  assert.doesNotMatch(second.html, /alert\("text"\)|data-rendered-section="event"/);
  assert.equal(f.counts.invitations, 2);
  assert.equal(f.counts.versions, 2);
  assert.equal(f.fetches.get(buckets.files + "/" + prefix + "style.css"), 1);

  f.invitation.ownerActive = false;
  await assert.rejects(f.publicRender({ slug: "wedding" }), allowedCode("NOT_FOUND"));
  f.invitation.ownerActive = true;
  f.invitation.expiresAt = "2027-01-09T10:00:00Z";
  assert.deepEqual(await f.publicRender({ slug: "wedding" }), { kind: "redirect", location: homeUrl });
  assert.equal(f.counts.versions, 2);
});

test("password, private status and scope of customer media are enforced before returning a document", async () => {
  const f = fixture();
  f.invitation.isPublic = false;
  await assert.rejects(f.publicRender({ slug: "wedding" }), allowedCode("NOT_FOUND"));
  f.invitation.isPublic = true;
  f.invitation.passwordRequired = true;
  await assert.rejects(f.publicRender({ slug: "wedding", password: "wrong" }), allowedCode("PASSWORD_REQUIRED"));
  assert.equal(f.fetches.size, 0);

  const request = { slug: "wedding", password: "correct" };
  f.invitation.values = { ...f.invitation.values, bride_photo: ids.photo, photo_gallery: [ids.photo, ids.photo2], track: ids.music };
  const success = await f.publicRender(request);
  assert.equal(success.kind, "document");
  assert.equal(f.signatures.length, 3);
  assert.equal(elements(parse(success.html), "audio").length, 1);
  assert.match(success.html, /data-engine-gallery/);
  // Images of the first section load at once; later ones, gallery included, load as the guest scrolls near them.
  const attr = (node, name) => node.attrs.find(item => item.name === name)?.value;
  const sectionImages = Object.fromEntries(elements(parse(success.html), "div")
    .filter(node => attr(node, "data-rendered-section"))
    .map(node => [attr(node, "data-rendered-section"), elements(node, "img").filter(img => attr(img, "src"))]));
  assert.ok(sectionImages.cover.length && sectionImages.event.length >= 2);
  for (const img of sectionImages.cover) assert.equal(attr(img, "loading"), undefined);
  for (const img of sectionImages.event) assert.equal(attr(img, "loading"), "lazy");
  for (const img of [...sectionImages.cover, ...sectionImages.event]) assert.equal(attr(img, "decoding"), "async");
  assert.ok(f.signatures.every(entry => entry.key.startsWith(ids.customer + "/" + ids.invitation + "/") && entry.ttl <= 300));

  f.invitation.values.photo_gallery = [ids.photo2, ids.photo3, ids.photo4, ids.photo5];
  await assert.rejects(f.publicRender(request), allowedCode("BUNDLE_LIMIT"));
  assert.equal(f.signatures.length, 3);
  f.invitation.values.photo_gallery = [ids.photo2];
  f.assets.set(ids.photo, { ownerId: ids.guest, invitationId: ids.invitation, fileId: ids.photo, kind: "photos" });
  await assert.rejects(f.publicRender(request), allowedCode("MEDIA_UNAVAILABLE"));
  f.assets.delete(ids.photo);
  f.assets.set(ids.music, { ownerId: ids.customer, invitationId: ids.invitation, fileId: ids.music, kind: "music",
    bucket: buckets.media, key: customerMediaKey(ids.customer, ids.invitation, "music", ids.music), size: "4194305" });
  await assert.rejects(f.publicRender(request), allowedCode("BUNDLE_LIMIT"));
});

test("customers may replace a design image; an empty slot keeps the template image and replacements count as photos", async () => {
  const f = fixture();
  const design = await f.publicRender({ slug: "wedding" });
  assert.match(design.html, /image-01\.webp/);
  f.invitation.values = { ...f.invitation.values, image_1: ids.photo };
  const replaced = await f.publicRender({ slug: "wedding" });
  assert.doesNotMatch(replaced.html, /image-01\.webp/);
  assert.ok(f.signatures.some(entry => entry.key === customerMediaKey(ids.customer, ids.invitation, "photos", ids.photo)));
  f.invitation.values.photo_gallery = [ids.photo2, ids.photo3, ids.photo4, ids.photo5];
  await assert.rejects(f.publicRender({ slug: "wedding" }), allowedCode("BUNDLE_LIMIT"));
  // The admin preview and demo keep the design image.
  assert.match((await f.engine.demo(ids.version)).html, /image-01\.webp/);
});

test("renderer fails safely for missing, tampered, and unsafe objects", async () => {
  const missing = fixture();
  missing.objects.delete(buckets.files + "/" + prefix + "sections/cover.html");
  await assert.rejects(missing.engine.preview(ids.admin, ids.version), allowedCode("ASSET_UNAVAILABLE"));

  const tampered = fixture();
  tampered.put(buckets.files, prefix + "style.css", "section{color:red}", "text/css");
  await assert.rejects(tampered.engine.preview(ids.admin, ids.version), allowedCode("INVALID_PACKAGE"));

  const unsafe = fixture();
  const cover = unsafe.version.sections[0];
  cover.checksum = unsafe.put(buckets.files, cover.file, '<section><iframe src="/other"></iframe></section>', "text/html");
  await assert.rejects(unsafe.engine.preview(ids.admin, ids.version), allowedCode("INVALID_PACKAGE"));

  const bogus = fixture();
  bogus.version.manifest_checksum = bogus.put(buckets.files, prefix + "manifest.json",
    JSON.stringify({ ...bogus.version.manifest, name: "Another template" }), "application/json");
  await assert.rejects(bogus.engine.preview(ids.admin, ids.version), allowedCode("INVALID_PACKAGE"));
});

test("loads the engine snapshot with checksums from PostgreSQL and checks the admin role", async t => {
  const db = new PGlite();
  t.after(() => db.close());
  // Every migration: the snapshot reads tables added later (photo library).
  const migrations = (await readdir(new URL("../prisma/migrations/", import.meta.url), { withFileTypes: true }))
    .filter(entry => entry.isDirectory()).map(entry => "migrations/" + entry.name + "/migration.sql").sort();
  for (const path of ["shadow-auth.sql", ...migrations]) {
    await db.exec(await readFile(new URL("../prisma/" + path, import.meta.url), "utf8"));
  }
  for (const [id, role] of [[ids.admin, "SUPER_ADMIN"], [ids.customer, "USER"]]) {
    await db.query("INSERT INTO auth.users(id,email) VALUES ($1,'fixture@example.test')", [id]);
    await db.query("INSERT INTO public.profiles(id,full_name,email,role) VALUES ($1,'Fixture','fixture@example.test',$2)", [id, role]);
  }
  await requireStorageAdmin(db, ids.admin);
  await assert.rejects(requireStorageAdmin(db, ids.customer), allowedCode("FORBIDDEN"));
  const { rows: [category] } = await db.query("INSERT INTO public.categories(name,slug) VALUES ('Test','test') RETURNING id");
  const { rows: [draft] } = await db.query("SELECT * FROM public.create_template_draft($1,$2,'Test','test','Demo')", [ids.admin, category.id]);
  const digest = checksum(Buffer.from("test"));
  await db.query("UPDATE public.template_versions SET css_checksum=$2, manifest_checksum=$2 WHERE id=$1", [draft.version_id, digest]);
  const snapshot = await loadVersionSnapshot(db, draft.version_id);
  assert.equal(snapshot.template_id, draft.template_id);
  assert.equal(snapshot.css_checksum, digest);
  assert.equal(snapshot.manifest_checksum, digest);
  assert.deepEqual(snapshot.sections, []);
});

test("sample photos stand in for empty customer photos in preview and demo only; empty photos are hidden", async () => {
  const f = fixture();
  const photo = img => elements(parse(img), "img").find(node => node.attrs.some(item => item.name === "alt" && item.value === ""
    && !node.attrs.some(entry => entry.name === "src" && entry.value.includes("image-01"))));
  // Without a sample the empty photo is hidden instead of rendering a broken image.
  const plain = photo((await f.engine.preview(ids.admin, ids.version)).html);
  assert.ok(plain.attrs.some(item => item.name === "hidden"));
  assert.equal(plain.attrs.some(item => item.name === "src"), false);

  const key = prefix + "samples/bride_photo.webp";
  f.version.assets = [{ type: "SAMPLE_PHOTO", bucket: buckets.images, key, mime: "image/webp",
    checksum: f.put(buckets.images, key, "sample-webp", "image/webp") }];
  f.version.checksum = "with-sample";
  const url = origin + "/storage/v1/object/public/template-images/" + key;
  for (const html of [(await f.engine.preview(ids.admin, ids.version)).html, (await f.engine.demo(ids.version)).html]) {
    const node = elements(parse(html), "img").find(item => item.attrs.some(entry => entry.name === "src" && entry.value === url));
    assert.ok(node, "sample photo rendered");
    assert.equal(node.attrs.some(item => item.name === "hidden"), false);
  }
  // A real invitation never shows the sample.
  const published = await f.publicRender({ slug: "wedding" });
  assert.equal(published.html?.includes("samples/bride_photo"), false);

  // A sample for a field the manifest does not declare as a photo is a tampered package.
  f.version.assets = [{ ...f.version.assets[0], key: prefix + "samples/groom_name.webp" }];
  f.version.checksum = "tampered";
  await assert.rejects(f.engine.preview(ids.admin, ids.version), allowedCode("INVALID_PACKAGE"));
});

test("photo library: folder photos replace the version's copies, are checksum-verified and change the cache key", async () => {
  const f = fixture();
  const publicUrl = key => origin + "/storage/v1/object/public/template-images/" + key;
  const libraryPhoto = contents => {
    const sum = checksum(Buffer.from(contents));
    const key = "photo-library/" + sum.slice(0, 32) + ".webp";
    f.put(buckets.images, key, contents, "image/webp");
    return { bucket: buckets.images, key, mime: "image/webp", checksum: sum };
  };
  const couple = libraryPhoto("couple-photo");
  // An own sample photo that the folder overrides: it must not even be downloaded.
  const ownSample = prefix + "samples/bride_photo.webp";
  f.version.assets = [{ type: "SAMPLE_PHOTO", bucket: buckets.images, key: ownSample, mime: "image/webp",
    checksum: f.put(buckets.images, ownSample, "own-sample", "image/webp") }];
  f.version.folder_photos = [{ role: "image_1", ...couple }, { role: "bride_photo", ...couple }, { role: "image_3", ...couple }];
  const demo = (await f.engine.demo(ids.version)).html;
  assert.ok(demo.includes(publicUrl(couple.key)), "folder photo rendered");
  assert.equal(demo.includes("image-01.webp"), false, "own design image replaced");
  assert.equal(demo.includes("samples/bride_photo"), false, "own sample replaced");
  assert.equal(f.fetches.get(buckets.images + "/" + prefix + "image-01.webp") ?? 0, 0);
  assert.equal(f.fetches.get(buckets.images + "/" + ownSample) ?? 0, 0);
  // A real invitation that keeps the default design image shows the folder photo as well.
  assert.ok((await f.publicRender({ slug: "wedding" })).html.includes(publicUrl(couple.key)));

  // The version may drop its own copy of a slot the folder provides; without the folder it is incomplete.
  f.version.images = [];
  assert.ok((await f.engine.demo(ids.version)).html.includes(publicUrl(couple.key)));
  f.version.folder_photos = [{ role: "bride_photo", ...couple }];
  f.version.checksum = "without-slot";
  await assert.rejects(f.engine.demo(ids.version), allowedCode("INVALID_PACKAGE"));

  // Same version checksum, new folder photo: the cache key follows the folder, so the new photo shows at once.
  const fresh = libraryPhoto("new-couple-photo");
  f.version.checksum = "immutable-version";
  f.version.folder_photos = [{ role: "image_1", ...couple }];
  assert.ok((await f.engine.demo(ids.version)).html.includes(publicUrl(couple.key)));
  f.version.folder_photos = [{ role: "image_1", ...fresh }];
  const replaced = (await f.engine.demo(ids.version)).html;
  assert.ok(replaced.includes(publicUrl(fresh.key)));
  assert.equal(replaced.includes(publicUrl(couple.key)), false);

  // Tampered rows are refused: wrong checksum, a key outside the library, an unknown role.
  f.version.folder_photos = [{ role: "image_1", ...fresh, checksum: couple.checksum }];
  await assert.rejects(f.engine.demo(ids.version), allowedCode("INVALID_PACKAGE"));
  f.version.folder_photos = [{ role: "image_1", ...fresh, key: prefix + "image-01.webp" }];
  await assert.rejects(f.engine.demo(ids.version), allowedCode("INVALID_PACKAGE"));
  f.version.folder_photos = [{ role: "cover", ...fresh }];
  await assert.rejects(f.engine.demo(ids.version), allowedCode("INVALID_PACKAGE"));
});
