import "server-only";
import { createUserHandler } from "./runtime";
import { createProfileApi } from "./profile.mjs";
import { createCheckoutApi, createWebhookApi } from "./checkout.mjs";
import { createInvitationApi } from "./invitations.mjs";
import { createEditorApi } from "./editor.mjs";
import { createMediaApi } from "./media.mjs";
import { createPublicationApi } from "./publication.mjs";
import { createPreviewApi } from "./public-invitation.mjs";
import { createExtensionApi } from "./extension.mjs";
import { createRefundApi } from "./refunds.mjs";
import { createOrderApi } from "./orders.mjs";
import { createCartApi } from "./cart.mjs";

// Customer API (/api/user/…). Modules are added per User Backend PRD section.
export const handleUser = createUserHandler(services => ({
  profile: createProfileApi(services),
  checkout: createCheckoutApi(services),
  orders: createOrderApi(services),
  cart: createCartApi(services),
  invitations: createInvitationApi(services),
  editor: createEditorApi(services),
  media: createMediaApi(services),
  publication: createPublicationApi(services),
  preview: createPreviewApi(services),
  extension: createExtensionApi(services),
  refunds: createRefundApi(services),
}), "user-api");

// Payment gateway notifications (/api/webhooks/…): no user session, verified per gateway.
export const handleWebhook = createUserHandler(services => ({ midtrans: createWebhookApi(services) }), "webhooks");
