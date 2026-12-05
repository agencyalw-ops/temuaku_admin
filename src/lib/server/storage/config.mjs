import { z } from "zod";

export const buckets = {
  files: "template-files",
  images: "template-images",
  staging: "template-staging",
  media: "invitation-media",
};

export const uploadKinds = {
  section: { ext: "html", types: ["text/html"] },
  css: { ext: "css", types: ["text/css"] },
  manifest: { ext: "json", types: ["application/json"] },
  image: { ext: "webp", types: ["image/webp", "image/jpeg", "image/png"] },
  font: { ext: "woff2", types: ["font/woff2"] },
  sample: { ext: "webp", types: ["image/webp", "image/jpeg", "image/png"] },
};

// Sample photos per version (one per customer photo field of the manifest).
export const maxSamplePhotos = 6;

export const signedUploadLifetimeMs = 2 * 60 * 60 * 1000;
const positiveInteger = z.string().regex(/^[1-9]\d*$/).transform(Number).pipe(z.number().int().positive());

export function readStorageLimits(env) {
  const schema = z.object({
    STORAGE_MAX_FILE_BYTES: positiveInteger,
    STORAGE_MAX_MEDIA_BYTES: positiveInteger,
    STORAGE_MAX_SECTIONS: positiveInteger,
    STORAGE_MAX_FONTS: positiveInteger,
    STORAGE_MAX_IMAGE_WIDTH: positiveInteger,
    STORAGE_MAX_IMAGE_HEIGHT: positiveInteger,
    STORAGE_UPLOAD_SESSION_MINUTES: positiveInteger,
  });
  const result = schema.safeParse(env);
  if (!result.success) throw new Error("Konfigurasi Storage belum valid. Periksa " +
    result.error.issues.map(({ path }) => path.join(".")).join(", "));
  const values = result.data;
  if (values.STORAGE_UPLOAD_SESSION_MINUTES > 2147483647) {
    throw new Error("Masa berlaku sesi upload terlalu besar.");
  }
  return {
    maxFileBytes: values.STORAGE_MAX_FILE_BYTES,
    maxMediaBytes: values.STORAGE_MAX_MEDIA_BYTES,
    maxSections: values.STORAGE_MAX_SECTIONS,
    maxFonts: values.STORAGE_MAX_FONTS,
    maxImageWidth: values.STORAGE_MAX_IMAGE_WIDTH,
    maxImageHeight: values.STORAGE_MAX_IMAGE_HEIGHT,
    sessionMinutes: values.STORAGE_UPLOAD_SESSION_MINUTES,
  };
}

export function bucketDefinitions(limits) {
  const files = ["text/html", "text/css", "application/json", "font/woff2"];
  return [
    { id: buckets.files, public: false, fileSizeLimit: limits.maxFileBytes, allowedMimeTypes: files },
    { id: buckets.images, public: true, fileSizeLimit: limits.maxFileBytes, allowedMimeTypes: ["image/webp"] },
    { id: buckets.staging, public: false, fileSizeLimit: limits.maxFileBytes,
      allowedMimeTypes: [...files, ...uploadKinds.image.types] },
    { id: buckets.media, public: false, fileSizeLimit: limits.maxMediaBytes },
  ];
}
