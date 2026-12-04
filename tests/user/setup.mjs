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

export async function createDatabase({ seed = true } = {}) {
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
    user_metadata: { full_name: name[0].toUpperCase() + name.slice(1) }, app_metadata: { provider: "email" },
  } }, error: null };
}

export function createTestApi(db, modules) {
  const transact = work => db.transaction(work);
  const handle = userHttp({
    routes: createUserRoutes(modules({ transact, db })),
    allowedOrigins: () => new Set([appOrigin]),
    sameOrigin: () => "https://api.temuaku.test",
    authenticate: createAuthenticator({ authUser: fakeAuthUser, db }),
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
