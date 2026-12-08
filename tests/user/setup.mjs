// Shared PGlite harness for the customer API tests (not a test file itself).
import { readFile, readdir } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";
import { seedDatabase } from "../../prisma/seed-data.mjs";
import { createAuthenticator } from "../../src/lib/server/user-api/auth.mjs";
import { userHttp } from "../../src/lib/server/user-api/http.mjs";
import { createUserRoutes } from "../../src/lib/server/user-api/routes.mjs";

export const admin = "11111111-1111-4111-8111-111111111111";
export const alice = "22222222-2222-4222-8222-222222222222";
export const bob = "33333333-3333-4333-8333-333333333333";
export const appOrigin = "https://temuaku.test";

const prisma = new URL("../../prisma/", import.meta.url);

// serviceMode: the order.service_mode setting. Existing suites exercise the website checkout, so they run in
// SELF_SERVICE; pass null to keep the production default (no row = ADMIN_ASSISTED).
export async function createDatabase({ seed = true, serviceMode = "SELF_SERVICE" } = {}) {
  const db = new PGlite();
  await db.exec(await readFile(new URL("shadow-auth.sql", prisma), "utf8"));
  const folders = (await readdir(new URL("migrations/", prisma), { withFileTypes: true }))
    .filter(entry => entry.isDirectory()).map(entry => entry.name).sort();
  for (const folder of folders) await db.exec(await readFile(new URL(`migrations/${folder}/migration.sql`, prisma), "utf8"));
  // Auth users exist in Supabase; profiles for customers are created lazily by the API.
  for (const [id, email] of [[admin, "admin@temuaku.test"], [alice, "alice@temuaku.test"], [bob, "bob@temuaku.test"]]) {
    await db.query("INSERT INTO auth.users (id, email) VALUES ($1,$2)", [id, email]);
  }
  await db.query("INSERT INTO public.profiles (id, full_name, email, role) VALUES ($1,'Admin','admin@temuaku.test','SUPER_ADMIN')", [admin]);
  if (serviceMode) {
    await db.query("INSERT INTO public.platform_settings (key, value, updated_by) VALUES ('order.service_mode', $1::jsonb, $2)",
      [JSON.stringify(serviceMode), admin]);
  }
  if (seed) await seedDatabase(db, { basic: { price: "99000", activationWindow: 10, maxMusicSize: "5000000" }, demoActorId: admin });
  return db;
}

// Tokens map to fake Supabase users: "alice.verified.token", "alice.unverified.token", "bob.verified.token".
export function fakeAuthUser(token) {
  const [name, state] = token.split(".");
  const id = { alice, bob, admin }[name];
  if (!id || !["verified", "unverified"].includes(state)) return { data: { user: null }, error: { status: 401 } };
  return { data: { user: {
    id, email: `${name}@temuaku.test`, email_confirmed_at: state === "verified" ? "2026-12-01T00:00:00Z" : null,
    user_metadata: { full_name: name[0].toUpperCase() + name.slice(1), phone_number: { alice: "0812 3456 7890", bob: "nomor saya" }[name] }, app_metadata: { provider: "email" },
  } }, error: null };
}

export function createTestApi(db, modules) {
  const transact = work => db.transaction(work);
  const handle = userHttp({
    routes: createUserRoutes(modules({ transact, db })),
    allowedOrigins: () => new Set([appOrigin]),
    sameOrigin: () => "https://api.temuaku.test",
    authenticate: createAuthenticator({ authUser: fakeAuthUser, db }),
    limiter: async () => true,
  });
  return async function call(method, path, { token = "alice.verified.token", body, headers = {}, status } = {}) {
    const init = { method, headers: { ...headers } };
    if (token) init.headers.Authorization = "Bearer " + token;
    if (body !== undefined) {
      init.body = JSON.stringify(body);
      init.headers["Content-Type"] = "application/json";
    }
    const response = await handle(new Request("https://api.temuaku.test/api/user/" + path, init), path.split("?")[0].split("/"));
    const text = await response.text();
    const json = text && response.headers.get("Content-Type")?.includes("json") ? JSON.parse(text) : text;
    if (status !== undefined && response.status !== status) {
      throw new Error(`${method} ${path}: expected ${status}, got ${response.status} ${text}`);
    }
    return { status: response.status, json, headers: response.headers, response };
  };
}

export const one = async (db, sql, params) => (await db.query(sql, params)).rows[0];

export async function ensureProfile(db, id) {
  const email = { [alice]: "alice@temuaku.test", [bob]: "bob@temuaku.test", [admin]: "admin@temuaku.test" }[id];
  await db.query("SELECT public.ensure_customer_profile($1,$2,$3)", [id, email, email.split("@")[0]]);
}

export async function catalogItems(db) {
  const { id: bundle } = await one(db, "SELECT id FROM public.bundles WHERE slug='basic'");
  const { rows } = await db.query("SELECT id, slug, version_id FROM public.featured_catalog ORDER BY position");
  return { bundle, templates: rows };
}

let references = 0;
// Paid purchase through the shared lifecycle functions (what a verified Midtrans settlement does).
export async function purchase(db, user, { paidAt = new Date().toISOString(), template = 0 } = {}) {
  await ensureProfile(db, user);
  const { bundle, templates } = await catalogItems(db);
  const reference = "TST-" + (++references).toString().padStart(4, "0") + "-" + user.slice(0, 4);
  const { id: orderId } = await one(db, "SELECT public.create_order($1,'PURCHASE',$2,$3,$4) AS id",
    [user, reference, templates[template].version_id, bundle]);
  const { amount_idr } = await one(db, "SELECT amount_idr FROM public.orders WHERE id=$1", [orderId]);
  const { invitation_id: invitationId } = await one(db,
    "SELECT * FROM public.confirm_order_payment($1,$2,'bank_transfer','settlement',$3,$4)", [orderId, "MT-" + reference, amount_idr, paidAt]);
  return { orderId, invitationId, reference, bundle, versionId: templates[template].version_id };
}

// Seeded demo versions carry a placeholder manifest; tests install a real manifest v2 on a published version.
export async function installManifest(db, versionId, manifest) {
  await db.query("ALTER TABLE public.template_versions DISABLE TRIGGER USER");
  try {
    await db.query("UPDATE public.template_versions SET manifest=$2::jsonb WHERE id=$1", [versionId, JSON.stringify(manifest)]);
  } finally {
    await db.query("ALTER TABLE public.template_versions ENABLE TRIGGER USER");
  }
}

export async function attachMedia(db, { invitationId, userId, type = "PHOTO", slot = "cover", size = 1000 }) {
  const id = crypto.randomUUID();
  const kind = type === "PHOTO" ? "photos" : "music";
  await db.query(
    `INSERT INTO public.invitation_media (id, invitation_id, bucket, object_key, media_type, section_key, mime_type, file_size)
     VALUES ($1,$2,'invitation-media',$3,$4,$5,$6,$7)`,
    [id, invitationId, `${userId}/${invitationId}/${kind}/${id}`, type, slot, type === "PHOTO" ? "image/webp" : "audio/mpeg", size],
  );
  return id;
}
