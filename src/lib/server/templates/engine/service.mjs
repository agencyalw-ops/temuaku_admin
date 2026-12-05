import { z } from "zod";
import { buckets } from "../../storage/config.mjs";
import { customerMediaKey } from "../../storage/objects.mjs";
import { EngineError, customerFields, personalize, previewContext } from "./manifest.mjs";
import { checkedStorageUrl, createPackageLoader } from "./package.mjs";
import { renderDocument } from "./render.mjs";

// Marker for one value of the "Coba edit" document; the browser replaces it. Safe in text and attribute values.
export const tryOnToken = name => "@@tmk:" + name + "@@";

const idSchema = z.uuid();
const slugSchema = z.string().max(120).regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/);
const published = new Set(["PUBLISHED", "RETIRED"]);

function unavailable() {
  return new EngineError("NOT_FOUND", "Undangan atau template tidak tersedia.");
}

function trustedOrigin(value) {
  const url = URL.parse(value);
  const localHttp = url?.protocol === "http:" && ["localhost", "127.0.0.1"].includes(url.hostname);
  if (!url || (!localHttp && url.protocol !== "https:") || url.username || url.password || url.hash || url.search || url.pathname !== "/") {
    throw new Error("Origin Storage engine tidak valid.");
  }
  return url.origin;
}

function timestamp(value) {
  if (typeof value !== "string" && !(value instanceof Date)) return NaN;
  return new Date(value).getTime();
}

function homepage(value) {
  const url = URL.parse(value);
  if (!url || !["http:", "https:"].includes(url.protocol) || url.username || url.password || url.hash) {
    throw new Error("URL beranda undangan tidak valid.");
  }
  return url.href;
}

async function authorizedMedia({ storage, origin, resolveMedia, invitation, fileId, kind, signedTtl }) {
  const request = { ownerId: invitation.ownerId, invitationId: invitation.id, kind, fileId };
  const key = customerMediaKey(request.ownerId, request.invitationId, request.kind, request.fileId);
  const record = await resolveMedia(request);
  if (!record || record.ownerId !== request.ownerId || record.invitationId !== request.invitationId ||
      record.fileId !== fileId || record.kind !== kind || record.bucket !== buckets.media || record.key !== key) {
    throw new EngineError("MEDIA_UNAVAILABLE", "Media undangan tidak tersedia.");
  }
  if (kind === "music") {
    let size;
    let limit;
    try {
      const validSize = typeof record.size === "number" ? Number.isSafeInteger(record.size)
        : typeof record.size === "bigint" || (typeof record.size === "string" && /^\d+$/.test(record.size));
      const validLimit = typeof invitation.maxMusicBytes === "number" ? Number.isSafeInteger(invitation.maxMusicBytes)
        : typeof invitation.maxMusicBytes === "bigint" || (typeof invitation.maxMusicBytes === "string" && /^\d+$/.test(invitation.maxMusicBytes));
      if (!validSize || !validLimit) throw new TypeError();
      size = BigInt(record.size);
      limit = BigInt(invitation.maxMusicBytes);
    } catch {
      throw new EngineError("BUNDLE_LIMIT", "Batas musik undangan tidak valid.");
    }
    if (size < 1n || size > limit) throw new EngineError("BUNDLE_LIMIT", "Ukuran musik melebihi batas paket.");
  }
  return checkedStorageUrl(await storage.createSignedDownloadUrl(buckets.media, key, signedTtl), origin, "sign", buckets.media, key);
}

