import "dotenv/config";
import { createStorageCleanup } from "../src/lib/server/storage/cleanup.mjs";
import { readStorageLimits } from "../src/lib/server/storage/config.mjs";
import { postgresTransaction, storagePool } from "../src/lib/server/storage/postgres.mjs";
import { createSupabaseStorage, storageClient } from "../src/lib/server/storage/supabase.mjs";

const limits = readStorageLimits(process.env);
const storage = createSupabaseStorage(storageClient(process.env));
const pool = storagePool(process.env);
try {
  const worker = createStorageCleanup({ limits, storage, transact: postgresTransaction(pool) });
  let expired = 0;
  let handled = 0;
  while (expired < 100 && await worker.expireOneSession()) expired++;
  while (handled < 100 && await worker.cleanupStagingFiles()) handled++;
  console.log(JSON.stringify({ expired, handled }));
} finally {
  await pool.end();
}
