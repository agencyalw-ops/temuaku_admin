import "dotenv/config";
import { resolve } from "node:path";
import pg from "pg";
import { z } from "zod";
import { seedDatabase } from "./seed-data.mjs";

const env = process.env;
const basicValues = [env.BASIC_PRICE_IDR, env.BASIC_ACTIVATION_WINDOW_DAYS, env.BASIC_MAX_MUSIC_SIZE_BYTES];
const unsigned = z.string().regex(/^\d+$/);
const bigintInput = unsigned.pipe(z.string().refine((value) => BigInt(value) <= 9223372036854775807n));
const intInput = unsigned.transform(Number).pipe(z.number().int().min(0).max(2147483647));
const basicSchema = z.tuple([bigintInput, intInput, bigintInput]);
let basic;
if (basicValues.some(Boolean)) {
  const result = basicSchema.safeParse(basicValues);
  if (!result.success) throw new Error("Isi BASIC_PRICE_IDR, BASIC_ACTIVATION_WINDOW_DAYS dan BASIC_MAX_MUSIC_SIZE_BYTES dengan angka bulat yang valid.");
  const [price, activationWindow, maxMusicSize] = result.data;
  basic = { price, activationWindow, maxMusicSize };
}

let demoActorId;
if (process.argv.includes("--demo")) {
  const result = z.uuid().safeParse(env.DEMO_ACTOR_ID);
  if (env.ALLOW_DEMO_DATA !== "true" || !result.success) {
    throw new Error("Seed demo khusus development memerlukan ALLOW_DEMO_DATA=true dan DEMO_ACTOR_ID yang valid.");
  }
  demoActorId = result.data;
}
if (!env.DIRECT_URL) throw new Error("DIRECT_URL diperlukan untuk seed.");

const connectionUrl = new URL(env.DIRECT_URL);
if (env.DATABASE_SSL_CA_FILE) {
  connectionUrl.searchParams.set("sslmode", "verify-full");
  connectionUrl.searchParams.set("sslrootcert", resolve(env.DATABASE_SSL_CA_FILE));
}
const client = new pg.Client({
  connectionString: connectionUrl.href,
  connectionTimeoutMillis: env.DATABASE_SSL_CA_FILE ? 15000 : 5000,
});
try {
  await client.connect();
  await seedDatabase(client, { basic, demoActorId });
  console.log(demoActorId ? "Seed kategori, 7 template demo terbit dan 1 draft selesai." : "Seed kategori selesai.");
  console.log(basic ? "Paket Basic tersedia." : "Paket Basic dilewati karena nilai konfigurasi belum diisi.");
} finally {
  await client.end();
}
