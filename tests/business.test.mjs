import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { PGlite } from "@electric-sql/pglite";
import { seedDatabase } from "../prisma/seed-data.mjs";
import { createStorageCleanup } from "../src/lib/server/storage/cleanup.mjs";

const admin = "11111111-1111-4111-8111-111111111111";
const customer = "22222222-2222-4222-8222-222222222222";
const other = "33333333-3333-4333-8333-333333333333";
const migrations = [
  "shadow-auth.sql",
  "migrations/20261204000000_admin_foundation/migration.sql",
  "migrations/20261204010000_storage_lifecycle/migration.sql",
  "migrations/20261204020000_template_engine_digests/migration.sql",
  "migrations/20261205000000_admin_editor_state/migration.sql",
  "migrations/20261206000000_business_operations/migration.sql",
  "migrations/20261207000000_business_policies/migration.sql",
  "migrations/20261208000000_voucher_checkout/migration.sql",
  "migrations/20261209000000_admin_operations/migration.sql",
  "migrations/20261210000000_security_hardening/migration.sql", "migrations/20261211000000_user_accounts/migration.sql", "migrations/20261212000000_user_backend_schema/migration.sql", "migrations/20261213000000_user_publication/migration.sql",
];
const day = 24 * 60 * 60 * 1000;
const at = (base, days) => new Date(Date.parse(base) + days * day).toISOString();
const rejects = (promise, pattern) => assert.rejects(promise, error => error.code === "23514" && pattern.test(error.message));

