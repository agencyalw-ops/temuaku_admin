import "server-only";
import { storagePool, postgresTransaction } from "../storage/postgres.mjs";
import { createSupabaseStorage, storageClient } from "../storage/supabase.mjs";
import { requestOrigin } from "../admin-auth/client";
import { ApiError, parseOrigins, userHttp } from "./http.mjs";
import { createUserRoutes } from "./routes.mjs";

let services;

// Lazily built once per server instance; secrets stay on the server (never NEXT_PUBLIC_*).
export function userServices() {
  if (!services) {
    const env = process.env;
    if (!env.SUPABASE_URL || !env.SUPABASE_SECRET_KEY) throw new ApiError(503, "SERVICE_UNAVAILABLE", "Konfigurasi API belum tersedia.");
    const pool = storagePool(env);
    const supabase = storageClient(env);
    services = { env, pool, transact: postgresTransaction(pool), supabase, storage: createSupabaseStorage(supabase),
      origins: parseOrigins(env.USER_APP_ORIGINS) };
  }
  return services;
}

export function sharedLimiter() {
  return async (key, limit) => {
    const { rows: [result] } = await userServices().pool.query("SELECT public.admin_rate_hit($1,$2,60) AS allowed", [key, limit]);
    return result.allowed;
  };
}

export function createUserHandler(buildModules, label) {
  let handler;
  return (request, path) => {
    handler ??= userHttp({
      label,
      routes: createUserRoutes(buildModules(userServices())),
      allowedOrigins: () => userServices().origins,
      sameOrigin: requestOrigin,
      limiter: sharedLimiter(),
      authenticate: token => userServices().authenticate(token),
    });
    return handler(request, path);
  };
}
