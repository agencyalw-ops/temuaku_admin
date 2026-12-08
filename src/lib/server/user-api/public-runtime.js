import "server-only";
import { engineServices } from "../templates/engine";
import { createLogger } from "./observability.mjs";
import { createPreviewHandler, createPublicInvitationHandler, createReviewHandler } from "./public-invitation.mjs";
import { sharedLimiter, userServices } from "./runtime";

let handlers;

function build() {
  if (!handlers) {
    const services = userServices();
    const { engine } = engineServices();
    handlers = {
      invitation: createPublicInvitationHandler({ db: services.pool, engine, homeUrl: services.homeUrl, limiter: sharedLimiter(),
        log: createLogger("public-invitation") }),
      preview: createPreviewHandler({
        transact: services.transact, engine, previewTokens: services.previewTokens,
        frameAncestors: () => services.origins, homeUrl: services.homeUrl, log: createLogger("owner-preview"),
      }),
      review: createReviewHandler({
        transact: services.transact, engine, reviewTokens: services.reviewTokens, homeUrl: services.homeUrl,
        log: createLogger("review-preview"),
      }),
    };
  }
  return handlers;
}

function unavailable(error) {
  console.error("public invitation service unavailable", { name: error?.name, message: error?.message });
  return new Response("Layanan belum tersedia.", { status: 503, headers: { "Cache-Control": "no-store", "X-Robots-Tag": "noindex, nofollow, noimageindex" } });
}

export async function handlePublicInvitation(request, slug) {
  try {
    build();
  } catch (error) {
    return unavailable(error);
  }
  return handlers.invitation(request, slug);
}

export async function handleOwnerPreview(token) {
  try {
    build();
  } catch (error) {
    return unavailable(error);
  }
  return handlers.preview(token);
}

export async function handleReviewPreview(token) {
  try {
    build();
  } catch (error) {
    return unavailable(error);
  }
  return handlers.review(token);
}
