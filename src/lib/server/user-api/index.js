import "server-only";
import { createUserHandler } from "./runtime";
import { createProfileApi } from "./profile.mjs";
import { createCheckoutApi, createWebhookApi } from "./checkout.mjs";

// Customer API (/api/user/…). Modules are added per User Backend PRD section.
export const handleUser = createUserHandler(services => ({
  profile: createProfileApi(services),
  checkout: createCheckoutApi(services),
}), "user-api");

// Payment gateway notifications (/api/webhooks/…): no user session, verified per gateway.
export const handleWebhook = createUserHandler(services => ({ midtrans: createWebhookApi(services) }), "webhooks");
