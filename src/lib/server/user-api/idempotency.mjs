// User Backend PRD §15: idempotency keys scoped to actor and operation.
// The first request with a key stores its response in the same transaction as its effects. Replays with the same
// payload return that response; the same key with a different payload is a conflict. A transaction-scoped advisory
// lock serializes concurrent requests that share a key, so a retry racing the original never runs the work twice.
import { createHash } from "node:crypto";
import { z } from "zod";
import { UserError } from "./http.mjs";

export const idempotencyKey = z.string().regex(/^[A-Za-z0-9_.:-]{8,128}$/);

function canonical(value) {
  if (Array.isArray(value)) return "[" + value.map(canonical).join(",") + "]";
  if (value && typeof value === "object") {
    return "{" + Object.keys(value).sort().filter(key => value[key] !== undefined)
      .map(key => JSON.stringify(key) + ":" + canonical(value[key])).join(",") + "}";
  }
  return JSON.stringify(value ?? null);
}

export const requestHash = payload => createHash("sha256").update(canonical(payload)).digest("hex");

// Body field wins; the Idempotency-Key header is accepted for clients that prefer it.
export function readIdempotencyKey(request, bodyKey) {
  const key = bodyKey ?? request.headers.get("Idempotency-Key") ?? undefined;
  const parsed = idempotencyKey.safeParse(key);
  if (!parsed.success) throw new UserError("INVALID_INPUT", "idempotencyKey wajib (8–128 karakter: huruf, angka, _ . : -).",
    { idempotencyKey: "Periksa nilai bidang ini." });
  return parsed.data;
}

export async function withIdempotency(db, { scope, operation, key, payload, ttlHours = 24 }, work) {
  const hash = requestHash(payload);
  await db.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [scope + "|" + operation + "|" + key]);
  const { rows: [stored] } = await db.query(
    `SELECT request_hash, response FROM public.idempotency_keys
     WHERE actor_scope=$1 AND operation=$2 AND key=$3 AND expires_at > clock_timestamp()`, [scope, operation, key],
  );
  if (stored) {
    if (stored.request_hash !== hash) throw new UserError("IDEMPOTENCY_CONFLICT", "Kunci idempotensi sudah dipakai untuk permintaan lain.");
    return { replayed: true, result: stored.response };
  }
  const result = await work(db);
  await db.query(
    `INSERT INTO public.idempotency_keys (actor_scope, operation, key, request_hash, resource_id, response, expires_at)
     VALUES ($1,$2,$3,$4,$5,$6::jsonb, clock_timestamp() + make_interval(hours => $7))
     ON CONFLICT (actor_scope, operation, key) DO UPDATE SET request_hash=EXCLUDED.request_hash, resource_id=EXCLUDED.resource_id,
       response=EXCLUDED.response, created_at=clock_timestamp(), expires_at=EXCLUDED.expires_at`,
    [scope, operation, key, hash, result?.id ?? null, JSON.stringify(result), ttlHours],
  );
  return { replayed: false, result };
}
