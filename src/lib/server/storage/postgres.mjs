import pg from "pg";
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { StorageError, uuid } from "./objects.mjs";

export function storagePool(env) {
  const source = env.DATABASE_URL || env.DIRECT_URL;
  if (!source) throw new Error("DATABASE_URL atau DIRECT_URL diperlukan untuk Storage.");
  const url = new URL(source);
  // Serverless hosts (Vercel) do not ship gitignored files, so the CA can also be given as PEM text.
  // Env UIs often store newlines as "\n"; both forms are accepted.
  const pem = env.DATABASE_SSL_CA?.replace(/\\n/g, "\n").trim();
  if (pem) {
    if (!pem.includes("-----BEGIN CERTIFICATE-----")) throw new Error("DATABASE_SSL_CA harus berisi sertifikat PEM.");
    // Connection-string SSL parameters would override the ssl object below.
    for (const key of ["sslmode", "sslrootcert", "sslcert", "sslkey"]) url.searchParams.delete(key);
    return new pg.Pool({ connectionString: url.href, connectionTimeoutMillis: 15000, ssl: { ca: pem, rejectUnauthorized: true } });
  }
  if (env.DATABASE_SSL_CA_FILE) {
    if (!existsSync(resolve(env.DATABASE_SSL_CA_FILE))) {
      throw new Error("DATABASE_SSL_CA_FILE tidak ditemukan. Di hosting tanpa file lokal, isi DATABASE_SSL_CA dengan isi sertifikat.");
    }
    url.searchParams.set("sslmode", "verify-full");
    url.searchParams.set("sslrootcert", resolve(env.DATABASE_SSL_CA_FILE));
  }
  return new pg.Pool({ connectionString: url.href, connectionTimeoutMillis: 15000 });
}

export function postgresTransaction(pool) {
  return async function transact(work) {
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const result = await work(client);
      await client.query("COMMIT");
      return result;
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
  };
}

export async function requireStorageAdmin(db, actorId) {
  const id = uuid.safeParse(actorId);
  if (!id.success) throw new StorageError("FORBIDDEN", "Akses admin diperlukan.");
  try {
    await db.query("SELECT public.require_database_admin($1)", [id.data]);
  } catch (error) {
    if (error.code === "42501") throw new StorageError("FORBIDDEN", "Akses admin aktif diperlukan.");
    throw error;
  }
}

export async function lockVersion(db, versionId) {
  const { rows: [version] } = await db.query(
    "SELECT id, status, template_id, version FROM public.template_versions WHERE id = $1 FOR UPDATE", [versionId],
  );
  if (!version) throw new StorageError("VERSION_NOT_FOUND", "Versi template tidak ditemukan.");
  return version;
}

export async function lockUpload(db, sessionId, actorId) {
  const { rows: [session] } = await db.query(
    "SELECT template_version_id FROM public.upload_sessions WHERE id = $1 AND actor_id = $2",
    [uuid.parse(sessionId), actorId],
  );
  if (!session) throw new StorageError("SESSION_NOT_FOUND", "Sesi upload tidak ditemukan.");
  const version = await lockVersion(db, session.template_version_id);
  const { rows: [locked] } = await db.query(
    "SELECT *, expires_at <= clock_timestamp() AS expired FROM public.upload_sessions WHERE id = $1 FOR UPDATE",
    [sessionId],
  );
  return { session: locked, version };
}

export async function queueDeletion(db, sessionId, kind, bucket, key, after = new Date()) {
  await db.query(
    `INSERT INTO public.storage_jobs (upload_session_id, job_type, bucket, object_key, next_attempt_at)
     VALUES ($1, $2, $3, $4, $5)
     ON CONFLICT (job_type, bucket, object_key, upload_session_id) WHERE status IN ('PENDING','RUNNING') DO NOTHING`,
    [sessionId, kind, bucket, key, after],
  );
}
