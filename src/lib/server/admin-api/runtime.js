import "server-only";
import { revalidateTag } from "next/cache";
import { cookieAccessToken } from "../admin-auth/session";
import { requestOrigin } from "../admin-auth/client";
import { engineServices } from "../templates/engine";
import { getTemplateDraftService } from "../templates";
import { capturePreviewAfterPublish, capturePreviewsAfterPhotoChange } from "../templates/preview-shots-runtime";
import { readStorageLimits } from "../storage/config.mjs";
import { postgresTransaction, requireStorageAdmin, storagePool } from "../storage/postgres.mjs";
import { createUploadService } from "../storage/sessions.mjs";
import { createSupabaseStorage, storageClient } from "../storage/supabase.mjs";
import { ApiError, adminHttp } from "./http.mjs";
import { secureDatabase } from "./db.mjs";
import { createAssetApi } from "./assets.mjs";
import { createCatalogApi } from "./catalog.mjs";
import { createPackageInspector, createWorkflowApi } from "./workflow.mjs";
import { createVersionApi } from "./versions.mjs";
import { createVoucherApi } from "./vouchers.mjs";
import { createBusinessApi } from "./business.mjs";
import { createManualOrderApi } from "./manual-orders.mjs";
import { createPhotoFolderApi } from "./photo-folders.mjs";
import { customerMediaLimits } from "../user-api/media.mjs";
import { createReviewTokens, customerOrigin } from "../user-api/public-invitation.mjs";
import { createAdminRoutes } from "./routes.mjs";

let services;

function api() {
  if (!services) {
    const env = process.env;
    const limits = readStorageLimits(env);
    const origin = new URL(env.SUPABASE_URL).origin;
    const client = storageClient(env);
    const pool = storagePool(env);
    const storage = createSupabaseStorage(client);
    const transact = postgresTransaction(pool);
    const secured = secureDatabase(transact);
    // Links sent to customers use the customer domain (temuaku.com), which proxies /{slug} and /api/review/{token}
    // to this app; same rule as the user API.
    const invitationBase = customerOrigin(env);
    const { engine } = engineServices();
    const upload = createUploadService({transact,storage,limits});
    const dependencies = {secured,storage,upload,limits};
    const assets = createAssetApi(dependencies);
    const catalog = createCatalogApi({secured,storage,drafts:getTemplateDraftService()});
    const workflow = createWorkflowApi({secured,assets,inspect:createPackageInspector({storage,limits,origin})});
    const versions = createVersionApi(dependencies);
    services = {
      pool,
      auth:client.auth,
      run:createAdminRoutes({
        catalog,assets,workflow,versions,vouchers:createVoucherApi({secured}),business:createBusinessApi({secured,publicUrl:slug=>invitationBase+"/"+slug}),
        manualOrders:createManualOrderApi({secured,publicUrl:slug=>invitationBase+"/"+slug,storage,mediaLimits:customerMediaLimits(limits),
          engine,reviewTokens:createReviewTokens(env),reviewUrl:token=>invitationBase+"/api/review/"+token}),engine,
        photoFolders:createPhotoFolderApi({secured,storage}),
        invalidateCatalog:()=>revalidateTag("published-catalog","max"),
        // Catalog card image: mobile screenshot of the new version's demo, taken after the response.
        onPublished:capturePreviewAfterPublish,
        onPhotosChanged:capturePreviewsAfterPhotoChange,
      }),
    };
  }
  return services;
}

export const handleAdmin = adminHttp({
  cookieToken: cookieAccessToken,
  allowedOrigin: requestOrigin,
  async authorize(token) {
    let service;
    try { service=api(); }
    catch { throw new ApiError(503,"SERVICE_UNAVAILABLE","Konfigurasi API admin belum tersedia."); }

    const { data,error }=await service.auth.getUser(token);
    if (error && (error.status===0||error.status===429||error.status>=500)) {
      throw new ApiError(503,"AUTH_UNAVAILABLE","Autentikasi tidak dapat diverifikasi.");
    }
    if (error || !data?.user?.email_confirmed_at) {
      throw new ApiError(401,"UNAUTHENTICATED","Sesi admin terverifikasi diperlukan.");
    }
    await requireStorageAdmin(service.pool,data.user.id);
    return data.user.id;
  },
  run: input => api().run(input),
  async limiter(key, limit) {
    const { rows: [result] } = await api().pool.query("SELECT public.admin_rate_hit($1,$2,60) AS allowed", [key, limit]);
    return result.allowed;
  },
});
