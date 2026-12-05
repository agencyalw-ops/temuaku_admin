import assert from "node:assert/strict";
import { test } from "node:test";
import { createStorageCleanup } from "../../src/lib/server/storage/cleanup.mjs";
import { StorageError } from "../../src/lib/server/storage/objects.mjs";
import { createUserJobs, workerAuthorized } from "../../src/lib/server/user-api/jobs.mjs";
import { alice, attachMedia, createDatabase, one, purchase } from "./setup.mjs";

const day = 24 * 60 * 60 * 1000;

function fakeStorage() {
  const deleted = [];
  let failing = false;
  return {
    deleted,
    set failing(value) { failing = value; },
    async deleteObject(bucket, key) {
      if (failing) throw new StorageError("STORAGE_UNAVAILABLE", "down");
      deleted.push(bucket + "/" + key);
    },
  };
}

async function reserve(db, invitationId, { expiredMinutesAgo } = {}) {
  const id = crypto.randomUUID();
  await db.query(
    `INSERT INTO public.customer_media_uploads (id, invitation_id, user_id, slot_key, media_type, mime_type, declared_size, staging_key, object_key, expires_at)
     VALUES ($1,$2,$3,'photo_gallery','PHOTO','image/jpeg',100,$4,$5, clock_timestamp() + interval '30 minutes')`,
    [id, invitationId, alice, "customer/" + id + "/source", `${alice}/${invitationId}/photos/${crypto.randomUUID()}`],
  );
  if (expiredMinutesAgo !== undefined) {
    await db.query("UPDATE public.customer_media_uploads SET expires_at = clock_timestamp() - make_interval(mins => $2) WHERE id=$1", [id, expiredMinutesAgo]);
  }
  return id;
}