test("PRD 08 business schema on PostgreSQL", async t => {
  const db = new PGlite();
  t.after(() => db.close());
  for (const file of migrations) await db.exec(await readFile(new URL("../prisma/" + file, import.meta.url), "utf8"));
  for (const [id, role, email] of [[admin, "SUPER_ADMIN", "admin@example.test"], [customer, "USER", "a@example.test"], [other, "USER", "b@example.test"]]) {
    await db.query("INSERT INTO auth.users (id, email) VALUES ($1, $2)", [id, email]);
    await db.query("INSERT INTO public.profiles (id, full_name, email, role) VALUES ($1, 'Uji', $2, $3)", [id, email, role]);
  }
  await seedDatabase(db, { basic: { price: "99000", activationWindow: 10, maxMusicSize: "5000" }, demoActorId: admin });
  await db.query("UPDATE public.bundles SET extension_enabled = true, extension_price = 29000 WHERE slug = 'basic'");

  const one = async (sql, params) => (await db.query(sql, params)).rows[0];
  const { id: bundle } = await one("SELECT id FROM public.bundles WHERE slug = 'basic'");
  const catalog = (await db.query("SELECT id, version_id FROM public.featured_catalog ORDER BY position")).rows;
  const version = catalog[0].version_id;
  const order = (reference, extra = {}) => one(
    "SELECT public.create_order($1, $2, $3, $4, $5, $6) AS id",
    [extra.customer ?? customer, extra.kind ?? "PURCHASE", reference, extra.version ?? version, bundle, extra.invitation ?? null],
  ).then(row => row.id);
  const confirm = (id, reference, amount, paidAt = new Date().toISOString()) =>
    one("SELECT * FROM public.confirm_order_payment($1, $2, 'bank_transfer', 'settlement', $3, $4)", [id, reference, amount, paidAt]);

  let purchase;
  let invitation;
  const paidAt = "2026-12-01T00:00:00.000Z";

  await t.test("creates orders with immutable snapshots", async () => {
    purchase = await order("TMK-0001");
    const row = await one("SELECT * FROM public.orders WHERE id = $1", [purchase]);
    assert.equal(row.status, "PENDING");
    assert.equal(String(row.amount_idr), "99000");
    assert.equal(row.duration_snapshot, 7);
    assert.equal(row.activation_window_snapshot, 10);
    assert.equal(row.max_photos_snapshot, 4);
    assert.equal(row.bundle_name_snapshot, "Basic");
    await assert.rejects(order("TMK-0001"), error => error.code === "23505");
    await rejects(db.query("UPDATE public.orders SET price_snapshot = 1 WHERE id = $1", [purchase]), /immutable/);
    await rejects(db.query("DELETE FROM public.orders WHERE id = $1", [purchase]), /cannot be deleted/);
    await db.query("UPDATE public.bundles SET price = 150000, duration_days = 30 WHERE id = $1", [bundle]);
    const unchanged = await one("SELECT amount_idr::text, duration_snapshot FROM public.orders WHERE id = $1", [purchase]);
    assert.deepEqual(unchanged, { amount_idr: "99000", duration_snapshot: 7 });
    await db.query("UPDATE public.bundles SET price = 99000, duration_days = 7 WHERE id = $1", [bundle]);
    const draft = await one("SELECT v.id FROM public.template_versions v JOIN public.templates t ON t.id = v.template_id WHERE t.status = 'DRAFT' LIMIT 1");
    await rejects(order("TMK-DRAFT", { version: draft.id }), /not on sale/);
  });

  await t.test("duplicate webhook creates exactly one entitlement", async () => {
    await rejects(confirm(purchase, "MT-1", 1000, paidAt), /does not match/);
    const first = await confirm(purchase, "MT-1", 99000, paidAt);
    const again = await confirm(purchase, "MT-1", 99000, paidAt);
    assert.equal(first.replayed, false);
    assert.equal(again.replayed, true);
    assert.equal(again.invitation_id, first.invitation_id);
    await assert.rejects(confirm(purchase, "MT-OTHER", 99000), error => error.code === "23505");
    assert.equal((await one("SELECT count(*)::int AS n FROM public.invitations WHERE initial_order_id = $1", [purchase])).n, 1);
    assert.equal((await one("SELECT count(*)::int AS n FROM public.payments WHERE order_id = $1", [purchase])).n, 1);
    invitation = first.invitation_id;
    const created = await one("SELECT * FROM public.invitations WHERE id = $1", [invitation]);
    assert.equal(created.status, "DRAFT");
    assert.equal(created.activation_deadline.toISOString(), at(paidAt, 10));
    await assert.rejects(db.query(
      "INSERT INTO public.invitations (user_id, initial_order_id, template_version_id, slug, activation_deadline) VALUES ($1, $2, $3, 'dup', now())",
      [customer, purchase, version],
    ), error => error.code === "23505");
  });

  await t.test("first publish starts the clock once; unpublish and republish never reset it", async () => {
    const firstPublish = "2026-12-02T00:00:00.000Z";
    await assert.rejects(one("SELECT public.publish_invitation($1, $2, $3)", [invitation, other, firstPublish]), error => error.code === "P0002");
    const expiry = (await one("SELECT public.publish_invitation($1, $2, $3) AS e", [invitation, customer, firstPublish])).e;
    assert.equal(expiry.toISOString(), at(firstPublish, 7));
    await db.query("SELECT public.unpublish_invitation($1, $2)", [invitation, customer]);
    await db.query("SELECT public.publish_invitation($1, $2, $3)", [invitation, customer, "2026-12-05T00:00:00.000Z"]);
    const row = await one("SELECT * FROM public.invitations WHERE id = $1", [invitation]);
    assert.equal(row.first_published_at.toISOString(), firstPublish);
    assert.equal(row.expired_at.toISOString(), at(firstPublish, 7));
    await rejects(db.query("UPDATE public.invitations SET first_published_at = now() WHERE id = $1", [invitation]), /immutable/);
    await rejects(db.query("UPDATE public.invitations SET expired_at = expired_at - interval '1 day' WHERE id = $1", [invitation]), /forward/);
  });

  await t.test("four customer photos are enforced across sections", async () => {
    const prefix = customer + "/" + invitation + "/photos/";
    for (const [index, section] of ["cover", "gallery", "gallery", "story"].entries()) {
      await db.query(
        "INSERT INTO public.invitation_media (invitation_id, bucket, object_key, media_type, section_key, mime_type, file_size) VALUES ($1, 'invitation-media', $2, 'PHOTO', $3, 'image/webp', 10)",
        [invitation, prefix + index, section],
      );
    }
    await rejects(db.query(
      "INSERT INTO public.invitation_media (invitation_id, bucket, object_key, media_type, section_key, mime_type, file_size) VALUES ($1, 'invitation-media', $2, 'PHOTO', 'closing', 'image/webp', 10)",
      [invitation, prefix + "5"],
    ), /Photo limit of 4/);
    await rejects(db.query(
      "INSERT INTO public.invitation_media (invitation_id, bucket, object_key, media_type, mime_type, file_size) VALUES ($1, 'invitation-media', $2, 'PHOTO', 'image/webp', 10)",
      [invitation, other + "/" + invitation + "/photos/x"],
    ), /owner/);
    await rejects(db.query(
      "INSERT INTO public.invitation_media (invitation_id, bucket, object_key, media_type, mime_type, file_size) VALUES ($1, 'invitation-media', $2, 'MUSIC', 'audio/mpeg', 9000)",
      [invitation, customer + "/" + invitation + "/music/big"],
    ), /Music/);
  });

  await t.test("extensions add time once from max(now, expired_at) and need a paid order", async () => {
    const extension = await order("TMK-EXT-1", { kind: "EXTENSION", invitation });
    assert.equal((await one("SELECT amount_idr::text FROM public.orders WHERE id = $1", [extension])).amount_idr, "29000");
    const before = (await one("SELECT expired_at FROM public.invitations WHERE id = $1", [invitation])).expired_at.toISOString();
    const early = "2026-12-03T00:00:00.000Z";
    const result = await confirm(extension, "MT-EXT-1", 29000, early);
    assert.equal(result.extension_applied, true);
    const extended = (await one("SELECT expired_at FROM public.invitations WHERE id = $1", [invitation])).expired_at.toISOString();
    assert.equal(extended, at(before, 7));
    assert.equal((await confirm(extension, "MT-EXT-1", 29000, early)).replayed, true);
    assert.equal((await one("SELECT expired_at FROM public.invitations WHERE id = $1", [invitation])).expired_at.toISOString(), extended);
    await rejects(one("SELECT public.apply_invitation_extension($1, $2, NULL)", [purchase, admin]), /reason/);
    await rejects(one("SELECT public.apply_invitation_extension($1, $2, 'gratis')", [purchase, admin]), /paid extension/);
    await assert.rejects(one("SELECT public.apply_invitation_extension($1, $2, 'x')", [extension, customer]), error => error.code === "42501");
  });

  await t.test("expired access is denied, purge rechecks retention, and a valid extension wins", async () => {
    const expiry = (await one("SELECT expired_at FROM public.invitations WHERE id = $1", [invitation])).expired_at.toISOString();
    assert.equal((await one("SELECT public.expire_invitations($1) AS n", [at(expiry, -1)])).n, 0);
    assert.equal((await one("SELECT public.expire_invitations($1) AS n", [expiry])).n, 1);
    const expired = await one("SELECT status, is_published, purge_at FROM public.invitations WHERE id = $1", [invitation]);
    assert.deepEqual([expired.status, expired.is_published, expired.purge_at.toISOString()], ["EXPIRED", false, at(expiry, 30)]);
    await rejects(one("SELECT public.publish_invitation($1, $2, $3)", [invitation, customer, at(expiry, 1)]), /cannot be published/);
    assert.equal((await one("SELECT public.purge_invitation($1, $2) AS done", [invitation, at(expiry, 29)])).done, false);

    const renewal = await order("TMK-EXT-2", { kind: "EXTENSION", invitation });
    const renewedAt = at(expiry, 10);
    await confirm(renewal, "MT-EXT-2", 29000, renewedAt);
    const renewed = await one("SELECT status, expired_at, purge_at FROM public.invitations WHERE id = $1", [invitation]);
    assert.equal(renewed.status, "ACTIVE");
    assert.equal(renewed.expired_at.toISOString(), at(renewedAt, 7));
    assert.equal(renewed.purge_at, null);
    assert.equal((await one("SELECT public.purge_invitation($1, $2) AS done", [invitation, at(expiry, 31)])).done, false);

    const finalExpiry = renewed.expired_at.toISOString();
    await db.query("SELECT public.expire_invitations($1)", [finalExpiry]);
    assert.equal((await one("SELECT public.purge_invitation($1, $2) AS done", [invitation, at(finalExpiry, 30)])).done, true);
    const purged = await one("SELECT status, personalization FROM public.invitations WHERE id = $1", [invitation]);
    assert.deepEqual([purged.status, purged.personalization], ["PURGED", {}]);
    assert.equal((await one("SELECT count(*)::int AS n FROM public.invitation_media WHERE invitation_id = $1", [invitation])).n, 0);
    assert.equal((await one("SELECT count(*)::int AS n FROM public.storage_jobs WHERE job_type = 'DELETE_INVITATION_MEDIA'")).n, 4);
    assert.equal((await one("SELECT count(*)::int AS n FROM public.orders WHERE id = $1", [purchase])).n, 1);
    await rejects(order("TMK-EXT-3", { kind: "EXTENSION", invitation }), /published, non-trashed/);
  });

  await t.test("removed templates block extension orders", async () => {
    // An eighth published template outside The Collection, so it can be removed from the catalog.
    const { category_id: category } = await one("SELECT category_id FROM public.templates LIMIT 1");
    const fixture = await one("SELECT * FROM public.create_template_draft($1, $2, 'Lepas', 'lepas', 'Uji')", [admin, category]);
    await db.query(`INSERT INTO public.template_images (template_version_id, slot, name, bucket, object_key, mime_type, file_size, width, height, checksum)
      VALUES ($1, 1, 'Uji', 'template-images', $2, 'image/webp', 1, 1, 1, 'fixture')`, [fixture.version_id, "fixture/" + fixture.version_id + ".webp"]);
    await db.query(`UPDATE public.template_versions SET status = 'VALIDATING', thumbnail_slot = 1, css_key = 'f.css', manifest_key = 'f.json',
      manifest = '{}', checksum = 'fixture' WHERE id = $1`, [fixture.version_id]);
    await db.query("UPDATE public.template_versions SET status = 'READY' WHERE id = $1", [fixture.version_id]);
    await db.query("UPDATE public.template_versions SET status = 'PUBLISHED', published_at = now() WHERE id = $1", [fixture.version_id]);
    await db.query("UPDATE public.templates SET status = 'PUBLISHED', current_version_id = $2, published_at = now() WHERE id = $1",
      [fixture.template_id, fixture.version_id]);
    await db.query("INSERT INTO public.template_bundles (template_id, bundle_id) VALUES ($1, $2)", [fixture.template_id, bundle]);

    const buy = await order("TMK-0002", { version: fixture.version_id });
    const { invitation_id: target } = await confirm(buy, "MT-2", 99000);
    await db.query("SELECT public.publish_invitation($1, $2)", [target, customer]);
    const allowed = await order("TMK-EXT-OK", { kind: "EXTENSION", invitation: target, version: fixture.version_id });
    await db.query("UPDATE public.templates SET status = 'REMOVED', removed_at = now() WHERE id = $1", [fixture.template_id]);
    await rejects(order("TMK-EXT-R", { kind: "EXTENSION", invitation: target, version: fixture.version_id }), /removed/);
    // An extension paid before removal is recorded but not applied; it waits for manual review.
    const paid = await confirm(allowed, "MT-EXT-OK", 29000);
    assert.equal(paid.extension_applied, false);
    assert.equal((await one("SELECT status FROM public.orders WHERE id = $1", [allowed])).status, "PAID");
    assert.equal((await one("SELECT count(*)::int AS n FROM public.invitation_extensions WHERE order_id = $1", [allowed])).n, 0);
  });

  let revokedInvitation;
  await t.test("refunds are floored to Rp1.000, single, race-safe with publish, and revoke the entitlement", async () => {
    const buy = await order("TMK-0003", { version: catalog[2].version_id });
    const { invitation_id: target } = await confirm(buy, "MT-3", 99000);
    revokedInvitation = target;
    assert.equal(String((await one("SELECT public.refund_eligible_amount($1) AS a", [buy])).a), "79000");
    await rejects(db.query("INSERT INTO public.refunds (order_id, requested_amount, reason, requested_by) VALUES ($1, 79201, 'Batal', $2)", [buy, customer]), /80 percent/);
    await assert.rejects(one("SELECT public.request_refund($1, $2, 'Batal')", [buy, other]), error => error.code === "P0002");
    await rejects(one("SELECT public.request_refund($1, $2, ' ')", [buy, customer]), /reason/);
    const { id: refund } = await one("SELECT public.request_refund($1, $2, 'Batal') AS id", [buy, customer]);
    assert.equal(String((await one("SELECT requested_amount FROM public.refunds WHERE id = $1", [refund])).requested_amount), "79000");
    await assert.rejects(one("SELECT public.request_refund($1, $2, 'Lagi')", [buy, customer]), error => error.code === "23505");
    await rejects(one("SELECT public.publish_invitation($1, $2)", [target, customer]), /refund is in progress/);
    await rejects(one("SELECT public.review_refund($1, $2, true, 79000, ' ')", [admin, refund]), /reason/);
    assert.equal((await one("SELECT public.review_refund($1, $2, true, 79000, 'Sebelum publikasi') AS s", [admin, refund])).s, "APPROVED");
    await rejects(one("SELECT public.review_refund($1, $2, false, NULL, 'Ulang')", [admin, refund]), /already reviewed/);
    await rejects(one("SELECT public.complete_refund($1, 'RF-1')", [refund]), /not being processed/);
    await db.query("UPDATE public.refunds SET status = 'PROCESSING' WHERE id = $1", [refund]);
    assert.equal((await one("SELECT public.complete_refund($1, 'RF-1') AS done", [refund])).done, true);
    assert.equal((await one("SELECT public.complete_refund($1, 'RF-1') AS done", [refund])).done, false);
    const states = await one(`SELECT o.status AS o, p.status AS p, i.status AS i FROM public.orders o
      JOIN public.payments p ON p.order_id = o.id JOIN public.invitations i ON i.initial_order_id = o.id WHERE o.id = $1`, [buy]);
    assert.deepEqual(states, { o: "REFUNDED", p: "REFUNDED", i: "REVOKED" });
    assert.equal((await confirm(buy, "MT-3", 99000)).replayed, true);
    assert.equal((await one("SELECT count(*)::int AS n FROM public.audit_logs WHERE action = 'APPROVE_REFUND'")).n, 1);

    const published = await order("TMK-0004", { version: catalog[3].version_id });
    const { invitation_id: live } = await confirm(published, "MT-4", 99000);
    await db.query("SELECT public.publish_invitation($1, $2)", [live, customer]);
    assert.equal(String((await one("SELECT public.refund_eligible_amount($1) AS a", [published])).a), "0");
    await rejects(one("SELECT public.request_refund($1, $2, 'Setelah publikasi')", [published, customer]), /not eligible/);
    await rejects(db.query("INSERT INTO public.refunds (order_id, requested_amount, reason) VALUES ($1, 1000, 'Paksa')", [published]), /after the invitation is published/);
    const renewal = await order("TMK-EXT-4", { kind: "EXTENSION", invitation: live, version: catalog[3].version_id });
    await confirm(renewal, "MT-EXT-4", 29000);
    await rejects(db.query("INSERT INTO public.refunds (order_id, requested_amount, reason) VALUES ($1, 1000, 'Perpanjangan')", [renewal]), /non-refundable/);
    const { id: premium } = await one(`INSERT INTO public.bundles (name, slug, description, price, duration_days, activation_window_days, max_photos,
      max_music_size, features, extension_enabled, extension_price) VALUES ('Premium', 'premium', 'Uji', 199000, 30, 10, 10, 0, '{}', true, 49000) RETURNING id`);
    await rejects(one("SELECT public.create_order($1, 'EXTENSION', 'TMK-EXT-P', $2, $3, $4)", [customer, catalog[3].version_id, premium, live]), /original bundle/);

    await db.query("INSERT INTO public.platform_settings (key, value, updated_by) VALUES ('refund.rounding_unit', '100', $1)", [admin]);
    const pending = await order("TMK-0006", { version: catalog[5].version_id });
    await confirm(pending, "MT-6", 99000);
    assert.equal(String((await one("SELECT public.refund_eligible_amount($1) AS a", [pending])).a), "79200");
    await db.query("UPDATE public.platform_settings SET value = '500' WHERE key = 'refund.rounding_unit'");
    await assert.rejects(one("SELECT public.refund_eligible_amount($1) AS a", [pending]), error => error.code === "22023");
    await db.query("DELETE FROM public.platform_settings WHERE key = 'refund.rounding_unit'");
  });

  await t.test("refunded invitations keep a dispute grace period before purge", async () => {
    const { revoked_at: revokedAt, purge_at: purgeAt } = await one("SELECT revoked_at, purge_at FROM public.invitations WHERE id = $1", [revokedInvitation]);
    const revoked = revokedAt.toISOString();
    assert.equal(purgeAt.toISOString(), at(revoked, 14));
    assert.equal((await one("SELECT public.purge_invitation($1, $2) AS done", [revokedInvitation, at(revoked, 13)])).done, false);
    await db.query("INSERT INTO public.platform_settings (key, value, updated_by) VALUES ('invitation.revoked_grace_days', '7', $1)", [admin]);
    assert.equal((await one("SELECT public.purge_invitation($1, $2) AS done", [revokedInvitation, at(revoked, 6)])).done, false);
    assert.equal((await one("SELECT public.purge_invitation($1, $2) AS done", [revokedInvitation, at(revoked, 7)])).done, true);
    await db.query("UPDATE public.platform_settings SET value = '3' WHERE key = 'invitation.revoked_grace_days'");
    await assert.rejects(one("SELECT public.purge_invitation($1) AS done", [revokedInvitation]), error => error.code === "22023");
    await db.query("DELETE FROM public.platform_settings WHERE key = 'invitation.revoked_grace_days'");
  });

  await t.test("activation deadline expires the invitation, keeps the order paid, and admins can reopen it", async () => {
    const paid = "2027-01-01T00:00:00.000Z";
    const buy = await order("TMK-0007", { version: catalog[6].version_id });
    const { invitation_id: target } = await confirm(buy, "MT-7", 99000, paid);
    const deadline = at(paid, 10);
    await rejects(one("SELECT public.publish_invitation($1, $2, $3)", [target, customer, deadline]), /Activation deadline has passed/);
    assert.ok((await one("SELECT public.expire_activation_deadlines($1) AS n", [deadline])).n >= 1);
    const lapsed = await one(`SELECT i.status, i.purge_at, o.status AS order_status FROM public.invitations i
      JOIN public.orders o ON o.id = i.initial_order_id WHERE i.id = $1`, [target]);
    assert.deepEqual([lapsed.status, lapsed.order_status, lapsed.purge_at.toISOString()], ["EXPIRED", "PAID", at(deadline, 30)]);
    await rejects(one("SELECT public.publish_invitation($1, $2, $3)", [target, customer, at(paid, 11)]), /cannot be published/);
    await rejects(one("SELECT public.extend_activation_deadline($1, $2, $3, ' ', $4)", [admin, target, at(paid, 20), at(paid, 11)]), /reason/);
    await assert.rejects(one("SELECT public.extend_activation_deadline($1, $2, $3, 'x', $4)", [customer, target, at(paid, 20), at(paid, 11)]), error => error.code === "42501");
    await rejects(one("SELECT public.extend_activation_deadline($1, $2, $3, 'Kendala', $4)", [admin, target, at(paid, 5), at(paid, 11)]), /later/);
    await db.query("SELECT public.extend_activation_deadline($1, $2, $3, 'Pelanggan sakit', $4)", [admin, target, at(paid, 20), at(paid, 11)]);
    const reopened = await one("SELECT status, activation_deadline, purge_at FROM public.invitations WHERE id = $1", [target]);
    assert.deepEqual([reopened.status, reopened.activation_deadline.toISOString(), reopened.purge_at], ["DRAFT", at(paid, 20), null]);
    assert.equal((await one("SELECT count(*)::int AS n FROM public.audit_logs WHERE action = 'EXTEND_ACTIVATION_DEADLINE' AND resource_id = $1", [target])).n, 1);
    const expiry = (await one("SELECT public.publish_invitation($1, $2, $3) AS e", [target, customer, at(paid, 12)])).e;
    assert.equal(expiry.toISOString(), at(paid, 19));
    await rejects(one("SELECT public.extend_activation_deadline($1, $2, $3, 'Lagi', $4)", [admin, target, at(paid, 40), at(paid, 13)]), /Only unpublished/);
    await rejects(db.query("UPDATE public.invitations SET activation_deadline = activation_deadline + interval '1 day' WHERE id = $1", [target]), /before the first publication/);

    const idle = await order("TMK-0008", { version: catalog[6].version_id });
    const { invitation_id: forgotten } = await confirm(idle, "MT-8", 99000, paid);
    await db.query("SELECT public.expire_activation_deadlines($1)", [deadline]);
    assert.equal((await one("SELECT public.purge_invitation($1, $2) AS done", [forgotten, at(deadline, 29)])).done, false);
    assert.equal((await one("SELECT public.purge_invitation($1, $2) AS done", [forgotten, at(deadline, 30)])).done, true);
    assert.equal((await one("SELECT status FROM public.orders WHERE id = $1", [idle])).status, "PAID");
  });


  await t.test("vouchers prevent duplicate order redemption and enforce limits", async () => {
    const { id: voucher } = await one(`INSERT INTO public.vouchers (code, discount_type, value, valid_from, valid_until, usage_limit, per_user_limit)
      VALUES ('HEMAT10', 'PERCENT', 10, now() - interval '1 day', now() + interval '1 day', 1, 1) RETURNING id`);
    await rejects(db.query(`INSERT INTO public.vouchers (code, discount_type, value, valid_from, valid_until) VALUES ('BAD', 'PERCENT', 150, now(), now() + interval '1 day')`), /vouchers_value_check/);
    const first = await order("TMK-V1", { customer: other, version: catalog[4].version_id });
    await rejects(db.query("INSERT INTO public.voucher_redemptions (voucher_id, user_id, order_id, amount) VALUES ($1, $2, $3, 9900)", [voucher, other, first]), /match its order/);
    const discounted = await one(`INSERT INTO public.orders (merchant_order_ref, user_id, order_type, template_version_id, bundle_id, price_snapshot, discount_idr, amount_idr,
        duration_snapshot, activation_window_snapshot, max_photos_snapshot, max_music_size_snapshot, template_name_snapshot, bundle_name_snapshot)
      VALUES ('TMK-V2', $1, 'PURCHASE', $2, $3, 99000, 9900, 89100, 7, 10, 4, 0, 'Uji', 'Basic') RETURNING id`, [other, catalog[4].version_id, bundle]);
    await db.query("INSERT INTO public.voucher_redemptions (voucher_id, user_id, order_id, amount) VALUES ($1, $2, $3, 9900)", [voucher, other, discounted.id]);
    await assert.rejects(db.query("INSERT INTO public.voucher_redemptions (voucher_id, user_id, order_id, amount) VALUES ($1, $2, $3, 9900)", [voucher, other, discounted.id]),
      error => error.code === "23505" || /limit/.test(error.message));
    const second = await one(`INSERT INTO public.orders (merchant_order_ref, user_id, order_type, template_version_id, bundle_id, price_snapshot, discount_idr, amount_idr,
        duration_snapshot, activation_window_snapshot, max_photos_snapshot, max_music_size_snapshot, template_name_snapshot, bundle_name_snapshot)
      VALUES ('TMK-V3', $1, 'PURCHASE', $2, $3, 99000, 9900, 89100, 7, 10, 4, 0, 'Uji', 'Basic') RETURNING id`, [customer, catalog[4].version_id, bundle]);
    await rejects(db.query("INSERT INTO public.voucher_redemptions (voucher_id, user_id, order_id, amount) VALUES ($1, $2, $3, 9900)", [voucher, customer, second.id]), /usage limit/);
  });

  await t.test("admin vouchers such as NATAL34 discount checkout atomically and respect quota", async () => {
    const make = (code, rules = {}) => one(`INSERT INTO public.vouchers (code, description, discount_type, value, max_discount_idr, min_purchase_idr,
        valid_from, valid_until, usage_limit, per_user_limit, eligibility, status)
      VALUES ($1, $2, $3, $4, $5, $6, now() + $7::interval, now() + $8::interval, $9, 1, $10::jsonb, $11) RETURNING id`,
      [code, rules.description ?? "Uji", rules.type ?? "PERCENT", rules.value ?? 10, rules.cap ?? null, rules.minimum ?? 0,
        rules.from ?? "-1 day", rules.until ?? "30 days", rules.limit ?? null, JSON.stringify(rules.eligibility ?? {}), rules.status ?? "ACTIVE"]);
    const buy = (reference, code, extra = {}) => one("SELECT public.create_order($1, $2, $3, $4, $5, $6, $7) AS id",
      [extra.customer ?? customer, extra.kind ?? "PURCHASE", reference, extra.version ?? catalog[1].version_id, extra.bundle ?? bundle, extra.invitation ?? null, code])
      .then(row => row.id);
    const totals = id => one("SELECT price_snapshot::text AS price, discount_idr::text AS discount, amount_idr::text AS amount FROM public.orders WHERE id = $1", [id]);

    const { id: natal } = await make("NATAL34", { description: "Diskon Natal 34%", value: 34, limit: 2, eligibility: { orderTypes: ["PURCHASE"] } });
    const first = await buy("TMK-N1", " natal34 ");
    assert.deepEqual(await totals(first), { price: "99000", discount: "33660", amount: "65340" });
    assert.equal(String((await one("SELECT amount FROM public.voucher_redemptions WHERE order_id = $1 AND voucher_id = $2", [first, natal])).amount), "33660");
    await rejects(buy("TMK-N2", "NATAL34"), /already used by this customer/);
    assert.equal((await one("SELECT count(*)::int AS n FROM public.orders WHERE merchant_order_ref = 'TMK-N2'")).n, 0);
    const second = await buy("TMK-N3", "NATAL34", { customer: other });
    await rejects(buy("TMK-N4", "NATAL34", { customer: admin }), /usage limit reached/);
    await db.query("UPDATE public.orders SET status = 'CANCELLED' WHERE id = $1", [second]);
    await buy("TMK-N5", "NATAL34", { customer: admin });

    await confirm(first, "MT-N1", 65340);
    assert.equal(String((await one("SELECT public.refund_eligible_amount($1) AS a", [first])).a), "52000");

    const shown = await buy("TMK-N6", null);
    const { invitation_id: owned } = await confirm(shown, "MT-N6", 99000);
    await db.query("SELECT public.publish_invitation($1, $2)", [owned, customer]);
    await make("RENEW20", { value: 20, eligibility: { orderTypes: ["EXTENSION"] } });
    await rejects(buy("TMK-N7", "RENEW20"), /does not apply/);
    const renewal = await buy("TMK-N8", "RENEW20", { kind: "EXTENSION", invitation: owned });
    assert.deepEqual(await totals(renewal), { price: "29000", discount: "5800", amount: "23200" });

    await rejects(buy("TMK-E1", "TIDAKADA"), /not valid/);
    await make("NONAKTIF", { status: "INACTIVE" });
    await rejects(buy("TMK-E2", "NONAKTIF"), /not valid/);
    await make("BESOK", { from: "1 day" });
    await rejects(buy("TMK-E3", "BESOK"), /not active yet/);
    await make("KEMARIN", { from: "-2 days", until: "-1 day" });
    await rejects(buy("TMK-E4", "KEMARIN"), /expired/);
    await make("MINIMAL", { minimum: 150000 });
    await rejects(buy("TMK-E5", "MINIMAL"), /minimum purchase/);
    await make("PAKETLAIN", { eligibility: { bundleIds: [catalog[0].id] } });
    await rejects(buy("TMK-E6", "PAKETLAIN"), /does not apply/);
    const { template_id: chosen } = await one("SELECT template_id FROM public.template_versions WHERE id = $1", [catalog[1].version_id]);
    await make("TEMPLATEKU", { eligibility: { templateIds: [chosen], bundleIds: [bundle] } });
    assert.equal((await totals(await buy("TMK-E7", "TEMPLATEKU"))).discount, "9900");
    await make("GRATIS", { value: 100 });
    await rejects(buy("TMK-E8", "GRATIS"), /cannot make the order free/);
    await make("POTONG15", { type: "FIXED", value: 15000 });
    assert.deepEqual(await totals(await buy("TMK-E9", "POTONG15")), { price: "99000", discount: "15000", amount: "84000" });
    await make("SETENGAH", { value: 50, cap: 20000 });
    assert.equal((await totals(await buy("TMK-E10", "SETENGAH"))).discount, "20000");

    for (const eligibility of [{ foo: [] }, { orderTypes: [] }, { orderTypes: ["GIFT"] }, { bundleIds: "x" }]) {
      await rejects(make("SALAH" + Math.random().toString(36).slice(2, 6).toUpperCase(), { eligibility }), /vouchers_eligibility_check/);
    }
  });

  await t.test("scheduled jobs expire unpaid checkouts, release voucher quota, clean media, and share rate limits", async () => {
    await one(`INSERT INTO public.vouchers (code, discount_type, value, valid_from, valid_until, usage_limit)
      VALUES ('SEKALI', 'PERCENT', 10, now() - interval '1 day', now() + interval '30 days', 1) RETURNING id`);
    const held = (await one("SELECT public.create_order($1, 'PURCHASE', 'TMK-J1', $2, $3, NULL, 'SEKALI') AS id", [customer, catalog[2].version_id, bundle])).id;
    await db.query("INSERT INTO public.payments (order_id, method, gateway_status, status, amount_idr) VALUES ($1, 'qris', 'pending', 'PENDING', 89100)", [held]);
    await rejects(one("SELECT public.create_order($1, 'PURCHASE', 'TMK-J2', $2, $3, NULL, 'SEKALI') AS id", [other, catalog[2].version_id, bundle]), /usage limit/);
    const early = await one("SELECT public.run_business_jobs(now() + interval '23 hours') AS result");
    assert.equal(early.result.expiredOrders, 0);
    const edge = await one("SELECT public.run_business_jobs(now() + interval '1441 minutes') AS result");
    assert.equal(edge.result.expiredOrders, 0, "the 60-minute grace still accepts a payment at the end of the Snap window");
    const late = await one("SELECT public.run_business_jobs(now() + interval '1501 minutes') AS result");
    assert.ok(late.result.expiredOrders >= 1);
    assert.deepEqual(Object.keys(late.result).sort(), ["expiredActivations", "expiredInvitations", "expiredOrders", "purgedInvitations"]);
    assert.equal((await one("SELECT status FROM public.orders WHERE id = $1", [held])).status, "EXPIRED");
    assert.equal((await one("SELECT status FROM public.payments WHERE order_id = $1", [held])).status, "EXPIRED");
    await rejects(confirm(held, "MT-J1", 89100), /cannot be paid/);
    await one("SELECT public.create_order($1, 'PURCHASE', 'TMK-J3', $2, $3, NULL, 'SEKALI') AS id", [other, catalog[2].version_id, bundle]);
    await db.query("INSERT INTO public.platform_settings (key, value, updated_by) VALUES ('order.pending_ttl_minutes', '5', $1)", [admin]);
    await assert.rejects(one("SELECT public.expire_pending_orders()"), error => error.code === "22023");
    await db.query("DELETE FROM public.platform_settings WHERE key = 'order.pending_ttl_minutes'");

    const deleted = [];
    const worker = createStorageCleanup({ transact: work => db.transaction(work), limits: {},
      storage: { deleteObject: async (bucket, key) => { deleted.push(bucket + "/" + key); } } });
    await db.query(`INSERT INTO public.storage_jobs (job_type, bucket, object_key) VALUES
      ('DELETE_INVITATION_MEDIA', 'invitation-media', 'u1/i1/photo.jpg'), ('DELETE_INVITATION_MEDIA', 'template-files', 'u1/i1/x.html')`);
    while (await worker.cleanupInvitationMedia());
    const queued = (await db.query("SELECT bucket || '/' || object_key AS path FROM public.storage_jobs WHERE job_type = 'DELETE_INVITATION_MEDIA' AND bucket = 'invitation-media'")).rows;
    assert.ok(queued.length > 1, "purged invitations queue their media");
    assert.deepEqual(deleted.sort(), queued.map(row => row.path).sort());
    assert.ok(deleted.every(path => !path.startsWith("template-files/")));
    const jobs = (await db.query("SELECT bucket, status, last_error FROM public.storage_jobs WHERE job_type = 'DELETE_INVITATION_MEDIA'")).rows;
    assert.ok(jobs.filter(job => job.bucket === "invitation-media").every(job => job.status === "COMPLETED"));
    assert.deepEqual(jobs.filter(job => job.bucket !== "invitation-media").map(job => [job.status, job.last_error]), [["PENDING", "INVALID_CLEANUP_JOB"]]);

    const hits = [];
    for (let index = 0; index < 3; index++) hits.push((await one("SELECT public.admin_rate_hit('actor:mutation', 2, 60) AS ok")).ok);
    assert.deepEqual(hits, [true, true, false]);
    assert.equal((await one("SELECT public.admin_rate_hit('actor:read', 2, 60) AS ok")).ok, true);
  });

  await t.test("platform settings never hold credentials", async () => {
    await db.query("INSERT INTO public.platform_settings (key, value, updated_by) VALUES ('invitation.retention_days', '30', $1)", [admin]);
    for (const key of ["midtrans.server_key", "smtp.password", "supabase.secret", "api.token"]) {
      await rejects(db.query("INSERT INTO public.platform_settings (key, value, updated_by) VALUES ($1, '\"x\"', $2)", [key, admin]), /platform_settings_key_check/);
    }
  });
});
