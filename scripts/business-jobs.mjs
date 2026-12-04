import "dotenv/config";
import { createStorageCleanup } from "../src/lib/server/storage/cleanup.mjs";
import { readStorageLimits } from "../src/lib/server/storage/config.mjs";
import { postgresTransaction, storagePool } from "../src/lib/server/storage/postgres.mjs";
import { createSupabaseStorage, storageClient } from "../src/lib/server/storage/supabase.mjs";

// Run hourly (cron, CI scheduler, or Supabase pg_cron for the SQL part). Every step is idempotent.
const pool = storagePool(process.env);
try {
  const { rows: [{ result }] } = await pool.query("SELECT public.run_business_jobs() AS result");
  const worker = createStorageCleanup({
    limits: readStorageLimits(process.env), storage: createSupabaseStorage(storageClient(process.env)), transact: postgresTransaction(pool),
  });
  let mediaDeleted = 0;
  while (mediaDeleted < 500 && await worker.cleanupInvitationMedia()) mediaDeleted++;
  console.log(JSON.stringify({ ...result, mediaJobs: mediaDeleted }));
} finally {
  await pool.end();
}
