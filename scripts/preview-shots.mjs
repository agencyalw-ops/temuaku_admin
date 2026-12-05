import "dotenv/config";
import { readStorageLimits } from "../src/lib/server/storage/config.mjs";
import { storagePool } from "../src/lib/server/storage/postgres.mjs";
import { createSupabaseStorage, storageClient } from "../src/lib/server/storage/supabase.mjs";
import { loadVersionSnapshot } from "../src/lib/server/templates/engine/package.mjs";
import { createTemplateEngine } from "../src/lib/server/templates/engine/service.mjs";
import { createPreviewShots } from "../src/lib/server/templates/preview-shots.mjs";
import { createLogger } from "../src/lib/server/user-api/observability.mjs";

// Takes the mobile catalog screenshot of every published version that has none yet (templates/preview-shots.mjs).
// Uses CHROME_EXECUTABLE_PATH or a locally installed Chrome/Edge. Usage: npm run previews:generate [-- --limit=20]
// The catalog cache of a running deployment refreshes within minutes (cacheLife "minutes").
const env = process.env;
const limit = Number(process.argv.find(arg => arg.startsWith("--limit="))?.slice(8) ?? 50);
const pool = storagePool(env);
try {
  const storage = createSupabaseStorage(storageClient(env));
  const engine = createTemplateEngine({
    storage, storageUrl: env.SUPABASE_URL, limits: readStorageLimits(env),
    loadVersion: id => loadVersionSnapshot(pool, id),
    requireAdmin: () => { throw new Error("Tidak dipakai."); },
  });
  const shots = createPreviewShots({ db: pool, storage, demo: id => engine.demo(id), log: createLogger("preview-shots") });
  const pending = await shots.pending(limit);
  console.log(JSON.stringify({ pending: pending.length }));
  console.log(JSON.stringify(await shots.capture(pending)));
} finally {
  await pool.end();
}
