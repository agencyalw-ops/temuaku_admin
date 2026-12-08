// User Backend PRD §02/§14/§15: HTTP layer for customer and public APIs.
// - One canonical backend: the customer frontend may live on another origin, so customer calls authenticate with a
//   Supabase access token (Authorization: Bearer …), never cross-domain cookies. Browsers only get CORS answers
//   for origins in the allowlist; requests from other origins are refused before any work is done.
// - Responses follow the shared contract: {data, meta?} / {error:{code,message,fields?}}, request ID, no-store.
import { randomUUID } from "node:crypto";
import { ApiError, convertError } from "../admin-api/http.mjs";
import { translateDbError } from "./db-errors.mjs";

export { ApiError };

// Error codes raised by customer services, in addition to the shared admin codes.
const userErrors = new Map(Object.entries({
  EMAIL_NOT_VERIFIED: 403, ACCOUNT_SUSPENDED: 403, NOT_FOUND: 404, STALE_REVISION: 409, INVALID_STATE: 409,
  IDEMPOTENCY_CONFLICT: 409, PAYMENT_PENDING: 409, INVALID_CONTENT: 422, LIMIT_REACHED: 422, NOT_ELIGIBLE: 422, INVALID_VOUCHER: 422,
  INVALID_PERSONALIZATION: 422, BUNDLE_LIMIT: 422, PASSWORD_REQUIRED: 401, INVALID_INPUT: 422,
  PAYMENT_UNAVAILABLE: 503, RATE_LIMITED: 429,
  // Cart and "Bayar ulang" (Payment Recovery & Cart PRD v1.1).
  ALREADY_IN_CART: 409, ITEM_UNAVAILABLE: 422, PRICE_CHANGED: 409, RETRY_NOT_ELIGIBLE: 409,
  // Cart-first (PRD v1.2): the cart line already has a payment running.
  PAYMENT_ACTIVE: 409,
  // Assisted Order PRD v1.4: new self-service orders are closed while ordering is admin-assisted.
  SELF_SERVICE_DISABLED: 403,
}));

// HTTP status of a customer-service error code (undefined when unknown). Used by admin routes that reuse the services.
export const userErrorStatus = code => userErrors.get(code);

function toProblem(error) {
  if (error instanceof ApiError) return error;
  if (userErrors.has(error?.code)) return new ApiError(userErrors.get(error.code), error.code, error.message, error.fields);
  const translated = translateDbError(error);
  if (translated) return new ApiError(userErrors.get(translated.code), translated.code, translated.message);
  return convertError(error);
}

export class UserError extends Error {
  constructor(code, message, fields) {
    super(message);
    this.code = code;
    this.fields = fields;
  }
}

export function parseOrigins(value) {
  return new Set(String(value ?? "").split(",").map(item => item.trim()).filter(Boolean).map(item => {
    const url = URL.parse(item);
    if (!url || !["https:", "http:"].includes(url.protocol) || url.pathname !== "/" || url.search || url.hash) {
      throw new Error("USER_APP_ORIGINS berisi origin yang tidak valid: " + item);
    }
    return url.origin;
  }));
}

function corsHeaders(origin) {
  return origin ? { "Access-Control-Allow-Origin": origin, Vary: "Origin" } : { Vary: "Origin" };
}

// Fixed windows per actor (or client address for anonymous calls) and route group. limiter(key, limit) may share
// counters across instances; it falls back to this process' windows when unavailable.
const windows = new Map();
function localHit(key, limit) {
  const now = Date.now();
  for (const [candidate, window] of windows) if (window.ends <= now) windows.delete(candidate);
  if (!windows.has(key) && windows.size >= 5000) return false;
  const window = windows.get(key) ?? { count: 0, ends: now + 60_000 };
  if (window.count >= limit) return false;
  window.count++;
  windows.set(key, window);
  return true;
}

export function clientKey(request) {
  const forwarded = request.headers.get("x-forwarded-for")?.split(",")[0]?.trim();
  return (forwarded || request.headers.get("x-real-ip")?.trim() || "unknown").slice(0, 64).toLowerCase();
}

const bearer = /^Bearer ([\w-]+\.[\w-]+\.[\w-]+)$/i;

