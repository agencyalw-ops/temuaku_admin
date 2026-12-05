// User Backend PRD §08: invitation editor and personalization.
// The editor schema is generated from the pinned version's manifest v2; customers can only set manifest fields and
// toggle optional sections. Values are validated with the same field rules the renderer uses. Media fields accept
// only ids of verified media attached to this invitation (never URLs). Saves use optimistic concurrency on
// invitations.revision; a stale revision is rejected with 409 and nothing is overwritten.
import { z } from "zod";
import { readJson } from "../admin-api/http.mjs";
import { customerFields, fieldSchema, parseManifest, personalize } from "../templates/engine/manifest.mjs";
import { UserError, ok, route } from "./http.mjs";
import { invitationActions, ownedInvitation } from "./invitations.mjs";

const contentInput = z.strictObject({
  revision: z.number().int().min(0),
  personalization: z.record(z.string(), z.unknown()).optional(),
  sectionPreferences: z.record(z.string(), z.boolean()).optional(),
}).refine(value => value.personalization !== undefined || value.sectionPreferences !== undefined);
const resetInput = z.strictObject({ revision: z.number().int().min(0), confirm: z.literal(true) });

const markup = /<\s*[a-z!/?]/i;
const controls = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/;
const mediaTypes = { image: "PHOTO", images: "PHOTO", audio: "MUSIC" };

export async function loadManifest(db, versionId) {
  const { rows: [version] } = await db.query("SELECT manifest FROM public.template_versions WHERE id=$1", [versionId]);
  return parseManifest(version.manifest);
}

export async function attachedMedia(db, invitationId) {
  const { rows } = await db.query(
    `SELECT id, media_type, section_key, mime_type, file_size, created_at FROM public.invitation_media
     WHERE invitation_id=$1 ORDER BY created_at, id`, [invitationId],
  );
  return rows;
}

export function editorFields(manifest) {
  return customerFields(manifest).map(field => ({
    key: field.key, type: field.type, label: field.label ?? field.key, required: field.required,
    ...(field.maxLength && { maxLength: field.maxLength }), ...(field.maxItems && { maxItems: field.maxItems }),
    ...(mediaTypes[field.type] && { mediaType: mediaTypes[field.type] }), ...(field.designSlot && { designSlot: field.designSlot }),
  }));
}

export function editorSections(manifest, preferences = {}) {
  return manifest.sections.filter(section => section.enabled).sort((a, b) => a.order - b.order)
    .map(section => ({ key: section.key, order: section.order, required: section.required,
      visible: section.required || preferences[section.key] !== false }));
}

// Draft validation: every provided value must be valid; required fields may still be missing. Empty values remove the
// key. Returns the normalized values and field errors.
export function validateContent(manifest, { personalization, sectionPreferences }, media) {
  const errors = {};
  const result = {};
  if (personalization !== undefined) {
    const definitions = new Map(customerFields(manifest).map(field => [field.key, field]));
    const byId = new Map(media.map(item => [item.id, item.media_type]));
    result.personalization = {};
    for (const [key, raw] of Object.entries(personalization)) {
      const definition = definitions.get(key);
      if (!definition) { errors["personalization." + key] = "Bidang tidak dikenal untuk template ini."; continue; }
      const value = typeof raw === "string" ? raw.trim() : raw;
      if (value === null || value === "" || (Array.isArray(value) && value.length === 0)) continue;
      if (typeof value === "string" && (markup.test(value) || controls.test(value) || (definition.type === "text" && /[\r\n]/.test(value)))) {
        errors["personalization." + key] = "Gunakan teks biasa tanpa kode HTML atau karakter kontrol.";
        continue;
      }
      const parsed = fieldSchema({ ...definition, required: false }).safeParse(value);
      if (!parsed.success) { errors["personalization." + key] = "Periksa nilai bidang ini."; continue; }
      const expected = mediaTypes[definition.type];
      if (expected) {
        const ids = Array.isArray(value) ? value : [value];
        if (new Set(ids).size !== ids.length || ids.some(id => byId.get(id) !== expected)) {
          errors["personalization." + key] = "Pilih media yang sudah diunggah ke undangan ini.";
          continue;
        }
      }
      result.personalization[key] = value;
    }
  }
  if (sectionPreferences !== undefined) {
    const sections = new Map(manifest.sections.filter(section => section.enabled).map(section => [section.key, section]));
    result.sectionPreferences = {};
    for (const [key, visible] of Object.entries(sectionPreferences)) {
      const section = sections.get(key);
      if (!section) errors["sectionPreferences." + key] = "Bagian tidak dikenal untuk template ini.";
      else if (section.required && !visible) errors["sectionPreferences." + key] = "Bagian wajib tidak dapat disembunyikan.";
      else result.sectionPreferences[key] = visible;
    }
  }
  if (Object.keys(errors).length) throw new UserError("INVALID_CONTENT", "Beberapa isian belum valid.", errors);
  return result;
}

