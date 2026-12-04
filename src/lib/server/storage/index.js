import "server-only";
import { createStorageCleanup } from "./cleanup.mjs";
import { readStorageLimits } from "./config.mjs";
import { postgresTransaction, storagePool } from "./postgres.mjs";
import { createUploadService } from "./sessions.mjs";
import { createSupabaseStorage, storageClient } from "./supabase.mjs";

let services;

// Route handlers must pass an actor ID obtained from a verified server session.
export function getStorageServices() {
  if (!services) {
    const limits = readStorageLimits(process.env);
    const storage = createSupabaseStorage(storageClient(process.env));
    const transact = postgresTransaction(storagePool(process.env));
    const dependencies = { limits, storage, transact };
    services = {
      upload: createUploadService(dependencies),
      cleanup: createStorageCleanup(dependencies),
    };
  }
  return services;
}
