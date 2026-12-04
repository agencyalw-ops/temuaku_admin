import { randomUUID } from "node:crypto";
import { EngineError } from "@/lib/server/templates/engine/manifest.mjs";
import { engineServices } from "@/lib/server/templates/engine";

const actorWindows = new Map();

function acceptPreview(actorId) {
  const now = Date.now();
  if (actorWindows.size >= 1000) {
    for (const [actor, window] of actorWindows) {
      if (window.until <= now) actorWindows.delete(actor);
    }
    if (actorWindows.size >= 1000 && !actorWindows.has(actorId)) return false;
  }
  const previous = actorWindows.get(actorId);
  const window = previous?.until > now ? previous : { count: 0, until: now + 60_000 };
  if (window.count >= 30) return false;
  window.count++;
  actorWindows.set(actorId, window);
  return true;
}

export async function GET(request, { params }) {
  const headers = { "Cache-Control": "private, no-store", "X-Request-Id": randomUUID() };
  const errorResponse = (status, code, message) => Response.json({ error: { code, message } }, { status, headers });
  const token = /^Bearer ([\w-]+\.[\w-]+\.[\w-]+)$/i.exec(request.headers.get("Authorization") ?? "")?.[1];
  if (!token || token.length > 8192) return errorResponse(401, "UNAUTHENTICATED", "Sesi admin diperlukan.");

  let services;
  try {
    services = engineServices();
  } catch {
    return errorResponse(503, "PREVIEW_UNAVAILABLE", "Konfigurasi pratinjau belum tersedia.");
  }

  try {
    const { data, error } = await services.auth.getUser(token);
    if (error?.status >= 500 || error?.status === 429) {
      return errorResponse(503, "AUTH_UNAVAILABLE", "Layanan autentikasi belum tersedia.");
    }
    if (error || !data.user?.email_confirmed_at) {
      return errorResponse(401, "UNAUTHENTICATED", "Sesi admin terverifikasi diperlukan.");
    }
    if (!acceptPreview(data.user.id)) {
      headers["Retry-After"] = "60";
      return errorResponse(429, "RATE_LIMITED", "Terlalu banyak permintaan pratinjau.");
    }
    const { id } = await params;
    const section = new URL(request.url).searchParams.get("section") ?? undefined;
    const output = await services.engine.preview(data.user.id, id, section);
    return new Response(output.html, { headers: { ...headers, ...output.headers } });
  } catch (error) {
    if (error.code === "FORBIDDEN") return errorResponse(403, "FORBIDDEN", "Akses admin diperlukan.");
    if (error instanceof EngineError) {
      const status = ["NOT_FOUND", "SECTION_NOT_FOUND"].includes(error.code) ? 404 : 422;
      return errorResponse(status, error.code, error.message);
    }
    console.error("template-preview failed", { requestId: headers["X-Request-Id"] });
    return errorResponse(500, "INTERNAL_ERROR", "Pratinjau tidak dapat dimuat.");
  }
}