test("§16 scheduled maintenance jobs", async t => {
  const db = await createDatabase();
  t.after(() => db.close());
  const transact = work => db.transaction(work);
  const storage = fakeStorage();
  const quiet = { error() {} };
  const jobs = createUserJobs({ transact, storage, log: quiet,
    storageCleanup: createStorageCleanup({ transact, storage, limits: { maxFileBytes: 1000 } }) });
  const mine = await purchase(db, alice);
  const jobOf = key => one(db, "SELECT * FROM public.storage_jobs WHERE object_key=$1", [key]);

  await t.test("stale reservations expire (after a grace period) and free the quota", async () => {
    const stale = await reserve(db, mine.invitationId, { expiredMinutesAgo: 30 });
    const grace = await reserve(db, mine.invitationId, { expiredMinutesAgo: 2 });
    const live = await reserve(db, mine.invitationId);
    assert.equal(await jobs.expireUploads(), 1);
    const states = await db.query("SELECT id, status FROM public.customer_media_uploads WHERE id = ANY($1)", [[stale, grace, live]]);
    assert.deepEqual(Object.fromEntries(states.rows.map(row => [row.id, row.status])), { [stale]: "EXPIRED", [grace]: "PENDING", [live]: "PENDING" });
    assert.equal((await jobOf("customer/" + stale + "/source")).job_type, "DELETE_CUSTOMER_STAGE");
    assert.equal(await jobs.expireUploads(), 0, "idempotent");
  });

  await t.test("staging cleanup deletes only files no live reservation needs", async () => {
    const live = (await one(db, "SELECT staging_key FROM public.customer_media_uploads WHERE status='PENDING' AND expires_at > now()")).staging_key;
    await db.query("INSERT INTO public.storage_jobs (job_type, bucket, object_key) VALUES ('DELETE_CUSTOMER_STAGE','invitation-media',$1)", [live]);
    while (await jobs.cleanupCustomerStage());
    assert.equal(storage.deleted.length, 1);
    assert.match(storage.deleted[0], /^invitation-media\/customer\/.+\/source$/);
    const kept = await jobOf(live);
    assert.equal(kept.status, "PENDING");
    assert.ok(kept.next_attempt_at.getTime() > Date.now() + 10 * 60_000);
  });

  await t.test("failures retry with backoff; invalid jobs never touch other keys; expired leases are reclaimed", async () => {
    const key = "customer/" + crypto.randomUUID() + "/source";
    await db.query("INSERT INTO public.storage_jobs (job_type, bucket, object_key) VALUES ('DELETE_CUSTOMER_STAGE','invitation-media',$1)", [key]);
    storage.failing = true;
    assert.equal(await jobs.cleanupCustomerStage(), true);
    storage.failing = false;
    let job = await jobOf(key);
    assert.deepEqual([job.status, job.retry_count, job.last_error], ["PENDING", 1, "STORAGE_UNAVAILABLE"]);
    // Simulate a worker that crashed while holding the lease.
    await db.query("UPDATE public.storage_jobs SET status='RUNNING', next_attempt_at=now() - interval '1 minute' WHERE id=$1", [job.id]);
    assert.equal(await jobs.cleanupCustomerStage(), true);
    job = await jobOf(key);
    assert.equal(job.status, "COMPLETED");

    const outside = `${alice}/${mine.invitationId}/photos/${crypto.randomUUID()}`;
    await db.query("INSERT INTO public.storage_jobs (job_type, bucket, object_key) VALUES ('DELETE_CUSTOMER_STAGE','invitation-media',$1)", [outside]);
    const before = storage.deleted.length;
    await jobs.cleanupCustomerStage();
    assert.equal(storage.deleted.length, before);
    assert.equal((await jobOf(outside)).last_error, "INVALID_CLEANUP_JOB");
  });

  await t.test("runAll executes every step, keeps going after failures, and reports metrics", async () => {
    const old = await purchase(db, alice, { paidAt: new Date(Date.now() - 30 * day).toISOString() });
    await db.query("SELECT public.publish_invitation($1,$2,$3,'lama')", [old.invitationId, alice, new Date(Date.now() - 29 * day).toISOString()]);
    const media = await attachMedia(db, { invitationId: mine.invitationId, userId: alice, slot: "cover_photo" });
    const removed = await one(db, "DELETE FROM public.invitation_media WHERE id=$1 RETURNING object_key", [media]);
    await db.query("INSERT INTO public.storage_jobs (job_type, bucket, object_key) VALUES ('DELETE_INVITATION_MEDIA','invitation-media',$1)", [removed.object_key]);
    const failing = createUserJobs({ transact, storage, log: quiet, payments: { reconcileOpenAttempts: async () => { throw new Error("down"); } },
      storageCleanup: createStorageCleanup({ transact, storage, limits: { maxFileBytes: 1000 } }) });
    const report = await failing.runAll();
    assert.equal(report.steps.business.expiredInvitations, 1);
    assert.equal(report.errors.payments, "FAILED");
    assert.equal(report.steps.media, 1);
    assert.ok(storage.deleted.includes("invitation-media/" + removed.object_key));
    assert.equal((await one(db, "SELECT status FROM public.invitations WHERE id=$1", [old.invitationId])).status, "EXPIRED");
    assert.ok(report.metrics.storage && Array.isArray(report.alerts));
    const second = await failing.runAll();
    assert.deepEqual([second.steps.business.expiredInvitations, second.steps.media], [0, 0], "idempotent");
  });

  await t.test("an exhausted time budget skips the remaining steps", async () => {
    let clock = 0;
    const slow = createUserJobs({ transact, storage, log: quiet, now: () => (clock += 30_000) });
    const report = await slow.runAll({ budgetMs: 50_000 });
    assert.ok(Object.values(report.errors).includes("TIME_BUDGET"));
  });
});

test("§16 worker credentials", () => {
  const secret = "w".repeat(40);
  const request = value => new Request("https://api.temuaku.test/api/internal/jobs", { headers: value ? { Authorization: value } : {} });
  assert.equal(workerAuthorized(request("Bearer " + secret), secret), true);
  assert.equal(workerAuthorized(request("Bearer " + secret + "x"), secret), false);
  assert.equal(workerAuthorized(request(null), secret), false);
  assert.equal(workerAuthorized(request("Bearer short"), "short"), false, "weak secrets are refused");
});
