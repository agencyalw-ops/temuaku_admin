import "server-only";
import { createUserHandler } from "./runtime";

// Customer API (/api/user/…). Modules are added per User Backend PRD section.
export const handleUser = createUserHandler(() => ({}), "user-api");
