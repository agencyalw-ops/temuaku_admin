import "dotenv/config";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { defineConfig } from "prisma/config";

const { DIRECT_URL, DATABASE_SSL_CA_FILE, SHADOW_DATABASE_URL } = process.env;

let migrationUrl = DIRECT_URL;
if (DIRECT_URL && DATABASE_SSL_CA_FILE) {
  const url = new URL(DIRECT_URL);
  url.searchParams.set("sslmode", "require");
  url.searchParams.set("sslaccept", "strict");
  url.searchParams.set("sslcert", resolve(DATABASE_SSL_CA_FILE));
  if (!url.searchParams.has("connect_timeout")) url.searchParams.set("connect_timeout", "20");
  migrationUrl = url.href;
}

export default defineConfig({
  schema: "prisma/schema.prisma",
  migrations: {
    path: "prisma/migrations",
    seed: "node prisma/seed.mjs",
    initShadowDb: readFileSync(new URL("./prisma/shadow-auth.sql", import.meta.url), "utf8"),
  },
  experimental: { externalTables: true },
  datasource: {
    url: migrationUrl,
    shadowDatabaseUrl: SHADOW_DATABASE_URL,
  },
});
