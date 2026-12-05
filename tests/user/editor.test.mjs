import assert from "node:assert/strict";
import { test } from "node:test";
import { createEditorApi } from "../../src/lib/server/user-api/editor.mjs";
import { personalize } from "../../src/lib/server/templates/engine/manifest.mjs";
import { alice, attachMedia, bob, createDatabase, createTestApi, installManifest, one, purchase } from "./setup.mjs";
import { manifest } from "./engine-fixture.mjs";

const complete = {
  groom_name: "Arka", bride_name: "Nara", event_date: "2027-06-20T10:00:00+07:00",
  event_location: { venue: "Lokasi Demo", address: "Wonosobo" },
};

test("§08 invitation editor and personalization", async t => {
  const db = await createDatabase();
  t.after(() => db.close());
  const call = createTestApi(db, ({ transact }) => ({ editor: createEditorApi({ transact }) }));
  const mine = await purchase(db, alice);
  const foreign = await purchase(db, bob);
  await installManifest(db, mine.versionId, manifest);
  const path = "invitations/" + mine.invitationId;
  const patch = (body, options = {}) => call("PATCH", path + "/content", { body, ...options });

  await t.test("schema comes from the pinned manifest with bundle limits", async () => {
    const { json } = await call("GET", path + "/editor", { status: 200 });
    const editor = json.data;
    assert.equal(editor.revision, 0);
    // Design image slots come first as optional photo fields the customer may replace.
    assert.deepEqual(editor.fields.map(field => field.key), ["image_1", ...manifest.fields.map(field => field.key)]);
    assert.deepEqual(editor.fields[0], { key: "image_1", type: "image", label: "Foto desain 1", required: false, mediaType: "PHOTO", designSlot: 1 });
    assert.equal(editor.fields.find(field => field.key === "photo_gallery").mediaType, "PHOTO");
    assert.deepEqual(editor.sections.map(section => section.key), ["cover", "event", "gallery"]);
    assert.deepEqual(editor.templateImages, [{ slot: 1, key: "image_1", readOnly: false }]);
    assert.deepEqual(editor.limits, { maxPhotos: 4, maxMusicBytes: "5000000", photosUsed: 0, musicUsed: 0 });
    assert.equal(editor.completeness.ready, false);
    assert.ok(editor.completeness.issues["personalization.groom_name"]);
    assert.equal((await call("GET", "invitations/" + foreign.invitationId + "/editor")).status, 404);
  });

  let revision = 0;
  await t.test("draft saves accept partial content and normalize locations server-side", async () => {
    const { json } = await patch({ revision, personalization: { groom_name: " Arka ", event_location: { venue: "Gedung", address: "Bandung" } },
      sectionPreferences: { gallery: false } }, { status: 200 });
    revision = json.data.revision;
    assert.equal(revision, 1);
    assert.deepEqual(json.data.values, { groom_name: "Arka", event_location: { venue: "Gedung", address: "Bandung" } });
    assert.equal(json.data.sections.find(section => section.key === "gallery").visible, false);
    assert.match(json.data.derived.mapsUrl, /^https:\/\/www\.google\.com\/maps\/search\/\?api=1&query=Gedung%2C\+Bandung$/);
    assert.equal(json.data.completeness.ready, false);
  });

  await t.test("stale revisions are rejected without losing the newer save", async () => {
    const stale = await patch({ revision: 0, personalization: { groom_name: "Lama" } });
    assert.deepEqual([stale.status, stale.json.error.code], [409, "STALE_REVISION"]);
    const editor = (await call("GET", path + "/editor", { status: 200 })).json.data;
    assert.equal(editor.values.groom_name, "Arka");
  });

  await t.test("unknown fields, markup, URLs, foreign media and hidden required sections are rejected", async () => {
    const cases = [
      [{ personalization: { evil: "x" } }, "personalization.evil"],
      [{ personalization: { groom_name: "<script>alert(1)</script>" } }, "personalization.groom_name"],
      [{ personalization: { groom_name: "Baris\nbaru" } }, "personalization.groom_name"],
      [{ personalization: { image_1: crypto.randomUUID() } }, "personalization.image_1"],
      [{ personalization: { cover_photo: "https://evil.example/a.jpg" } }, "personalization.cover_photo"],
      [{ personalization: { cover_photo: crypto.randomUUID() } }, "personalization.cover_photo"],
      [{ personalization: { event_date: "20 Juni 2027" } }, "personalization.event_date"],
      [{ personalization: { event_location: { venue: "A", mapsUrl: "https://evil.example" } } }, "personalization.event_location"],
      [{ sectionPreferences: { cover: false } }, "sectionPreferences.cover"],
      [{ sectionPreferences: { extra: true } }, "sectionPreferences.extra"],
    ];
    for (const [body, field] of cases) {
      const response = await patch({ revision, ...body });
      assert.equal(response.status, 422, JSON.stringify(body));
      assert.equal(response.json.error.code, "INVALID_CONTENT");
      assert.ok(response.json.error.fields[field], field);
    }
    assert.equal((await patch({ revision, personalization: {}, role: "x" })).status, 422);
    const otherMedia = await attachMedia(db, { invitationId: foreign.invitationId, userId: bob });
    assert.equal((await patch({ revision, personalization: { cover_photo: otherMedia } })).status, 422);
  });

  await t.test("attached media can be referenced and the content becomes publishable", async () => {
    const photo = await attachMedia(db, { invitationId: mine.invitationId, userId: alice });
    const music = await attachMedia(db, { invitationId: mine.invitationId, userId: alice, type: "MUSIC", slot: "track" });
    const { json } = await patch({ revision: (await one(db, "SELECT revision FROM public.invitations WHERE id=$1", [mine.invitationId])).revision,
      personalization: { ...complete, cover_photo: photo, photo_gallery: [photo], track: music, show_countdown: true } }, { status: 200 });
    assert.equal(json.data.completeness.ready, true);
    assert.equal(json.data.limits.photosUsed, 1);
    assert.equal(json.data.derived.eventDateIso, "2027-06-20T03:00:00.000Z");
    revision = json.data.revision;
    const context = personalize(manifest, json.data.values, { maxPhotos: 4, maxMusicBytes: 5000000 });
    assert.equal(context.text.get("event_location"), "Lokasi Demo, Wonosobo");
  });

  await t.test("reset needs confirmation and keeps media", async () => {
    assert.equal((await call("POST", path + "/reset", { body: { revision } })).status, 422);
    const { json } = await call("POST", path + "/reset", { body: { revision, confirm: true }, status: 200 });
    assert.deepEqual([json.data.values, json.data.sectionPreferences], [{}, {}]);
    assert.equal(json.data.media.length, 2);
    revision = json.data.revision;
  });

  await t.test("editing after publication keeps the clock; trashed or refunded invitations are locked", async () => {
    await patch({ revision, personalization: complete }, { status: 200 });
    await db.query("UPDATE public.invitations SET slug='arka-nara' WHERE id=$1", [mine.invitationId]);
    await db.query("SELECT public.publish_invitation($1,$2)", [mine.invitationId, alice]);
    const before = await one(db, "SELECT first_published_at, expired_at, revision FROM public.invitations WHERE id=$1", [mine.invitationId]);
    await patch({ revision: before.revision, personalization: { ...complete, groom_name: "Arka Baru" } }, { status: 200 });
    const after = await one(db, "SELECT first_published_at, expired_at FROM public.invitations WHERE id=$1", [mine.invitationId]);
    assert.deepEqual(after, { first_published_at: before.first_published_at, expired_at: before.expired_at });
    await db.query("UPDATE public.invitations SET deleted_at=clock_timestamp(), is_published=false WHERE id=$1", [mine.invitationId]);
    const { revision: current } = await one(db, "SELECT revision FROM public.invitations WHERE id=$1", [mine.invitationId]);
    const locked = await patch({ revision: current, personalization: complete });
    assert.deepEqual([locked.status, locked.json.error.code], [409, "INVALID_STATE"]);
  });
});
