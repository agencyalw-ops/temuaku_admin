import "server-only";
import { readStorageLimits } from "../storage/config.mjs";
import { postgresTransaction, storagePool } from "../storage/postgres.mjs";
import { createTemplateDraftService } from "./drafts.mjs";

let drafts;

// Callers must supply an actor from a verified server session.
export function getTemplateDraftService() {
  if (!drafts) {
    const { sessionMinutes } = readStorageLimits(process.env);
    drafts = createTemplateDraftService({
      sessionMinutes,
      transact: postgresTransaction(storagePool(process.env)),
    });
  }
  return drafts;
}
