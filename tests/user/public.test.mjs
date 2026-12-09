import assert from "node:assert/strict";
import { test } from "node:test";
import {
  createPreviewApi, createPreviewHandler, createPreviewTokens, createPublicInvitationHandler, customerOrigin, publicInvitation,
} from "../../src/lib/server/user-api/public-invitation.mjs";
import { alice, appOrigin, attachMedia, bob, createDatabase, createTestApi, installManifest, one, purchase } from "./setup.mjs";
import { manifest, storageOrigin, templateFixture } from "./engine-fixture.mjs";

const day = 24 * 60 * 60 * 1000;
const homeUrl = "https://temuaku.test/";
const quiet = { error() {} };
const content = {
  groom_name: "Arka", bride_name: "Nara", message: "<b>Halo</b>", event_date: "2027-06-20T10:00:00+07:00",
  event_location: { venue: "Gedung Serbaguna", address: "Wonosobo" },
};

test("§11 public render and owner preview", async t => {
  const db = await createDatabase();
  t.after(() => db.close());
  const fixture = templateFixture();
  const mine = await purchase(db, alice);
  await installManifest(db, mine.versionId, manifest);
  fixture.register(mine.versionId);
  const transact = work => db.transaction(work);
  let allow = true;
  const handle = createPublicInvitationHandler({ db, engine: fixture.engine, homeUrl, limiter: async () => allow, log: quiet });
  const get = slug => handle(new Request("https://temuaku.test/" + slug), slug);

  async function publishWith(invitationId, owner, values, { at, base = "arka-nara" } = {}) {
    await db.query("UPDATE public.invitations SET personalization=$2::jsonb, section_preferences=$3::jsonb WHERE id=$1",
      [invitationId, JSON.stringify(values), JSON.stringify({ gallery: false })]);
    await db.query("SELECT public.publish_invitation($1,$2,coalesce($3::timestamptz, clock_timestamp()),$4)", [invitationId, owner, at ?? null, base]);
    return (await one(db, "SELECT slug FROM public.invitations WHERE id=$1", [invitationId])).slug;
  }

  const cover = await attachMedia(db, { invitationId: mine.invitationId, userId: alice, slot: "cover_photo" });
  const slug = await publishWith(mine.invitationId, alice, { ...content, cover_photo: cover });
  const unavailable = await (await get("tidak-ada-sama-sekali")).text();

  await t.test("a published invitation renders with escaped values, verified media and private headers", async () => {
    const response = await get(slug);
    assert.equal(response.status, 200);
    const html = await response.text();
    assert.match(html, /Arka &amp; Nara/);
    assert.ok(html.includes("&lt;b&gt;Halo&lt;/b&gt;") && !html.includes("<b>Halo</b>"));
    assert.ok(html.includes(storageOrigin + "/storage/v1/object/sign/invitation-media/" + alice + "/" + mine.invitationId + "/photos/" + cover));
    assert.ok(!html.includes('data-rendered-section="gallery"'), "hidden optional section");
    assert.ok(!html.includes("Secret disabled section"));
    assert.equal(response.headers.get("Cache-Control"), "private, no-store");
    assert.equal(response.headers.get("X-Robots-Tag"), "noindex, nofollow, noimageindex");
    assert.match(response.headers.get("Content-Security-Policy"), /frame-ancestors 'none'/);
    assert.ok(fixture.signatures.every(item => item.ttl <= 300));
  });

  await t.test("hidden states share one generic unavailable page", async () => {
    for (const candidate of ["admin", "../etc", "ARKA", "x".repeat(90)]) {
      const response = await get(candidate);
      assert.equal(response.status, 404, candidate);
    }
    await db.query("SELECT public.unpublish_invitation($1,$2)", [mine.invitationId, alice]);
    const hidden = await get(slug);
    assert.equal(hidden.status, 404);
    assert.equal(await hidden.text(), unavailable);
    await db.query("SELECT public.publish_invitation($1,$2)", [mine.invitationId, alice]);
    await db.query("UPDATE public.profiles SET status='SUSPENDED' WHERE id=$1", [alice]);
    assert.equal((await get(slug)).status, 404);
    await db.query("UPDATE public.profiles SET status='ACTIVE' WHERE id=$1", [alice]);
    assert.equal((await get(slug)).status, 200);
  });

  await t.test("expired links redirect home even before the expiry job runs", async () => {
    const old = await purchase(db, bob, { paidAt: new Date(Date.now() - 30 * day).toISOString() });
    const oldSlug = await publishWith(old.invitationId, bob, content, { at: new Date(Date.now() - 29 * day).toISOString(), base: "lama" });
    const response = await get(oldSlug);
    assert.deepEqual([response.status, response.headers.get("Location")], [302, homeUrl]);
    await db.query("SELECT public.expire_invitations()");
    assert.equal((await get(oldSlug)).status, 302);
    await db.query("SELECT public.trash_invitation($1,$2)", [old.invitationId, bob]);
    assert.equal((await get(oldSlug)).status, 404, "trashed links are unavailable, not redirected");
  });

  await t.test("media that do not belong to the invitation fail closed", async () => {
    const other = await purchase(db, bob);
    const foreignMedia = await attachMedia(db, { invitationId: other.invitationId, userId: bob, slot: "cover_photo" });
    await db.query("UPDATE public.invitations SET personalization = personalization || jsonb_build_object('cover_photo', $2::text) WHERE id=$1",
      [mine.invitationId, foreignMedia]);
    const response = await get(slug);
    assert.equal(response.status, 503);
    assert.ok(!(await response.text()).includes(foreignMedia));
    await db.query("UPDATE public.invitations SET personalization = personalization || jsonb_build_object('cover_photo', $2::text) WHERE id=$1",
      [mine.invitationId, cover]);
  });

  await t.test("trash hides the page; rate limits answer 429", async () => {
    allow = false;
    assert.equal((await get(slug)).status, 429);
    allow = true;
    await db.query("SELECT public.trash_invitation($1,$2)", [mine.invitationId, alice]);
    assert.equal((await get(slug)).status, 404);
    await db.query("SELECT public.restore_invitation($1,$2)", [mine.invitationId, alice]);
  });

  await t.test("owner preview: signed short-lived link, draft values, framed only by the customer app", async () => {
    let clock = Date.now();
    const previewTokens = createPreviewTokens("p".repeat(40), { now: () => clock });
    const call = createTestApi(db, () => ({ preview: createPreviewApi({ transact, previewTokens, apiOrigin: "https://api.temuaku.test" }) }));
    const draft = await purchase(db, alice);
    await db.query("UPDATE public.invitations SET personalization=$2::jsonb WHERE id=$1", [draft.invitationId, JSON.stringify({ groom_name: "Draf" })]);
    const { json } = await call("GET", "invitations/" + draft.invitationId + "/preview", { status: 200 });
    assert.match(json.data.url, /^https:\/\/api\.temuaku\.test\/api\/preview\/[\w-]+\.[\w-]+$/);
    const token = json.data.url.split("/").at(-1);
    const preview = createPreviewHandler({ transact, engine: fixture.engine, previewTokens, frameAncestors: () => new Set([appOrigin]), homeUrl, log: quiet });
    const response = await preview(token);
    assert.equal(response.status, 200);
    assert.match(await response.text(), /Draf &amp;/);
    assert.match(response.headers.get("Content-Security-Policy"), new RegExp("frame-ancestors 'self' " + appOrigin.replace(/\./g, "\\.")));
    assert.equal((await preview(token.slice(0, -2) + "xx")).status, 404, "tampered");
    const forged = Buffer.from(JSON.stringify({ i: draft.invitationId, u: bob, e: 9999999999 })).toString("base64url");
    assert.equal((await preview(forged + "." + token.split(".")[1])).status, 404);
    assert.equal((await call("GET", "invitations/" + draft.invitationId + "/preview", { token: "bob.verified.token" })).status, 404);
    clock += 11 * 60 * 1000;
    assert.equal((await preview(token)).status, 404, "expired");
  });
});

