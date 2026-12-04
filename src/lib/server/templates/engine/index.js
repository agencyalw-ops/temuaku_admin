import "server-only";
import { readStorageLimits } from "../../storage/config.mjs";
import { storagePool, requireStorageAdmin } from "../../storage/postgres.mjs";
import { createSupabaseStorage, storageClient } from "../../storage/supabase.mjs";
import { loadVersionSnapshot } from "./package.mjs";
import { createTemplateEngine } from "./service.mjs";

let services;

export function engineServices() {
  if (!services) {
    const env = process.env;
    const client = storageClient(env);
    const pool = storagePool(env);
    services = {
      engine: createTemplateEngine({
        storage: createSupabaseStorage(client),
        storageUrl: env.SUPABASE_URL,
        limits: readStorageLimits(env),
        loadVersion: id => loadVersionSnapshot(pool, id),
        requireAdmin: actorId => requireStorageAdmin(pool, actorId),
      }),
      auth: client.auth,
    };
  }
  return services;
}
