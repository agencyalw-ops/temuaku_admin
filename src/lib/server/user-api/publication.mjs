// User Backend PRD §10: publish, unpublish, trash and restore.
// Every action re-reads the invitation under lock, checks the derived action rules, then calls the database function
// that re-validates the same rules (single source of truth for concurrent requests). Publishing also requires the
// expected editor revision and complete content (publicationIssues). The first publication reserves the permanent slug
// from the couple names and starts the paid duration; later publications reuse slug and expiry. Public delivery is
// rendered per request (§11), so state changes are visible immediately without cache invalidation.
import { z } from "zod";
import { readJson } from "../admin-api/http.mjs";
import { requireVerified } from "./auth.mjs";
import { attachedMedia, loadManifest, publicationIssues } from "./editor.mjs";
import { UserError, ok, route } from "./http.mjs";
import { idempotencyKey, readIdempotencyKey, withIdempotency } from "./idempotency.mjs";
import { coupleNames, invitationActions, invitationView, ownedInvitation } from "./invitations.mjs";
import { slugBase } from "./slug.mjs";

const publishInput = z.strictObject({ revision: z.number().int().min(0), idempotencyKey: idempotencyKey.optional() });
const confirmInput = z.strictObject({ confirm: z.literal(true) });

function allowed(row, action) {
  const rule = invitationActions(row).actions[action];
  if (!rule.allowed) throw new UserError("INVALID_STATE", rule.message, { action: rule.reason });
}

export function createPublicationApi({ transact, publicUrl }) {
  const view = async (db, actor, id) => invitationView(await ownedInvitation(db, actor.id, id), { publicUrl });

  async function publish(db, actor, id, revision) {
    const row = await ownedInvitation(db, actor.id, id, { lock: true });
    allowed(row, "publish");
    if (row.revision !== revision) {
      throw new UserError("STALE_REVISION", "Undangan sudah berubah. Muat ulang sebelum menerbitkan.", { revision: String(row.revision) });
    }
    const manifest = await loadManifest(db, row.template_version_id);
    const issues = publicationIssues(manifest, row.personalization ?? {}, await attachedMedia(db, row.id),
      { maxPhotos: row.max_photos_snapshot, maxMusicBytes: String(row.max_music_size_snapshot) });
    if (Object.keys(issues).length) throw new UserError("INVALID_CONTENT", "Lengkapi undangan sebelum diterbitkan.", issues);
    await db.query("SELECT public.publish_invitation($1, $2, clock_timestamp(), $3)", [row.id, actor.id, slugBase(coupleNames(row.personalization))]);
    return view(db, actor, row.id);
  }

  return {
    routes: [
      // Optional idempotencyKey (body or Idempotency-Key header): a retried publish returns the first response.
      route("POST", "invitations/:id/publish", async ({ request, actor, params }) => {
        requireVerified(actor);
        const input = await readJson(request, publishInput, { limit: 1024 });
        const header = request.headers.get("Idempotency-Key");
        if (input.idempotencyKey === undefined && header === null) return ok(await transact(db => publish(db, actor, params.id, input.revision)));
        const key = readIdempotencyKey(request, input.idempotencyKey);
        const { result } = await transact(db => withIdempotency(db,
          { scope: actor.id, operation: "publish:" + params.id, key, payload: { revision: input.revision } },
          () => publish(db, actor, params.id, input.revision)));
        return ok(result);
      }, { limit: { group: "publish", max: 20 } }),

      // Hides the public link; the paid duration keeps running.
      route("POST", "invitations/:id/unpublish", async ({ actor, params }) => ok(await transact(async db => {
        const row = await ownedInvitation(db, actor.id, params.id, { lock: true });
        allowed(row, "unpublish");
        await db.query("SELECT public.unpublish_invitation($1, $2)", [row.id, actor.id]);
        return view(db, actor, row.id);
      })), { limit: { group: "publish", max: 20 } }),

      route("POST", "invitations/:id/trash", async ({ request, actor, params }) => {
        await readJson(request, confirmInput, { limit: 256 });
        return ok(await transact(async db => {
          const row = await ownedInvitation(db, actor.id, params.id, { lock: true });
          allowed(row, "trash");
          await db.query("SELECT public.trash_invitation($1, $2)", [row.id, actor.id]);
          return view(db, actor, row.id);
        }));
      }, { limit: { group: "publish", max: 20 } }),

      // Restored invitations keep their original expiry and return unpublished.
      route("POST", "invitations/:id/restore", async ({ actor, params }) => ok(await transact(async db => {
        const row = await ownedInvitation(db, actor.id, params.id, { lock: true });
        allowed(row, "restore");
        await db.query("SELECT public.restore_invitation($1, $2)", [row.id, actor.id]);
        return view(db, actor, row.id);
      })), { limit: { group: "publish", max: 20 } }),
    ],
  };
}