test("§11 public gate mapping", () => {
  const now = Date.parse("2027-01-05T00:00:00Z");
  const row = { id: "x", user_id: "u", status: "ACTIVE", is_published: true, first_published_at: "2027-01-01T00:00:00Z",
    expired_at: "2027-01-08T00:00:00Z", section_preferences: { gallery: false, event: true }, owner_status: "ACTIVE",
    max_music_size_snapshot: 5000000 };
  assert.deepEqual(publicInvitation(row, now).hiddenSections, ["gallery"]);
  assert.equal(publicInvitation({ ...row, is_published: false }, now), null);
  assert.ok(publicInvitation({ ...row, is_published: false }, Date.parse("2027-01-09T00:00:00Z")), "expired links still resolve to redirect");
  for (const change of [{ deleted_at: "2027-01-02" }, { status: "REVOKED" }, { status: "PURGED" }, { status: "DRAFT" }, { user_id: null }]) {
    assert.equal(publicInvitation({ ...row, ...change }, now), null);
  }
  assert.equal(publicInvitation(row, now).passwordRequired, false);
});

test("customer links use the customer domain, never the admin app when it is known", () => {
  const admin = "https://admin.temuaku.test", site = "https://temuaku.test";
  assert.equal(customerOrigin({ APP_ORIGIN: admin, USER_APP_URL: site + "/" }), site);
  assert.equal(customerOrigin({ APP_ORIGIN: admin, USER_APP_URL: site, INVITATION_BASE_URL: " https://undangan.temuaku.test/x " }), "https://undangan.temuaku.test");
  assert.equal(customerOrigin({ APP_ORIGIN: admin, USER_APP_URL: "temuaku.test" }), admin);
  assert.equal(customerOrigin({}), "");
});
