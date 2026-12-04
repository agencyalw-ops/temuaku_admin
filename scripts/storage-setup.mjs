import "dotenv/config";
import { bucketDefinitions, readStorageLimits } from "../src/lib/server/storage/config.mjs";
import { postgresTransaction, storagePool } from "../src/lib/server/storage/postgres.mjs";
import { ensureBuckets, storageClient } from "../src/lib/server/storage/supabase.mjs";

const env = process.env;
const definitions = bucketDefinitions(readStorageLimits(env));

if (env.SUPABASE_SECRET_KEY) {
  await ensureBuckets(storageClient(env), definitions);
} else {
  // Supabase documents SQL creation of bucket definitions. File operations use the Storage API.
  const pool = storagePool({ ...env, DATABASE_URL: env.DIRECT_URL });
  try {
    await postgresTransaction(pool)(async db => {
      for (const bucket of definitions) {
        const mimeTypes = bucket.allowedMimeTypes ?? null;
        await db.query(
          `INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
           VALUES ($1, $1, $2, $3, $4::text[]) ON CONFLICT (id) DO NOTHING`,
          [bucket.id, bucket.public, bucket.fileSizeLimit, mimeTypes],
        );
        const { rows: [actual] } = await db.query(
          `SELECT public, file_size_limit, allowed_mime_types FROM storage.buckets WHERE id=$1`,
          [bucket.id],
        );
        if (!actual || actual.public !== bucket.public || Number(actual.file_size_limit) !== bucket.fileSizeLimit ||
            (actual.allowed_mime_types ?? []).toSorted().join(",") !== (mimeTypes ?? []).toSorted().join(",")) {
          throw new Error("Pengaturan bucket berbeda dari konfigurasi: " + bucket.id);
        }
      }
    });
  } finally {
    await pool.end();
  }
}

for (const bucket of definitions) console.log(bucket.id + (bucket.public ? " · public" : " · private"));
