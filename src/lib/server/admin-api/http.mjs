import { randomUUID } from "node:crypto";
import { ZodError } from "zod";

export class ApiError extends Error {
  constructor(status, code, message, fields) {
    super(message);
    this.status = status;
    this.code = code;
    this.fields = fields;
  }
}

const knownErrors = new Map(Object.entries({
  FORBIDDEN: 403, VERSION_NOT_FOUND: 404, TEMPLATE_NOT_FOUND: 404, SESSION_NOT_FOUND: 404, NOT_FOUND: 404, SECTION_NOT_FOUND: 404,
  CLONE_IN_PROGRESS: 409, SLUG_TAKEN: 409, IDEMPOTENCY_CONFLICT: 409, SESSION_ACTIVE: 409, SESSION_NOT_EDITABLE: 409,
  VERSION_NOT_DRAFT: 409, VERSION_VALIDATING: 409, TEMPLATE_NOT_DRAFT: 409, SLOT_OCCUPIED: 409, DESTINATION_CONFLICT: 409,
  SLOT_NOT_PLANNED: 422, CATEGORY_UNAVAILABLE: 422, INVALID_METADATA: 422, INVALID_REQUEST_KEY: 422, INVALID_UPLOAD: 422, INVALID_MIME: 422,
  FILE_TOO_LARGE: 422, INVALID_CONTENT: 422, UPLOAD_LIMIT: 422, EMPTY_UPLOAD: 422, IMAGE_SLOT_LIMIT: 422,
  UPLOAD_MISMATCH: 422, UPLOAD_CHANGED: 409, INVALID_KEY: 422, INVALID_BUCKET: 422,
  INVALID_PACKAGE: 422, INVALID_MANIFEST: 422, INVALID_REFERENCE: 422, ASSET_UNAVAILABLE: 422, OBJECT_MISSING: 422,
  STORAGE_UNAVAILABLE: 503, OBJECT_EXISTS: 409,
}));

export function jsonData(data, meta) {
  return meta ? { data, meta } : { data };
}

export async function readJson(request, schema, { optional = false, limit = 128 * 1024 } = {}) {
  if (Number(request.headers.get("content-length")) > limit) {
    throw new ApiError(400, "BODY_TOO_LARGE", "Ukuran JSON melewati batas.");
  }
  if (!request.body && optional) return schema.parse({});
  if (!request.headers.get("content-type")?.toLowerCase().startsWith("application/json")) {
    throw new ApiError(400, "INVALID_CONTENT_TYPE", "Gunakan body application/json.");
  }
  if (!request.body) throw new ApiError(400, "INVALID_JSON", "Body JSON diperlukan.");

  const reader = request.body.getReader();
  const decoder = new TextDecoder("utf-8", { fatal: true });
  let received = 0;
  let text = "";
  let input;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      received += value.byteLength;
      if (received > limit) {
        await reader.cancel();
        throw new ApiError(400, "BODY_TOO_LARGE", "Ukuran JSON melewati batas.");
      }
      text += decoder.decode(value, { stream: true });
    }
    text += decoder.decode();
    input = JSON.parse(text);
  } catch (error) {
    if (error instanceof ApiError) throw error;
    throw new ApiError(400, "INVALID_JSON", "Body JSON tidak valid.");
  } finally {
    reader.releaseLock();
  }
  return schema.parse(input);
}

