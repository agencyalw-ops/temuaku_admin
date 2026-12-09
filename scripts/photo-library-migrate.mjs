import "dotenv/config";
import { applyPhotoLibrary, planPhotoLibrary } from "../src/lib/server/admin-api/photo-library-migration.mjs";
import { postgresTransaction, storagePool } from "../src/lib/server/storage/postgres.mjs";
import { createSupabaseStorage, storageClient } from "../src/lib/server/storage/supabase.mjs";

// Moves existing template photos into the photo library ("Foto Dasar") and deletes the duplicate copies.
// Needs migration 20261223_photo_library. Dry run by default (prints the plan, changes nothing):
//   node scripts/photo-library-migrate.mjs
//   node scripts/photo-library-migrate.mjs --apply
// The folders are created in the name of the oldest SUPER_ADMIN profile. Preview shots of the moved templates are
// taken again by the worker step "previews" (hourly) or `npm run previews:generate`.
const env = process.env;
const apply = process.argv.includes("--apply");
const pool = storagePool(env);
try {
  const plan = await planPhotoLibrary(pool);
  console.log(JSON.stringify({
    mode: apply ? "apply" : "dry-run",
    folders: plan.groups.map(group => ({ name: group.name, roles: group.roles, templates: group.templates.map(item => item.name), copies: group.copies.length })),
    skipped: plan.skipped.map(item => ({ template: item.name, reason: item.reason })),
  }, null, 2));
  if (apply && plan.groups.length) {
    const { rows: [owner] } = await pool.query(
      "SELECT id FROM public.profiles WHERE role='SUPER_ADMIN' AND status='ACTIVE' ORDER BY created_at, id LIMIT 1");
    if (!owner) throw new Error("Tidak ada profil SUPER_ADMIN aktif.");
    const report = await applyPhotoLibrary({
      transact: postgresTransaction(pool), storage: createSupabaseStorage(storageClient(env)), actor: owner.id, plan,
      log: entry => console.log(JSON.stringify(entry)),
    });
    console.log(JSON.stringify(report, null, 2));
  }
} finally {
  await pool.end();
}
