import { randomUUID } from "node:crypto";
import { z } from "zod";
import { buckets, uploadKinds } from "./config.mjs";

export const uuid = z.uuid();
const slug = z.string().max(80).regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/);
// Customer photo field of the manifest (e.g. groom_photo) that a sample photo stands in for in previews.
export const sampleField = z.string().max(80).regex(/^[a-z][a-z0-9_]*$/);
const sectionMetadata = z.object({
  sectionKey: slug,
  name: z.string().trim().min(1).max(120),
  sectionType: z.enum(["COVER", "COUPLE", "EVENT", "COUNTDOWN", "GALLERY", "LOCATION", "STORY", "CLOSING", "CUSTOM"]),
  sortOrder: z.number().int().positive(),
  required: z.boolean().default(false),
  enabled: z.boolean().default(true),
}).refine(({ required, enabled }) => !required || enabled);
const file = z.object({ size: z.number().int().positive(), mimeType: z.string() });
const upload = z.discriminatedUnion("kind", [
  file.extend({ kind: z.literal("section"), section: sectionMetadata }).strict(),
  file.extend({ kind: z.literal("image"), slot: z.number().int().min(1).max(3) }).strict(),
  file.extend({ kind: z.literal("font"), name: slug }).strict(),
  file.extend({ kind: z.literal("sample"), field: sampleField }).strict(),
  file.extend({ kind: z.literal("css") }).strict(),
  file.extend({ kind: z.literal("manifest") }).strict(),
]);

export class StorageError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

export function parseUpload(input, limits) {
  const result = upload.safeParse(input);
  if (!result.success) throw new StorageError("INVALID_UPLOAD", "Metadata upload tidak valid.");
  const value = result.data;
  if (value.size > limits.maxFileBytes) throw new StorageError("FILE_TOO_LARGE", "Ukuran file melewati batas.");
  if (!uploadKinds[value.kind].types.includes(value.mimeType)) {
    throw new StorageError("INVALID_MIME", "Tipe file tidak didukung untuk upload ini.");
  }
  return value;
}

function targetPath(input) {
  switch (input.kind) {
    case "section": return "sections/" + input.section.sectionKey + ".html";
    case "image": return "image-0" + input.slot + ".webp";
    case "font": return "assets/" + input.name + ".woff2";
    case "sample": return "samples/" + input.field + ".webp";
    case "css": return "style.css";
    case "manifest": return "manifest.json";
  }
}

// Design images (slots 1–3) and sample photos: converted to WebP and stored in the public images bucket.
export const isPicture = input => input.kind === "image" || input.kind === "sample";

export function planObject(session, version, input) {
  const picture = isPicture(input);
  const extension = picture
    ? { "image/webp": "webp", "image/png": "png", "image/jpeg": "jpg" }[input.mimeType]
    : uploadKinds[input.kind].ext;
  return {
    input,
    bucket: picture ? buckets.images : buckets.files,
    key: version.template_id + "/" + version.version + "/" + targetPath(input),
    stagingKey: session.id + "/" + randomUUID() + "." + extension,
  };
}

export function customerMediaKey(userId, invitationId, kind, fileId) {
  const directory = z.enum(["photos", "music"]).parse(kind);
  return [uuid.parse(userId), uuid.parse(invitationId), directory, uuid.parse(fileId)].join("/");
}

export function validateObjectKey(key) {
  if (typeof key !== "string" || key.length > 512 ||
      !key.split("/").every(part => /^[a-zA-Z0-9][a-zA-Z0-9._-]*$/.test(part))) {
    throw new StorageError("INVALID_KEY", "Object key tidak valid.");
  }
  return key;
}
