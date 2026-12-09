// User Backend PRD §11: public invitation pages (/{slug}) and the owner's private preview.
// - The gate is evaluated on every request from the database row and the server clock: only a published, not trashed,
//   not refunded/purged invitation of an active owner renders. Expired links (even before the expiry job runs)
//   redirect to the homepage; every other hidden state gets the same generic "unavailable" page, so the response
//   does not reveal whether a slug exists, is unpublished, trashed or suspended.
// - Rendering reuses the admin template engine (pinned version, sanitized sections, trusted components). Customer media
//   come only from verified invitation_media rows, signed for at most 5 minutes. Output is personalized: no-store,
//   noindex, never shared between users.
// - Password protection is not implemented (PRD §21 open decision); passwordRequired is always false and the UI must
//   not offer it.
// - Owner preview: the editor asks for a short-lived signed link (GET /api/user/invitations/[id]/preview) (HMAC, 10 minutes) because an iframe cannot send the
//   bearer token. The link re-checks ownership and state on every load and can only be framed by the customer app.
import { createHmac, timingSafeEqual } from "node:crypto";
import { z } from "zod";
import { UserError, clientKey, ok, route } from "./http.mjs";
import { invitationActions, invitationSelect, ownedInvitation } from "./invitations.mjs";
import { isPublicSlug } from "./slug.mjs";

const time = value => value ? new Date(value).getTime() : NaN;

export const publicInvitationQuery = `
  SELECT i.id, i.slug, i.user_id, i.status, i.is_published, i.deleted_at, i.first_published_at, i.expired_at,
    i.template_version_id, i.personalization, i.section_preferences, o.max_photos_snapshot, o.max_music_size_snapshot,
    p.status AS owner_status, mo.contact_id AS manual_contact_id
  FROM public.invitations i
  JOIN public.orders o ON o.id = i.initial_order_id
  LEFT JOIN public.profiles p ON p.id = i.user_id
  LEFT JOIN public.manual_orders mo ON mo.order_id = i.initial_order_id
  WHERE i.slug = $1`;

const hiddenSections = preferences => Object.entries(preferences ?? {}).filter(([, visible]) => visible === false).map(([key]) => key);

// A guest invitation of a WhatsApp order (Assisted Order PRD v1.4) has no account: its media owner is the order
// contact (see public.invitation_media_owner) and there is no account that could be suspended.
export function engineInvitation(row, status) {
  return {
    id: row.id, slug: row.slug, ownerId: row.user_id ?? row.manual_contact_id, versionId: row.template_version_id, status,
    isPublic: true, ownerActive: row.user_id ? row.owner_status === "ACTIVE" : Boolean(row.manual_contact_id), passwordRequired: false,
    publishedAt: row.first_published_at, expiresAt: row.expired_at,
    values: row.personalization ?? {}, hiddenSections: hiddenSections(row.section_preferences),
    maxPhotos: row.max_photos_snapshot, maxMusicBytes: String(row.max_music_size_snapshot),
  };
}

// Maps a row to the engine's public contract, or null when the page must look unavailable.
export function publicInvitation(row, now = Date.now()) {
  if (!(row?.user_id || row?.manual_contact_id) || row?.deleted_at || !row.first_published_at || !["ACTIVE", "EXPIRED"].includes(row.status)) return null;
  const expired = row.status === "EXPIRED" || time(row.expired_at) <= now;
  // Expired links still resolve so the engine can redirect them to the homepage.
  if (!expired && !row.is_published) return null;
  return engineInvitation(row, "PUBLISHED");
}

// Media lookup for the engine: only verified rows attached to this invitation.
export function mediaResolver(db) {
  return async ({ invitationId, fileId }) => {
    if (!z.uuid().safeParse(fileId).success) return null;
    const { rows: [item] } = await db.query(
      `SELECT m.id, m.bucket, m.object_key, m.media_type, m.file_size, public.invitation_media_owner(m.invitation_id) AS owner_id
       FROM public.invitation_media m WHERE m.id=$1 AND m.invitation_id=$2`, [fileId, invitationId],
    );
    return item ? { ownerId: item.owner_id, invitationId, fileId: item.id, kind: item.media_type === "PHOTO" ? "photos" : "music",
      bucket: item.bucket, key: item.object_key, size: String(item.file_size) } : null;
  };
}

