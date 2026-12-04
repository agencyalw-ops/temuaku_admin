// Customer API routes (/api/user/…). Each PRD module contributes its routes; handlers stay thin and call services.
import { ok, route } from "./http.mjs";

export function createUserRoutes(modules = {}) {
  return [
    route("GET", "health", () => ok({ status: "ok", serverNow: new Date().toISOString() }), { auth: "none" }),
    ...Object.values(modules).flatMap(module => module.routes ?? []),
  ];
}
