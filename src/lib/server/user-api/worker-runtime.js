import "server-only";
import { createStorageCleanup } from "../storage/cleanup.mjs";
import { readStorageLimits } from "../storage/config.mjs";
import { previewShots } from "../templates/preview-shots-runtime";
import { createUserJobs, workerAuthorized } from "./jobs.mjs";
import { createLogger } from "./observability.mjs";
import { userServices } from "./runtime";

const headers = { "Cache-Control": "no-store", "X-Robots-Tag": "noindex" };
let jobs;

// GET or POST /api/internal/jobs with "Authorization: Bearer <USER_WORKER_SECRET>" (Vercel Cron sends CRON_SECRET the
// same way, so CRON_SECRET is accepted when USER_WORKER_SECRET is not set). Runs one bounded batch of every job.
export async function handleWorker(request) {
  const secret = process.env.USER_WORKER_SECRET || process.env.CRON_SECRET;
  if (!secret) return Response.json({ error: { code: "WORKER_NOT_CONFIGURED", message: "Secret worker belum diatur." } }, { status: 503, headers });
  if (!workerAuthorized(request, secret)) return Response.json({ error: { code: "UNAUTHENTICATED", message: "Kredensial worker tidak valid." } }, { status: 401, headers });
  const log = createLogger("user-jobs");
  try {
    if (!jobs) {
      const services = userServices();
      jobs = createUserJobs({
        transact: services.transact, storage: services.storage, payments: services.payments, previewShots: previewShots(), log,
        storageCleanup: createStorageCleanup({ transact: services.transact, storage: services.storage, limits: readStorageLimits(services.env) }),
      });
    }
    return Response.json({ data: await jobs.runAll() }, { headers });
  } catch (error) {
    log.error("worker unavailable", { name: error?.name, message: error?.message });
    return Response.json({ error: { code: "SERVICE_UNAVAILABLE", message: "Worker gagal dijalankan." } }, { status: 503, headers });
  }
}