// Complete validation before publication: required fields, required media and location, bundle limits.
export function publicationIssues(manifest, personalization, media, { maxPhotos, maxMusicBytes }) {
  const issues = {};
  for (const field of customerFields(manifest)) {
    const value = personalization[field.key];
    if (field.required && (value === undefined || value === "" || (Array.isArray(value) && !value.length))) {
      issues["personalization." + field.key] = (field.label ?? field.key) + " wajib diisi sebelum terbit.";
    }
  }
  if (!Object.keys(issues).length) {
    try {
      validateContent(manifest, { personalization }, media);
      personalize(manifest, personalization, { maxPhotos, maxMusicBytes: Number(maxMusicBytes) });
    } catch (error) {
      if (error.fields) Object.assign(issues, error.fields);
      else issues.personalization = "Isian undangan belum lengkap atau melebihi batas paket.";
    }
  }
  return issues;
}

function derived(manifest, personalization) {
  try {
    const context = personalize(manifest, personalization, { draft: true, maxPhotos: 1000, maxMusicBytes: 1 });
    return { eventDateIso: context.eventDate, mapsUrl: context.maps };
  } catch {
    return { eventDateIso: null, mapsUrl: null };
  }
}

export async function editorState(db, row) {
  const manifest = await loadManifest(db, row.template_version_id);
  const media = await attachedMedia(db, row.id);
  const { state, actions } = invitationActions(row);
  const limits = { maxPhotos: row.max_photos_snapshot, maxMusicBytes: String(row.max_music_size_snapshot) };
  const issues = publicationIssues(manifest, row.personalization, media, { maxPhotos: limits.maxPhotos, maxMusicBytes: limits.maxMusicBytes });
  return {
    invitationId: row.id, revision: row.revision, state, actions,
    // slug: lets the frontend offer the visitor's "Coba edit" values kept on this device for the same template.
    template: { name: row.template_name_snapshot, versionId: row.template_version_id, slug: row.template_slug },
    limits: { ...limits, photosUsed: media.filter(item => item.media_type === "PHOTO").length,
      musicUsed: media.filter(item => item.media_type === "MUSIC").length },
    fields: editorFields(manifest),
    sections: editorSections(manifest, row.section_preferences),
    components: manifest.components,
    // Design image slots: replaceable through the matching image field (fields[].designSlot); empty keeps the design.
    templateImages: manifest.images.slots.map(slot => ({ slot: slot.slot, key: slot.key, readOnly: false })),
    values: row.personalization, sectionPreferences: row.section_preferences,
    media: media.map(item => ({ id: item.id, type: item.media_type, slotKey: item.section_key, mimeType: item.mime_type,
      size: String(item.file_size), createdAt: item.created_at })),
    derived: derived(manifest, row.personalization),
    completeness: { ready: Object.keys(issues).length === 0, issues },
  };
}

async function save(db, actor, id, expected, changes) {
  const row = await ownedInvitation(db, actor.id, id, { lock: true });
  const { actions } = invitationActions(row);
  if (!actions.edit.allowed) throw new UserError("INVALID_STATE", actions.edit.message);
  if (row.revision !== expected) {
    throw new UserError("STALE_REVISION", "Undangan sudah berubah di tempat lain. Muat ulang untuk melihat versi terbaru.", { revision: String(row.revision) });
  }
  await db.query(
    `UPDATE public.invitations SET personalization=coalesce($3::jsonb, personalization),
       section_preferences=coalesce($4::jsonb, section_preferences), updated_at=clock_timestamp()
     WHERE id=$1 AND revision=$2`,
    [id, expected, changes.personalization === undefined ? null : JSON.stringify(changes.personalization),
      changes.sectionPreferences === undefined ? null : JSON.stringify(changes.sectionPreferences)],
  );
  return editorState(db, await ownedInvitation(db, actor.id, id));
}

export function createEditorApi({ transact }) {
  return {
    routes: [
      route("GET", "invitations/:id/editor", async ({ actor, params }) =>
        ok(await transact(async db => editorState(db, await ownedInvitation(db, actor.id, params.id))))),

      // Replaces personalization and/or section preferences (whole objects) at the expected revision.
      route("PATCH", "invitations/:id/content", async ({ request, actor, params }) => {
        const input = await readJson(request, contentInput, { limit: 64 * 1024 });
        return ok(await transact(async db => {
          const row = await ownedInvitation(db, actor.id, params.id);
          const manifest = await loadManifest(db, row.template_version_id);
          const changes = validateContent(manifest, input, await attachedMedia(db, row.id));
          return save(db, actor, params.id, input.revision, changes);
        }));
      }, { limit: { group: "editor", max: 60 } }),

      // Reset to the manifest defaults (empty values, all optional sections visible). Uploaded media stay attached
      // and can be removed separately; nothing is deleted from Storage here.
      route("POST", "invitations/:id/reset", async ({ request, actor, params }) => {
        const input = await readJson(request, resetInput, { limit: 1024 });
        return ok(await transact(db => save(db, actor, params.id, input.revision, { personalization: {}, sectionPreferences: {} })));
      }, { limit: { group: "editor", max: 60 } }),
    ],
  };
}
