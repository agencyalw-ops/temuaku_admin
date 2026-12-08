import "server-only";
import { storagePool, postgresTransaction } from "../storage/postgres.mjs";
import { createSupabaseStorage, storageClient } from "../storage/supabase.mjs";
import { readStorageLimits } from "../storage/config.mjs";
import { customerMediaLimits } from "./media.mjs";
import { createPreviewTokens, createReviewTokens } from "./public-invitation.mjs";
import { createLogger } from "./observability.mjs";
import { createHmac } from "node:crypto";
import { requestOrigin } from "../admin-auth/client";
import { ApiError, parseOrigins, userHttp } from "./http.mjs";
import { createAuthenticator } from "./auth.mjs";
import { createMidtrans, midtransConfig } from "./midtrans.mjs";
import { createPaymentService } from "./payments.mjs";
import { createUserRoutes } from "./routes.mjs";

let services;

// Lazily built once per server instance; secrets stay on the server (never NEXT_PUBLIC_*).
export function userServices() {
  if (!services) {
    const env = process.env;
    if (!env.SUPABASE_URL || !env.SUPABASE_SECRET_KEY) throw new ApiError(503, "SERVICE_UNAVAILABLE", "Konfigurasi API belum tersedia.");
    const pool = storagePool(env);
    const supabase = storageClient(env);
    const transact = postgresTransaction(pool);
    // A wrong payment setting must not take the catalog and accounts down with it: payments alone stay unavailable
    // (503 PAYMENT_UNAVAILABLE) and the reason is logged.
    let payment = null;
    try { payment = midtransConfig(env); }
    catch (error) { createLogger("payments").error("midtrans config rejected", { reason: error.message }); }
    if (payment?.clientKeyRejected) createLogger("payments").error("MIDTRANS_CLIENT_KEY ignored: not a client key of this environment");
    const appUrl = env.USER_APP_URL ? URL.parse(env.USER_APP_URL.trim())?.origin ?? null : null;
    if (env.USER_APP_URL && !appUrl) createLogger("config").error("USER_APP_URL is not a full URL (https://…)");
    // Public invitations are served by this backend at /{slug}; INVITATION_BASE_URL may point at the customer domain.
    const invitationBase = URL.parse((env.INVITATION_BASE_URL || env.APP_ORIGIN || "").trim())?.origin ?? "";
    services = {
      env, pool, transact, supabase, storage: createSupabaseStorage(supabase),
      mediaLimits: customerMediaLimits(readStorageLimits(env)),
      origins: parseOrigins(env.USER_APP_ORIGINS),
      authenticate: createAuthenticator({ authUser: token => supabase.auth.getUser(token), db: pool }),
      signOut: async (token, scope) => {
        const { error } = await supabase.auth.admin.signOut(token, scope);
        if (error && error.status !== 401 && error.status !== 404) throw new ApiError(503, "AUTH_UNAVAILABLE", "Gagal keluar. Coba lagi.");
      },
      // Avatars may only point at this project's Storage or Google profile photos (OAuth).
      avatarHosts: new Set([new URL(env.SUPABASE_URL).hostname, "lh3.googleusercontent.com"]),
      // Public template images (cart thumbnails).
      storageOrigin: new URL(env.SUPABASE_URL).origin,
      appUrl,
      // Where public pages send expired links and where the "back to Temuaku" link points.
      homeUrl: env.USER_APP_URL || env.APP_ORIGIN,
      apiOrigin: env.APP_ORIGIN ? new URL(env.APP_ORIGIN).origin : "",
      publicUrl: slug => invitationBase + "/" + slug,
      // Owner preview links; a dedicated USER_PREVIEW_SECRET is recommended, otherwise a key derived from the server secret.
      previewTokens: createPreviewTokens(env.USER_PREVIEW_SECRET ||
        createHmac("sha256", env.SUPABASE_SECRET_KEY).update("temuaku-preview-v1").digest("hex")),
      // Review links of WhatsApp orders (Assisted Order PRD v1.4), issued by the admin API with the same key.
      reviewTokens: createReviewTokens(env),
      // Payments stay unavailable (503) until MIDTRANS_SERVER_KEY and MIDTRANS_ENV are configured.
      payments: createPaymentService({
        transact, gateway: payment && createMidtrans(payment), log: createLogger("payments"),
        finishUrl: orderId => appUrl ? appUrl + "/dashboard?order=" + orderId : undefined,
      }),
    };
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
    try {
      handler ??= userHttp({
        label,
        routes: createUserRoutes(buildModules(userServices())),
        allowedOrigins: () => userServices().origins,
        sameOrigin: requestOrigin,
        limiter: sharedLimiter(),
        authenticate: token => userServices().authenticate(token),
      });
    } catch (error) {
      console.error(label + " unavailable", { name: error?.name, message: error?.message });
      return Response.json({ error: { code: "SERVICE_UNAVAILABLE", message: "Layanan belum tersedia." } },
        { status: 503, headers: { "Cache-Control": "no-store" } });
    }
    return handler(request, path);
  };
}