// routes: [{ method, parts, handler, auth: "none" | "user", limit: { group, max } }]
export function matchRoute(routes, method, path) {
  let allowed = false;
  for (const route of routes) {
    if (route.parts.length !== path.length) continue;
    const params = {};
    if (!route.parts.every((part, index) => part.startsWith(":") ? (params[part.slice(1)] = path[index]) : part === path[index])) continue;
    allowed = true;
    if (route.method === method) return { route, params };
  }
  return allowed ? { methodNotAllowed: true } : null;
}

export function userHttp({ routes, authenticate, allowedOrigins, sameOrigin, limiter, label = "user-api" }) {
  return async function handle(request, path = []) {
    const requestId = randomUUID();
    const origin = request.headers.get("Origin");
    const trusted = origin && (allowedOrigins().has(origin) || origin === sameOrigin(request)) ? origin : null;
    const headers = { "Cache-Control": "private, no-store", "X-Request-Id": requestId, "X-Content-Type-Options": "nosniff",
      "Referrer-Policy": "no-referrer", ...corsHeaders(trusted) };
    try {
      if (origin && !trusted) throw new ApiError(403, "ORIGIN_DENIED", "Asal permintaan tidak diizinkan.");
      if (request.method === "OPTIONS") {
        return new Response(null, { status: 204, headers: { ...headers,
          "Access-Control-Allow-Methods": "GET, POST, PATCH, DELETE, OPTIONS",
          "Access-Control-Allow-Headers": "Authorization, Content-Type, Idempotency-Key",
          "Access-Control-Max-Age": "600" } });
      }
      const found = matchRoute(routes, request.method, path);
      if (!found) throw new ApiError(404, "NOT_FOUND", "Endpoint tidak ditemukan.");
      if (found.methodNotAllowed) throw new ApiError(405, "METHOD_NOT_ALLOWED", "Metode tidak didukung.");
      const { route, params } = found;

      let actor = null;
      if (route.auth !== "none") {
        const token = bearer.exec(request.headers.get("Authorization") ?? "")?.[1];
        if (!token || token.length > 8192) throw new ApiError(401, "UNAUTHENTICATED", "Silakan masuk terlebih dahulu.");
        actor = await authenticate(token);
        if (request.method !== "GET" && actor.status !== "ACTIVE") {
          throw new ApiError(403, "ACCOUNT_SUSPENDED", "Akun sedang ditangguhkan.");
        }
      }
      const writing = request.method !== "GET";
      const group = route.limit?.group ?? (writing ? "mutation" : "read");
      const max = route.limit?.max ?? (writing ? 30 : 120);
      const key = label + ":" + (actor?.id ?? "ip:" + clientKey(request)) + ":" + group;
      let accepted;
      try { accepted = limiter ? await limiter(key, max) : localHit(key, max); }
      catch { accepted = localHit(key, max); }
      if (!accepted) {
        headers["Retry-After"] = "60";
        throw new ApiError(429, "RATE_LIMITED", "Terlalu banyak permintaan. Coba lagi nanti.");
      }

      const result = await route.handler({ request, actor, params, requestId });
      const status = result.status ?? 200;
      if (status === 204) return new Response(null, { status, headers });
      if (result.redirect) return new Response(null, { status: 307, headers: { ...headers, Location: result.redirect } });
      if (result.html !== undefined) return new Response(result.html, { status, headers: { ...headers, ...result.headers } });
      return new Response(JSON.stringify(result.body, (_, value) => typeof value === "bigint" ? value.toString() : value), {
        status, headers: { ...headers, ...result.headers, "Content-Type": "application/json; charset=utf-8" },
      });
    } catch (error) {
      const problem = toProblem(error);
      if (problem.status >= 500) console.error(label + " failure", { requestId, method: request.method, code: error?.code });
      return Response.json({ error: { code: problem.code, message: problem.message, fields: problem.fields } }, {
        status: problem.status, headers,
      });
    }
  };
}

export function route(method, pattern, handler, options = {}) {
  return { method, parts: pattern ? pattern.split("/") : [], handler, auth: options.auth ?? "user", limit: options.limit };
}

export const ok = data => ({ body: { data } });
export const created = data => ({ status: 201, body: { data } });
export const page = body => ({ body });
export const noContent = { status: 204 };