// Raw image body (photo library uploads: the browser sends one JPEG, PNG or WebP, already scaled down).
const imageTypes = new Set(["image/jpeg", "image/png", "image/webp"]);
export async function readImage(request, { limit = 4 * 1024 * 1024 } = {}) {
  const type = request.headers.get("content-type")?.split(";")[0].trim().toLowerCase();
  if (!imageTypes.has(type)) throw new ApiError(415, "INVALID_CONTENT_TYPE", "Kirim foto JPG, PNG, atau WebP.");
  if (Number(request.headers.get("content-length")) > limit) throw new ApiError(413, "BODY_TOO_LARGE", "Ukuran foto melewati batas.");
  if (!request.body) throw new ApiError(400, "BODY_REQUIRED", "Foto diperlukan.");
  const reader = request.body.getReader();
  const chunks = [];
  let received = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      received += value.byteLength;
      if (received > limit) {
        await reader.cancel();
        throw new ApiError(413, "BODY_TOO_LARGE", "Ukuran foto melewati batas.");
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  if (!received) throw new ApiError(400, "BODY_REQUIRED", "Foto diperlukan.");
  return { bytes: Buffer.concat(chunks, received), mimeType: type };
}

export function convertError(error) {
  if (error instanceof ApiError) return error;
  if (error instanceof ZodError) {
    return new ApiError(422, "INVALID_INPUT", "Data tidak valid.", Object.fromEntries(error.issues.map(issue => [
      issue.path.join(".") || "input", issue.code === "unrecognized_keys" ? "Bidang tidak didukung." : "Periksa nilai bidang ini.",
    ])));
  }
  if (knownErrors.has(error?.code)) return new ApiError(knownErrors.get(error.code), error.code, error.message);
  if (error?.code === "23505") return new ApiError(409, "CONFLICT", "Data ini sudah ada atau sedang digunakan.");
  if (["23503", "23514", "22P02"].includes(error?.code)) return new ApiError(422, "CONSTRAINT_VIOLATION", "Data melanggar aturan sumber daya.");
  if (error?.code === "42501") return new ApiError(403, "FORBIDDEN", "Akses admin diperlukan.");
  if (["40001", "40P01"].includes(error?.code)) return new ApiError(409, "RETRY_TRANSACTION", "Terjadi perubahan bersamaan. Coba lagi.");
  return new ApiError(500, "INTERNAL_ERROR", "Terjadi gangguan pada server.");
}

const windows = new Map();
function acceptRequest(actor, writing, preview) {
  const now = Date.now();
  const group = preview ? "preview" : writing ? "mutation" : "read";
  const limit = preview ? 30 : writing ? 60 : 120;
  const key = actor + ":" + group;
  for (const [candidate, window] of windows) if (window.ends <= now) windows.delete(candidate);
  if (!windows.has(key) && windows.size >= 3000) return false;
  const window = windows.get(key) ?? { count: 0, ends: now + 60_000 };
  if (window.count >= limit) return false;
  window.count++;
  windows.set(key, window);
  return true;
}

// limiter(key, limit) may share counters across instances; it falls back to this process' window when unavailable.
async function acceptShared(limiter, actor, writing, preview) {
  if (!limiter) return acceptRequest(actor, writing, preview);
  const group = preview ? "preview" : writing ? "mutation" : "read";
  try {
    return await limiter(actor + ":" + group, preview ? 30 : writing ? 60 : 120);
  } catch {
    return acceptRequest(actor, writing, preview);
  }
}

export function adminHttp({ authorize, run, cookieToken, allowedOrigin, limiter }) {
  return async function handle(request, path, preview = false) {
    const requestId = randomUUID();
    const headers = { "Cache-Control": "private, no-store", "X-Request-Id": requestId };
    try {
      const authorization = request.headers.get("Authorization");
      const cookie = !authorization && cookieToken && request.headers.has("cookie");
      if (cookie && !["GET","HEAD","OPTIONS"].includes(request.method) &&
        request.headers.get("Origin") !== allowedOrigin(request)) {
        throw new ApiError(403,"ORIGIN_DENIED","Asal permintaan tidak diizinkan.");
      }
      const token = authorization
        ? /^Bearer ([\w-]+\.[\w-]+\.[\w-]+)$/i.exec(authorization)?.[1]
        : cookie ? await cookieToken(request) : null;
      if (!token || token.length > 8192) throw new ApiError(401, "UNAUTHENTICATED", "Sesi admin diperlukan.");
      const actor = await authorize(token);
      if (!await acceptShared(limiter, actor, request.method !== "GET", preview)) {
        headers["Retry-After"] = "60";
        throw new ApiError(429, "RATE_LIMITED", "Terlalu banyak permintaan. Coba lagi nanti.");
      }
      const result = await run({ request, actor, path, preview });
      const status = result.status ?? 200;
      if (status === 204) return new Response(null, { status, headers });
      if (result.html !== undefined) return new Response(result.html, { status, headers: { ...result.headers, ...headers } });
      return new Response(JSON.stringify(result.body, (_, value) => typeof value === "bigint" ? value.toString() : value), {
        status, headers: { ...headers, "Content-Type": "application/json; charset=utf-8" },
      });
    } catch (error) {
      const problem = convertError(error);
      if (problem.status === 500) console.error("admin-api failure", { requestId, route: request.method });
      return Response.json({ error: { code: problem.code, message: problem.message, fields: problem.fields } }, {
        status: problem.status, headers,
      });
    }
  };
}
