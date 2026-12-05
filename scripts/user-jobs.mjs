import "dotenv/config";
import { createStorageCleanup } from "../src/lib/server/storage/cleanup.mjs";
import { readStorageLimits } from "../src/lib/server/storage/config.mjs";
import { postgresTransaction, storagePool } from "../src/lib/server/storage/postgres.mjs";
import { createSupabaseStorage, storageClient } from "../src/lib/server/storage/supabase.mjs";
import { loadVersionSnapshot } from "../src/lib/server/templates/engine/package.mjs";
import { createTemplateEngine } from "../src/lib/server/templates/engine/service.mjs";
import { createPreviewShots } from "../src/lib/server/templates/preview-shots.mjs";
import { createUserJobs } from "../src/lib/server/user-api/jobs.mjs";
import { createMidtrans, midtransConfig } from "../src/lib/server/user-api/midtrans.mjs";
import { createLogger } from "../src/lib/server/user-api/observability.mjs";
import { createPaymentService } from "../src/lib/server/user-api/payments.mjs";

// Same batch as /api/internal/jobs, for schedulers that run commands instead of calling URLs (User Backend PRD §16).
const env = process.env;
const pool = storagePool(env);
try {
  const transact = postgresTransaction(pool);
  const storage = createSupabaseStorage(storageClient(env));
  const log = createLogger("user-jobs");
  const payment = midtransConfig(env);
  const engine = createTemplateEngine({
    storage, storageUrl: env.SUPABASE_URL, limits: readStorageLimits(env),
    loadVersion: id => loadVersionSnapshot(pool, id), requireAdmin: () => { throw new Error("Tidak dipakai."); },
  });
  const jobs = createUserJobs({
    transact, storage, log,
    payments: payment ? createPaymentService({ transact, gateway: createMidtrans(payment), log }) : null,
    storageCleanup: createStorageCleanup({ transact, storage, limits: readStorageLimits(env) }),
    previewShots: createPreviewShots({ db: pool, storage, demo: id => engine.demo(id), log: createLogger("preview-shots") }),
  });
  console.log(JSON.stringify(await jobs.runAll({ budgetMs: 10 * 60_000 })));
} finally {
  await pool.end();
}
