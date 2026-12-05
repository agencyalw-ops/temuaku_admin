import { handleWorker } from "@/lib/server/user-api/worker-runtime";

// Internal maintenance worker (User Backend PRD §16). Protected by USER_WORKER_SECRET (or CRON_SECRET); not part of
// the customer API.
export { handleWorker as GET, handleWorker as POST };

// Room for the preview-shot step (headless Chromium) inside the 50 s job budget.
export const maxDuration = 60;