export function createTemplateEngine({ storage, storageUrl, limits, loadVersion, requireAdmin }) {
  const origin = trustedOrigin(storageUrl);
  const load = createPackageLoader({ storage, limits, origin });

  async function versionFor(id, publicOnly, sectionKey) {
    if (!idSchema.safeParse(id).success) throw unavailable();
    const snapshot = await loadVersion(id);
    if (!snapshot || snapshot.id !== id || (publicOnly && !published.has(snapshot.status))) throw unavailable();
    if (sectionKey !== undefined && !snapshot.sections.some(section => section.key === sectionKey)) {
      throw new EngineError("SECTION_NOT_FOUND", "Bagian template tidak tersedia.");
    }
    return load(snapshot, sectionKey);
  }

  // Personalized render shared by the public page and the owner's private preview. Customer media are resolved only
  // through verified invitation_media rows and served with short-lived signed URLs.
  async function renderPersonalized(invitation, { draft, mode, signedTtl, resolveMedia, frameAncestors = [] }) {
    const information = await versionFor(invitation.versionId, true);
    const context = personalize(information.manifest, invitation.values, {
      draft, maxPhotos: invitation.maxPhotos, maxMusicBytes: invitation.maxMusicBytes,
    });
    const media = new Map();
    for (const fileId of context.photoIds) {
      media.set(fileId, await authorizedMedia({ storage, origin, resolveMedia, invitation, fileId, kind: "photos", signedTtl }));
    }
    const musicId = context.audioIds[0];
    const music = musicId
      ? await authorizedMedia({ storage, origin, resolveMedia, invitation, fileId: musicId, kind: "music", signedTtl })
      : null;
    const photos = new Map([...context.photos].map(([field, ids]) => [field, ids.map(id => media.get(id))]));
    const gallery = [...new Set(information.manifest.fields
      .filter(field => field.type === "images").flatMap(field => photos.get(field.key) ?? []))];
    return renderDocument(information, {
      origin, mode, frameAncestors,
      hiddenSections: Array.isArray(invitation.hiddenSections) ? invitation.hiddenSections : [],
      context: { ...context, photos, gallery, music },
    });
  }

  return {
    async preview(actorId, versionId, sectionKey) {
      await requireAdmin(actorId);
      const information = await versionFor(versionId, false, sectionKey);
      return renderDocument(information, {
        sectionKey, hiddenSections: [], origin, mode: "preview", context: previewContext(information),
      });
    },

    // User Backend PRD §05: public demo of a published version with sample data. No invitation is created. Optional
    // demo text (e.g. the couple names) is ephemeral, limited to the manifest text fields, and escaped by the renderer.
    async demo(versionId, { values = {}, frameAncestors = [] } = {}) {
      const information = await versionFor(versionId, true);
      const sample = previewContext(information);
      for (const definition of information.manifest.fields) {
        const value = values[definition.key];
        if (definition.type !== "text" || typeof value !== "string") continue;
        const text = value.trim().slice(0, Math.min(definition.maxLength ?? 80, 80));
        if (text) sample.text.set(definition.key, text);
      }
      return renderDocument(information, {
        hiddenSections: [], origin, mode: "demo", frameAncestors, context: sample,
      });
    },

    // "Coba edit" before purchase. The visitor's values never leave the browser: this renders the public demo once
    // with markers (tryOnToken) in place of every field value, photo, the countdown date, the Maps link and the gallery.
    // The browser replaces the markers itself (escaped) and shows the result in a sandboxed srcdoc frame. defaults are
    // the sample values for markers the visitor leaves empty. The document carries a watermark.
    async tryOnShell(versionId) {
      const information = await versionFor(versionId, true);
      const sample = previewContext(information);
      const defaults = {
        text: {}, photos: {}, gallery: sample.gallery, eventDateIso: sample.eventDate, maps: sample.maps,
      };
      const context = { ...sample, text: new Map(sample.text), photos: new Map(sample.photos) };
      for (const definition of customerFields(information.manifest)) {
        if (["image", "images"].includes(definition.type)) {
          // Default: the sample photo, or for a design slot the template's own image.
          defaults.photos[definition.key] = sample.photos.get(definition.key)?.[0] ?? information.imageUrls.get(definition.key) ?? null;
          if (definition.type === "image") context.photos.set(definition.key, [tryOnToken("p:" + definition.key)]);
        } else if (definition.type !== "audio") {
          defaults.text[definition.key] = sample.text.get(definition.key) ?? "";
          context.text.set(definition.key, tryOnToken("t:" + definition.key));
        }
      }
      context.text.set("event_date_iso", tryOnToken("event_date_iso"));
      context.eventDate = tryOnToken("event_date_iso");
      context.maps = tryOnToken("maps");
      context.gallery = [tryOnToken("gallery")];
      const document = renderDocument(information, {
        hiddenSections: [], origin, mode: "demo", dataImages: true,
        watermark: "Pratinjau Coba Edit · terbitkan undangan setelah membeli di Temuaku",
        context,
      });
      return { html: document.html, defaults };
    },

    // User Backend PRD §11: private owner preview of the saved draft (required fields may still be empty). The caller
    // has already checked ownership; the document may be framed by the customer app origins only.
    async ownerPreview(invitation, { resolveMedia, frameAncestors = [] }) {
      if (!idSchema.safeParse(invitation?.id).success || !idSchema.safeParse(invitation.ownerId).success) throw unavailable();
      return renderPersonalized(invitation, { draft: true, mode: "preview", signedTtl: 300, resolveMedia, frameAncestors });
    },

    publicRenderer({ resolveInvitation, verifyPassword, resolveMedia, homeUrl, now = Date.now }) {
      const redirect = homepage(homeUrl);
      return async function renderInvitation({ slug, password }) {
        if (!slugSchema.safeParse(slug).success) throw unavailable();
        const invitation = await resolveInvitation(slug);
        if (!invitation || invitation.slug !== slug || invitation.status !== "PUBLISHED" ||
            invitation.isPublic !== true || invitation.ownerActive !== true || typeof invitation.passwordRequired !== "boolean" ||
            !idSchema.safeParse(invitation.id).success || !idSchema.safeParse(invitation.ownerId).success) throw unavailable();

        const expiresAt = timestamp(invitation.expiresAt);
        const startsAt = timestamp(invitation.publishedAt);
        const current = now();
        if (!Number.isFinite(expiresAt) || !Number.isFinite(startsAt) || startsAt > current || expiresAt <= startsAt) throw unavailable();
        if (expiresAt <= current) return { kind: "redirect", location: redirect };
        if (invitation.passwordRequired) {
          if (typeof password !== "string" || !password || password.length > 1024 ||
              typeof verifyPassword !== "function" || (await verifyPassword(invitation.id, password)) !== true) {
            throw new EngineError("PASSWORD_REQUIRED", "Masukkan kata sandi undangan.");
          }
        }

        const remaining = Math.floor((expiresAt - now()) / 1000);
        if (remaining < 1) return { kind: "redirect", location: redirect };
        const document = await renderPersonalized(invitation, { draft: false, mode: "public", signedTtl: Math.min(remaining, 300), resolveMedia });
        if (expiresAt <= now()) return { kind: "redirect", location: redirect };
        return { kind: "document", ...document };
      };
    },
  };
}