const pageCsp = "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";
const escapeHtml = value => String(value).replace(/[&<>"']/g, character => "&#" + character.charCodeAt(0) + ";");

// Generic page for every non-public state (and for errors), without details.
export function messagePage(status, { title, message, homeUrl }) {
  const html = `<!doctype html><html lang="id"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex,nofollow,noimageindex"><title>${escapeHtml(title)}</title><style>body{font-family:system-ui,sans-serif;display:grid;place-items:center;min-height:100vh;margin:0;background:#faf7f2;color:#3b3127}main{max-width:28rem;padding:2rem;text-align:center}a{color:#8a5a2b}</style></head><body><main><h1>${escapeHtml(title)}</h1><p>${escapeHtml(message)}</p>${homeUrl ? `<p><a href="${escapeHtml(homeUrl)}">Kembali ke beranda Temuaku</a></p>` : ""}</main></body></html>`;
  return new Response(html, { status, headers: {
    "Content-Type": "text/html; charset=utf-8", "Cache-Control": "private, no-store", "Content-Security-Policy": pageCsp,
    "X-Robots-Tag": "noindex, nofollow, noimageindex", "Referrer-Policy": "no-referrer", "X-Content-Type-Options": "nosniff",
  } });
}

const unavailableText = { title: "Undangan tidak tersedia", message: "Tautan undangan ini tidak aktif atau tidak ditemukan." };
const failureText = { title: "Undangan sedang tidak dapat dibuka", message: "Silakan coba beberapa saat lagi." };

// engine: createTemplateEngine(...). limiter(key, max) -> boolean (shared rate limit).
export function createPublicInvitationHandler({ db, engine, homeUrl, limiter, log = console }) {
  const render = engine.publicRenderer({
    resolveInvitation: async slug => publicInvitation((await db.query(publicInvitationQuery, [slug])).rows[0]),
    resolveMedia: mediaResolver(db),
    homeUrl,
  });
  return async function handlePublicInvitation(request, slug) {
    if (!isPublicSlug(slug)) return messagePage(404, { ...unavailableText, homeUrl });
    if (limiter && !(await limiter("public-invitation:" + clientKey(request), 120).catch(() => true))) {
      return messagePage(429, { title: "Terlalu banyak permintaan", message: "Coba lagi dalam satu menit.", homeUrl });
    }
    try {
      const result = await render({ slug });
      if (result.kind === "redirect") {
        return new Response(null, { status: 302, headers: { Location: result.location, "Cache-Control": "private, no-store", "X-Robots-Tag": "noindex, nofollow, noimageindex" } });
      }
      return new Response(result.html, { status: 200, headers: result.headers });
    } catch (error) {
      if (error?.code === "NOT_FOUND") return messagePage(404, { ...unavailableText, homeUrl });
      log.error("public invitation render failed", { slug, code: error?.code, message: error?.message });
      return messagePage(503, { ...failureText, homeUrl });
    }
  };
}

// Signed preview links: base64url(JSON {i, u, e}) + "." + HMAC-SHA256.
export function createPreviewTokens(secret, { ttlSeconds = 600, now = Date.now } = {}) {
  if (typeof secret !== "string" || secret.length < 32) throw new Error("Secret preview minimal 32 karakter.");
  const sign = body => createHmac("sha256", secret).update("temuaku-preview|" + body).digest("base64url");
  return {
    issue(invitationId, userId) {
      const expires = Math.floor(now() / 1000) + ttlSeconds;
      const body = Buffer.from(JSON.stringify({ i: invitationId, u: userId, e: expires })).toString("base64url");
      return { token: body + "." + sign(body), expiresAt: new Date(expires * 1000).toISOString() };
    },
    verify(token) {
      if (typeof token !== "string" || token.length > 512) return null;
      const [body, signature, extra] = token.split(".");
      if (!body || !signature || extra !== undefined) return null;
      const expected = Buffer.from(sign(body));
      const given = Buffer.from(signature);
      if (expected.length !== given.length || !timingSafeEqual(expected, given)) return null;
      try {
        const { i, u, e } = JSON.parse(Buffer.from(body, "base64url").toString("utf8"));
        if (!z.uuid().safeParse(i).success || !z.uuid().safeParse(u).success || !Number.isInteger(e) || e * 1000 <= now()) return null;
        return { invitationId: i, userId: u };
      } catch {
        return null;
      }
    },
  };
}

// Customer API: GET invitations/:id/preview -> { url, expiresAt } (a fresh signed link each time).
export function createPreviewApi({ transact, previewTokens, apiOrigin }) {
  return {
    routes: [
      route("GET", "invitations/:id/preview", async ({ actor, params }) => ok(await transact(async db => {
        const row = await ownedInvitation(db, actor.id, params.id);
        const rule = invitationActions(row).actions.preview;
        if (!rule.allowed) throw new UserError("INVALID_STATE", rule.message, { action: rule.reason });
        const { token, expiresAt } = previewTokens.issue(row.id, actor.id);
        return { url: apiOrigin + "/api/preview/" + token, expiresAt };
      })), { limit: { group: "preview", max: 30 } }),
    ],
  };
}

// GET /api/preview/[token]: renders the saved draft for its owner inside the customer app.
export function createPreviewHandler({ transact, engine, previewTokens, frameAncestors, homeUrl, log = console }) {
  return async function handlePreview(token) {
    const claim = previewTokens.verify(token);
    if (!claim) return messagePage(404, { title: "Pratinjau kedaluwarsa", message: "Buka ulang pratinjau dari editor.", homeUrl });
    try {
      return await transact(async db => {
        const row = await ownedInvitation(db, claim.userId, claim.invitationId);
        const { rows: [owner] } = await db.query("SELECT status FROM public.profiles WHERE id=$1", [claim.userId]);
        if (owner?.status !== "ACTIVE" || !invitationActions(row).actions.preview.allowed) {
          return messagePage(404, { title: "Pratinjau tidak tersedia", message: "Undangan ini tidak dapat dipratinjau.", homeUrl });
        }
        const document = await engine.ownerPreview(engineInvitation({ ...row, owner_status: owner.status }, "DRAFT"),
          { resolveMedia: mediaResolver(db), frameAncestors: [...frameAncestors()] });
        return new Response(document.html, { status: 200, headers: document.headers });
      });
    } catch (error) {
      if (error?.code === "NOT_FOUND") return messagePage(404, { title: "Pratinjau tidak tersedia", message: "Undangan tidak ditemukan.", homeUrl });
      log.error("owner preview failed", { code: error?.code, message: error?.message });
      return messagePage(503, { ...failureText, homeUrl });
    }
  };
}

// Assisted Order PRD v1.4 §4 step 7: the review link an admin sends to a WhatsApp customer (who may have no account).
// Signed with its own key, valid for 72 hours, and only while the paid invitation is not published yet: publishing or
// cancelling the order closes the link (the public link replaces it).
export const reviewStates = ["NEW", "IN_PROGRESS", "READY_FOR_REVIEW", "REVISION", "READY_TO_PUBLISH"];

// Origin of every link a customer or guest opens (invitations, review links): the customer domain, which proxies
// these paths to this backend. INVITATION_BASE_URL, else USER_APP_URL, else this backend (APP_ORIGIN).
export function customerOrigin(env) {
  for (const value of [env.INVITATION_BASE_URL, env.USER_APP_URL, env.APP_ORIGIN]) {
    const origin = value ? URL.parse(value.trim())?.origin : null;
    if (origin && origin !== "null") return origin;
  }
  return "";
}

export function createReviewTokens(env) {
  const base = env.USER_PREVIEW_SECRET || createHmac("sha256", env.SUPABASE_SECRET_KEY).update("temuaku-preview-v1").digest("hex");
  return createPreviewTokens(createHmac("sha256", base).update("temuaku-review-v1").digest("hex"), { ttlSeconds: 72 * 3600 });
}

// GET /api/review/[token]: renders the saved draft of a WhatsApp order (token claim: invitation id + order id).
export function createReviewHandler({ transact, engine, reviewTokens, homeUrl, log = console }) {
  const gone = () => messagePage(404, { title: "Pratinjau tidak tersedia",
    message: "Tautan pratinjau ini sudah tidak berlaku. Minta tautan baru ke admin Temuaku.", homeUrl });
  return async function handleReview(token) {
    const claim = reviewTokens.verify(token);
    if (!claim) return gone();
    try {
      return await transact(async db => {
        const { rows: [row] } = await db.query(invitationSelect + " WHERE i.id=$1 AND i.initial_order_id=$2", [claim.invitationId, claim.userId]);
        if (!row) return gone();
        const { rows: [manual] } = await db.query(
          `SELECT m.contact_id, m.production_status, p.status AS owner_status FROM public.manual_orders m
           LEFT JOIN public.profiles p ON p.id=$2 WHERE m.order_id=$1`, [row.initial_order_id, row.user_id]);
        if (!manual || !reviewStates.includes(manual.production_status) || !invitationActions(row).actions.preview.allowed ||
            (row.user_id && manual.owner_status !== "ACTIVE")) return gone();
        const document = await engine.ownerPreview(
          engineInvitation({ ...row, manual_contact_id: manual.contact_id, owner_status: manual.owner_status }, "DRAFT"),
          { resolveMedia: mediaResolver(db) });
        return new Response(document.html, { status: 200, headers: document.headers });
      });
    } catch (error) {
      if (error?.code === "NOT_FOUND") return gone();
      log.error("review preview failed", { code: error?.code, message: error?.message });
      return messagePage(503, { ...failureText, homeUrl });
    }
  };
}
