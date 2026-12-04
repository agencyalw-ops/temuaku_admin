import "server-only";
import { createUserHandler } from "./runtime";
import { createProfileApi } from "./profile.mjs";

// Customer API (/api/user/…). Modules are added per User Backend PRD section.
export const handleUser = createUserHandler(services => ({
  profile: createProfileApi(services),
}), "user-api");
