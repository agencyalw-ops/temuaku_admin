import assert from "node:assert/strict";
import { test } from "node:test";
import { alice, bob, createDatabase, ensureProfile, one, purchase } from "./setup.mjs";

const rejects = (promise, pattern, code = "23514") => assert.rejects(promise, error => error.code === code && pattern.test(error.message));
const later = minutes => new Date(Date.now() + minutes * 60_000).toISOString();

test("§04 shared schema extensions for the customer backend", async t => {
  const db = await createDatabase();
  t.after(() => db.close());
  const { orderId, invitationId } = await purchase(db, alice);

  await t.test("fulfilment creates one draft without a slug, logged once", async () => {
    const row = await one(db, "SELECT slug, revision, status FROM public.invitations WHERE id=$1", [invitationId]);
    assert.deepEqual(row, { slug: null, revision: 0, status: "DRAFT" });
    const events = (await db.query("SELECT event_type, order_id FROM public.entitlement_events WHERE invitation_id=$1", [invitationId])).rows;
    assert.deepEqual(events, [{ event_type: "FULFILLED", order_id: orderId }]);
    await assert.rejects(db.query("INSERT INTO public.entitlement_events (invitation_id, order_id, event_type) VALUES ($1,$2,'FULFILLED')",
      [invitationId, orderId]), error => error.code === "23505");
    await rejects(db.query("DELETE FROM public.entitlement_events WHERE invitation_id=$1", [invitationId]), /append-only/);
  });

  await t.test("revision rises on every update and cannot be set; slug is permanent once reserved", async () => {
    await db.query("UPDATE public.invitations SET personalization='{\"a\":1}', revision=99 WHERE id=$1", [invitationId]);
    assert.equal((await one(db, "SELECT revision FROM public.invitations WHERE id=$1", [invitationId])).revision, 1);
    await db.query("UPDATE public.invitations SET slug='alice-bob' WHERE id=$1", [invitationId]);
    await rejects(db.query("UPDATE public.invitations SET slug='other' WHERE id=$1", [invitationId]), /permanent/);
    await rejects(db.query("UPDATE public.invitations SET slug=NULL WHERE id=$1", [invitationId]), /permanent/);
    const second = await purchase(db, bob);
    await assert.rejects(db.query("UPDATE public.invitations SET slug='alice-bob' WHERE id=$1", [second.invitationId]), error => error.code === "23505");
  });

  await t.test("lifecycle changes are logged from any path", async () => {
    await db.query("SELECT public.publish_invitation($1,$2)", [invitationId, alice]);
    await db.query("SELECT public.unpublish_invitation($1,$2)", [invitationId, alice]);
    await db.query("UPDATE public.invitations SET deleted_at=clock_timestamp(), purge_at=clock_timestamp() + interval '30 days' WHERE id=$1", [invitationId]);
    await db.query("UPDATE public.invitations SET deleted_at=NULL, purge_at=NULL WHERE id=$1", [invitationId]);
    const { rows } = await db.query("SELECT event_type FROM public.entitlement_events WHERE invitation_id=$1 ORDER BY occurred_at, event_type", [invitationId]);
    assert.deepEqual(rows.map(row => row.event_type), ["FULFILLED", "FIRST_PUBLISHED", "UNPUBLISHED", "TRASHED", "RESTORED"]);
  });

  await t.test("payment attempts: one open attempt per order, safe references", async () => {
    const { orderId: pending } = await (async () => {
      await ensureProfile(db, bob);
      const { id: bundle } = await one(db, "SELECT id FROM public.bundles WHERE slug='basic'");
      const { version_id } = await one(db, "SELECT version_id FROM public.featured_catalog ORDER BY position LIMIT 1");
      return { orderId: (await one(db, "SELECT public.create_order($1,'PURCHASE','TST-PENDING',$2,$3) AS id", [bob, version_id, bundle])).id };
    })();
    const attempt = (number, status = "OPEN") => db.query(
      "INSERT INTO public.payment_attempts (order_id, attempt_number, attempt_ref, status, amount_idr, expires_at) VALUES ($1,$2,$3,$4,99000,$5)",
      [pending, number, "TST-PENDING-" + number, status, later(60)]);
    await attempt(1);
    await assert.rejects(attempt(2), error => error.code === "23505");
    await db.query("UPDATE public.payment_attempts SET status='EXPIRED' WHERE order_id=$1", [pending]);
    await attempt(2);
    await rejects(db.query("INSERT INTO public.payment_attempts (order_id, attempt_number, attempt_ref, amount_idr, expires_at) VALUES ($1,3,'bad ref',1,$2)",
      [pending, later(5)]), /payment_attempts_ref_check/);
    await db.query("INSERT INTO public.payment_events (event_key, payload_redacted) VALUES ('tx-1:settlement:200', '{}')");
    await assert.rejects(db.query("INSERT INTO public.payment_events (event_key, payload_redacted) VALUES ('tx-1:settlement:200', '{}')"),
      error => error.code === "23505");
  });

  await t.test("idempotency keys are scoped per actor and operation", async () => {
    const hash = "a".repeat(64);
    const insert = (scope, key) => db.query(
      "INSERT INTO public.idempotency_keys (actor_scope, operation, key, request_hash, expires_at) VALUES ($1,'checkout',$2,$3,$4)",
      [scope, key, hash, later(60 * 24)]);
    await insert(alice, "checkout-key-1");
    await insert(bob, "checkout-key-1");
    await assert.rejects(insert(alice, "checkout-key-1"), error => error.code === "23505");
    await rejects(insert(alice, "short"), /idempotency_keys_key_check/);
  });

  await t.test("photo quota counts attached media and pending reservations, including concurrent ones", async () => {
    const { invitationId: target } = await purchase(db, alice);
    const reserve = (slot, extra = {}) => db.query(
      `INSERT INTO public.customer_media_uploads (id, invitation_id, user_id, slot_key, media_type, mime_type, declared_size, staging_key, object_key, replace_media_id, expires_at)
       VALUES ($1::uuid,$2,$3,$4,$5,$6,$7,'customer/' || $1::text || '/file',$8,$9,$10)`,
      [extra.id ?? crypto.randomUUID(), target, extra.user ?? alice, slot, extra.type ?? "PHOTO", extra.mime ?? "image/webp", extra.size ?? 1000,
        `${alice}/${target}/${extra.type === "MUSIC" ? "music" : "photos"}/${crypto.randomUUID()}`, extra.replace ?? null, extra.expires ?? later(30)]);
    await rejects(reserve("cover", { user: bob }), /invitation owner/);
    await db.query(`INSERT INTO public.invitation_media (invitation_id, bucket, object_key, media_type, section_key, mime_type, file_size)
      VALUES ($1,'invitation-media',$2,'PHOTO','cover','image/webp',1000)`, [target, `${alice}/${target}/photos/existing`]);
    const results = await Promise.allSettled([reserve("gallery[0]"), reserve("gallery[1]"), reserve("gallery[2]"), reserve("gallery[3]")]);
    assert.equal(results.filter(result => result.status === "fulfilled").length, 3);
    assert.match(results.find(result => result.status === "rejected").reason.message, /Photo limit of 4/);
    const { id: existing } = await one(db, "SELECT id FROM public.invitation_media WHERE invitation_id=$1", [target]);
    await reserve("cover", { replace: existing });
    await assert.rejects(reserve("cover", { replace: existing }), error => error.code === "23505");
    await db.query("UPDATE public.customer_media_uploads SET status='EXPIRED' WHERE invitation_id=$1 AND slot_key='gallery[0]'", [target]);
    await reserve("gallery[0]");
    await rejects(db.query("UPDATE public.customer_media_uploads SET status='PENDING' WHERE invitation_id=$1 AND status='EXPIRED'", [target]), /final/);
    await rejects(reserve("music", { type: "MUSIC", mime: "audio/mpeg", size: 6_000_000 }), /Music is limited/);
    await reserve("music", { type: "MUSIC", mime: "audio/mpeg", size: 4_000_000 });
    await rejects(reserve("music", { type: "MUSIC", mime: "audio/mpeg", size: 1000 }), /Music is limited/);
  });

  await t.test("new tables deny client roles", async () => {
    const { rows } = await db.query(`SELECT c.relname, c.relrowsecurity,
        has_table_privilege('anon', c.oid, 'SELECT') OR has_table_privilege('authenticated', c.oid, 'SELECT,INSERT,UPDATE,DELETE') AS exposed
      FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='public' AND c.relname = ANY($1) ORDER BY c.relname`,
      [["account_deletion_requests", "customer_media_uploads", "entitlement_events", "idempotency_keys", "payment_attempts", "payment_events"]]);
    assert.equal(rows.length, 6);
    for (const row of rows) assert.deepEqual([row.relrowsecurity, row.exposed], [true, false], row.relname);
  });
});
