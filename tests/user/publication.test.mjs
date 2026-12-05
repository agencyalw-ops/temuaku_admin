import assert from "node:assert/strict";
import { test } from "node:test";
import { createEditorApi } from "../../src/lib/server/user-api/editor.mjs";
import { createPublicationApi } from "../../src/lib/server/user-api/publication.mjs";
import { isPublicSlug, reservedSlugs, slugBase } from "../../src/lib/server/user-api/slug.mjs";
import { alice, bob, createDatabase, createTestApi, installManifest, one, purchase } from "./setup.mjs";
import { manifest } from "./engine-fixture.mjs";

const complete = {
  groom_name: "Arka", bride_name: "Nara", event_date: "2027-06-20T10:00:00+07:00",
  event_location: { venue: "Gedung Serbaguna", address: "Wonosobo" },
};
const day = 24 * 60 * 60 * 1000;

test("§10 publication, slug and entitlement lifecycle", async t => {
  const db = await createDatabase();
  t.after(() => db.close());
  const call = createTestApi(db, ({ transact }) => ({
    editor: createEditorApi({ transact }),
    publication: createPublicationApi({ transact, publicUrl: slug => "https://temuaku.test/" + slug }),
  }));
  const first = await purchase(db, alice);
  const second = await purchase(db, alice);
  const foreign = await purchase(db, bob);
  await installManifest(db, first.versionId, manifest);
  const path = id => "invitations/" + id;
  const revisionOf = async id => (await one(db, "SELECT revision FROM public.invitations WHERE id=$1", [id])).revision;
  const fill = async id => call("PATCH", path(id) + "/content", { body: { revision: await revisionOf(id), personalization: complete }, status: 200 });

  await t.test("first publish requires a verified owner, the current revision and complete content", async () => {
    const incomplete = await call("POST", path(first.invitationId) + "/publish", { body: { revision: 0 } });
    assert.deepEqual([incomplete.status, incomplete.json.error.code], [422, "INVALID_CONTENT"]);
    assert.ok(incomplete.json.error.fields["personalization.groom_name"]);
    await fill(first.invitationId);
    const unverified = await call("POST", path(first.invitationId) + "/publish", { token: "alice.unverified.token", body: { revision: 1 } });
    assert.equal(unverified.status, 403);
    const stale = await call("POST", path(first.invitationId) + "/publish", { body: { revision: 0 } });
    assert.deepEqual([stale.status, stale.json.error.code], [409, "STALE_REVISION"]);
    assert.equal((await call("POST", path(foreign.invitationId) + "/publish", { body: { revision: 0 } })).status, 404);
  });

  let published;
  await t.test("publishing reserves the slug from the couple names and starts the paid duration once", async () => {
    const { json } = await call("POST", path(first.invitationId) + "/publish", { body: { revision: 1 }, status: 200 });
    published = json.data;
    assert.deepEqual([published.state, published.slug, published.publicUrl], ["PUBLISHED", "arka-nara", "https://temuaku.test/arka-nara"]);
    assert.equal(Date.parse(published.expiredAt) - Date.parse(published.firstPublishedAt), published.bundle.durationDays * day);
    const again = await call("POST", path(first.invitationId) + "/publish", { body: { revision: published.revision } });
    assert.deepEqual([again.status, again.json.error.fields.action], [409, "ALREADY_PUBLISHED"]);
  });

  await t.test("collisions get a random suffix; reserved routes are never used", async () => {
    await fill(second.invitationId);
    const { json } = await call("POST", path(second.invitationId) + "/publish", { body: { revision: 1 }, status: 200 });
    assert.match(json.data.slug, /^arka-nara-[0-9a-f]{5}$/);
    // Reserved and empty bases (database is authoritative even if a caller passes them directly).
    await db.query("SELECT public.publish_invitation($1,$2,clock_timestamp(),'Login')", [foreign.invitationId, bob]);
    const reserved = await one(db, "SELECT slug FROM public.invitations WHERE id=$1", [foreign.invitationId]);
    assert.match(reserved.slug, /^login-[0-9a-f]{5}$/);
    assert.equal((await one(db, "SELECT public.normalize_slug_base('  !! ') AS s")).s, "undangan");
  });

  await t.test("concurrent publishes with one idempotency key produce one publication", async () => {
    const third = await purchase(db, alice);
    await fill(third.invitationId);
    const body = { revision: 1, idempotencyKey: "publish-key-0001" };
    const replies = await Promise.all([1, 2].map(() => call("POST", path(third.invitationId) + "/publish", { body })));
    assert.deepEqual(replies.map(reply => reply.status), [200, 200]);
    assert.equal(replies[0].json.data.slug, replies[1].json.data.slug);
    const events = await db.query("SELECT event_type FROM public.entitlement_events WHERE invitation_id=$1 AND event_type='FIRST_PUBLISHED'", [third.invitationId]);
    assert.equal(events.rows.length, 1);
    const conflict = await call("POST", path(third.invitationId) + "/publish", { body: { revision: 9, idempotencyKey: "publish-key-0001" } });
    assert.equal(conflict.json.error.code, "IDEMPOTENCY_CONFLICT");
  });

  await t.test("unpublish hides the link without pausing the timer; republish keeps slug and expiry", async () => {
    const stale = await call("POST", path(first.invitationId) + "/unpublish", { body: { revision: 0 } });
    assert.deepEqual([stale.status, stale.json.error.code], [409, "STALE_REVISION"]);
    const hidden = (await call("POST", path(first.invitationId) + "/unpublish", { body: { revision: published.revision }, status: 200 })).json.data;
    assert.deepEqual([hidden.state, hidden.publicUrl, hidden.expiredAt], ["UNPUBLISHED", null, published.expiredAt]);
    assert.equal((await call("POST", path(first.invitationId) + "/unpublish")).status, 409);
    const again = (await call("POST", path(first.invitationId) + "/publish", { body: { revision: hidden.revision }, status: 200 })).json.data;
    assert.deepEqual([again.slug, again.expiredAt, again.firstPublishedAt], [published.slug, published.expiredAt, published.firstPublishedAt]);
    await assert.rejects(db.query("UPDATE public.invitations SET slug='baru' WHERE id=$1", [first.invitationId]), /permanent/);
  });

  await t.test("trash revokes access; restore keeps the expiry and returns unpublished", async () => {
    assert.equal((await call("POST", path(first.invitationId) + "/trash", { body: {} })).status, 422);
    const trashed = (await call("POST", path(first.invitationId) + "/trash", { body: { confirm: true }, status: 200 })).json.data;
    assert.deepEqual([trashed.state, trashed.isPublished, trashed.publicUrl], ["TRASHED", false, null]);
    // Longest retention: 30 days after its own expiry for live content.
    assert.equal(Date.parse(trashed.purgeAt), Date.parse(published.expiredAt) + 30 * day);
    const blocked = await call("POST", path(first.invitationId) + "/publish", { body: { revision: trashed.revision } });
    assert.deepEqual([blocked.status, blocked.json.error.fields.action], [409, "TRASHED"]);
    assert.equal((await call("POST", path(first.invitationId) + "/trash", { body: { confirm: true } })).status, 409);
    const restored = (await call("POST", path(first.invitationId) + "/restore", { status: 200 })).json.data;
    assert.deepEqual([restored.state, restored.expiredAt, restored.purgeAt, restored.slug], ["UNPUBLISHED", published.expiredAt, null, "arka-nara"]);
    assert.equal((await call("POST", path(first.invitationId) + "/restore")).status, 409);
    const { rows } = await db.query("SELECT event_type FROM public.entitlement_events WHERE invitation_id=$1 ORDER BY occurred_at", [first.invitationId]);
    assert.deepEqual(rows.map(row => row.event_type), ["FULFILLED", "FIRST_PUBLISHED", "UNPUBLISHED", "PUBLISHED", "TRASHED", "RESTORED"]);
  });

  await t.test("a trashed draft is purged 30 days after trashing", async () => {
    const draft = await purchase(db, alice);
    const trashed = (await call("POST", path(draft.invitationId) + "/trash", { body: { confirm: true }, status: 200 })).json.data;
    assert.ok(Math.abs(Date.parse(trashed.purgeAt) - (Date.parse(trashed.deletedAt) + 30 * day)) < 1000);
  });

  await t.test("reserved slugs match the database list", async () => {
    const { rows: [definition] } = await db.query("SELECT pg_get_functiondef('public.is_reserved_slug(text)'::regprocedure) AS sql");
    const listed = [...definition.sql.matchAll(/'([a-z0-9-]+)'/g)].map(match => match[1]);
    assert.deepEqual(listed.sort(), [...reservedSlugs].sort());
  });
});

test("§10 slug helpers", () => {
  assert.equal(slugBase(["Arka", "Nara"]), "arka-nara");
  assert.equal(slugBase(["Renée", "José Ñoño"]), "renee-jose-nono");
  assert.equal(slugBase(["&&&"]), "undangan");
  assert.equal(slugBase(["x".repeat(100)]).length, 60);
  assert.equal(isPublicSlug("arka-nara"), true);
  assert.equal(isPublicSlug("admin"), false);
  assert.equal(isPublicSlug("../etc"), false);
  assert.equal(isPublicSlug("Arka"), false);
});
