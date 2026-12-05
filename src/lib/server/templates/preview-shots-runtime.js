import "server-only";
import { revalidateTag } from "next/cache";
import { after } from "next/server";
import { createLogger } from "../user-api/observability.mjs";
import { userServices } from "../user-api/runtime";
import { engineServices } from "./engine";
import { createPreviewShots } from "./preview-shots.mjs";

let shots;

// Shared preview-shot service for the admin API (after publish) and the worker (/api/internal/jobs).
export function previewShots() {
  if (!shots) {
    const services = userServices();
    shots = createPreviewShots({
      db: services.pool,
      storage: services.storage,
      demo: versionId => engineServices().engine.demo(versionId),
      onCaptured: () => revalidateTag("published-catalog", "max"),
      log: createLogger("preview-shots"),
    });
  }
  return shots;
}

// Best effort after the publish response: the worker step "previews" retries anything this misses.
export function capturePreviewAfterPublish(versionId) {
  after(async () => {
    try {
      await previewShots().captureVersion(versionId);
    } catch (error) {
      createLogger("preview-shots").error("preview shot after publish failed", { versionId, message: error?.message });
    }
  });
}
