// User Backend PRD §16: retry-safe maintenance jobs for the customer backend.
// Every step is idempotent and bounded, so any scheduler (Vercel Cron, GitHub Actions, Supabase pg_cron + pg_net,
// an external pinger, or `npm run jobs:user`) can call it at any cadence; overlapping runs are safe (SKIP LOCKED,
// leases, unique job keys). Public access never depends on these jobs: expiry is checked on every request.
//   1. business:  run_business_jobs() expires pending orders, invitations and activation deadlines, and purges
//                 eligible content after the retention period (rechecked under lock inside the database).
//   2. payments:  reconcile pending/ambiguous Midtrans attempts with the status API (outside DB transactions).
//   3. uploads:   expire stale customer upload reservations and queue their staging objects for deletion.
//   4. staging:   delete customer staging objects (lease-based: the Storage call happens outside the transaction).
//   5. media:     delete detached/purged invitation media that nothing references anymore.
//   6. previews:  take the mobile catalog screenshot of published versions that have none yet (a few per run).
// The report includes operational metrics and alerts (§15).
import { createHash, timingSafeEqual } from "node:crypto";
import { buckets } from "../storage/config.mjs";
import { StorageError } from "../storage/objects.mjs";
import { alerts, operationalMetrics } from "./observability.mjs";

const leaseMinutes = 10;
const maxAttempts = 8;

export function createUserJobs({ transact, storage, storageCleanup, payments, previewShots, log = console, now = Date.now }) {
  // Reservations get a short grace period so a completion racing the expiry is decided by its own check.
  async function expireUploads(batch = 200) {
    return transact(async db => {
      const { rows } = await db.query(
        `UPDATE public.customer_media_uploads SET status='EXPIRED', updated_at=clock_timestamp()
         WHERE id IN (SELECT id FROM public.customer_media_uploads WHERE status='PENDING'
           AND expires_at < clock_timestamp() - interval '10 minutes' ORDER BY expires_at LIMIT $1 FOR UPDATE SKIP LOCKED)
         RETURNING staging_key`, [batch],
      );
      for (const { staging_key: key } of rows) {
        await db.query("INSERT INTO public.storage_jobs (job_type, bucket, object_key) VALUES ('DELETE_CUSTOMER_STAGE',$1,$2) ON CONFLICT DO NOTHING",
          [buckets.media, key]);
      }
      return rows.length;
    });
  }

  // One staging deletion: claim with a lease, delete outside the transaction, then record the result.
  async function cleanupCustomerStage() {
    const job = await transact(async db => {
      const { rows: [claimed] } = await db.query(
        `UPDATE public.storage_jobs SET status='RUNNING', next_attempt_at=clock_timestamp() + make_interval(mins => $1), updated_at=clock_timestamp()
         WHERE id = (SELECT id FROM public.storage_jobs WHERE job_type='DELETE_CUSTOMER_STAGE'
           AND status IN ('PENDING','RUNNING') AND next_attempt_at <= clock_timestamp()
           ORDER BY next_attempt_at, id LIMIT 1 FOR UPDATE SKIP LOCKED)
         RETURNING *`, [leaseMinutes],
      );
      if (!claimed) return null;
      // A reservation that can still be completed keeps its staged file.
      const { rows: [active] } = await db.query(
        "SELECT 1 FROM public.customer_media_uploads WHERE staging_key=$1 AND status='PENDING' AND expires_at > clock_timestamp()", [claimed.object_key],
      );
      if (active) {
        await db.query("UPDATE public.storage_jobs SET status='PENDING', next_attempt_at=clock_timestamp() + interval '15 minutes' WHERE id=$1", [claimed.id]);
        return { skipped: true };
      }
      return claimed;
    });
    if (!job) return false;
    if (job.skipped) return true;
    let error = null;
    try {
      if (job.bucket !== buckets.media || !/^customer\/[0-9a-f-]{36}\/source$/.test(job.object_key)) {
        throw new StorageError("INVALID_CLEANUP_JOB", "Jenis cleanup tidak didukung.");
      }
      await storage.deleteObject(job.bucket, job.object_key);
    } catch (caught) {
      if (!(caught instanceof StorageError)) log.error("staging cleanup failed", { jobId: job.id, code: caught?.code });
      error = caught?.code ?? "UNEXPECTED";
    }
    await transact(async db => {
      if (!error) {
        await db.query("UPDATE public.storage_jobs SET status='COMPLETED', completed_at=clock_timestamp(), last_error=NULL, updated_at=clock_timestamp() WHERE id=$1 AND status='RUNNING'", [job.id]);
        return;
      }
      const attempts = job.retry_count + 1;
      await db.query(
        `UPDATE public.storage_jobs SET status=$2, retry_count=$3, last_error=$4, updated_at=clock_timestamp(),
           next_attempt_at=clock_timestamp() + make_interval(mins => $5::integer) WHERE id=$1 AND status='RUNNING'`,
        [job.id, attempts >= maxAttempts ? "FAILED" : "PENDING", attempts, error, 2 ** attempts],
      );
    });
    return true;
  }

  async function drain(step, limit, deadline) {
    let count = 0;
    while (count < limit && now() < deadline && await step()) count++;
    return count;
  }

  return {
    expireUploads,
    cleanupCustomerStage,

    // Runs every step once within the time budget and reports what happened. A failing step does not stop the others.
    async runAll({ budgetMs = 50_000 } = {}) {
      const deadline = now() + budgetMs;
      const report = { startedAt: new Date(now()).toISOString(), steps: {}, errors: {} };
      const steps = [
        ["business", () => transact(async db => (await db.query("SELECT public.run_business_jobs() AS result")).rows[0].result)],
        ["payments", () => payments ? payments.reconcileOpenAttempts({ batch: 50 }) : { skipped: "PAYMENT_NOT_CONFIGURED" }],
        ["uploads", () => expireUploads()],
        ["staging", () => drain(cleanupCustomerStage, 200, deadline)],
        ["media", () => storageCleanup ? drain(() => storageCleanup.cleanupInvitationMedia(), 200, deadline) : { skipped: "STORAGE_NOT_CONFIGURED" }],
        ["previews", async () => previewShots
          ? { ...await previewShots.run({ limit: 3, deadline }), ...await previewShots.fillVariants({ limit: 5, deadline }) }
          : { skipped: "PREVIEW_SHOTS_NOT_CONFIGURED" }],
      ];
      for (const [name, step] of steps) {
        if (now() >= deadline) { report.errors[name] = "TIME_BUDGET"; continue; }
        try {
          report.steps[name] = await step();
        } catch (error) {
          report.errors[name] = error?.code ?? "FAILED";
          log.error("user job failed", { step: name, code: error?.code, message: error?.message });
        }
      }
      report.metrics = await transact(db => operationalMetrics(db));
      report.alerts = alerts(report.metrics);
      report.finishedAt = new Date(now()).toISOString();
      return report;
    },
  };
}

// Worker endpoints accept only "Authorization: Bearer <secret>" with a dedicated secret of at least 32 characters.
export function workerAuthorized(request, secret) {
  if (typeof secret !== "string" || secret.length < 32) return false;
  const given = /^Bearer (.+)$/.exec(request.headers.get("Authorization") ?? "")?.[1] ?? "";
  const expected = createHash("sha256").update(secret).digest();
  return timingSafeEqual(createHash("sha256").update(given).digest(), expected);
}
