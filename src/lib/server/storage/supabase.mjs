import { createClient } from "@supabase/supabase-js";
import { buckets } from "./config.mjs";
import { StorageError, validateObjectKey } from "./objects.mjs";

export function storageClient(env) {
  const url = URL.parse(env.SUPABASE_URL ?? "");
  const key = env.SUPABASE_SECRET_KEY;
  const localHttp = url?.protocol === "http:" && ["localhost", "127.0.0.1"].includes(url.hostname);
  if (!url || !key || (url.protocol !== "https:" && !localHttp) ||
      url.pathname !== "/" || url.username || url.password || url.search || url.hash ||
      key.startsWith("sb_publishable_")) {
    throw new Error("SUPABASE_URL dan SUPABASE_SECRET_KEY server diperlukan untuk Storage.");
  }
  return createClient(url.origin, key, {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    global: { fetch: (input, init) => fetch(input, {
      ...init, cache: "no-store", signal: init?.signal
        ? AbortSignal.any([init.signal, AbortSignal.timeout(25_000)]) : AbortSignal.timeout(25_000),
    }) },
  });
}

function storageResult(response) {
  if (!response.error) return response.data;
  const status = Number(response.error.statusCode ?? response.error.status);
  const name = response.error.error;
  if (status === 404 || name === "NoSuchKey" || name === "NoSuchBucket") {
    throw new StorageError("OBJECT_MISSING", "Objek Storage tidak ditemukan.");
  }
  if (status === 409 || name === "Duplicate" || name === "KeyAlreadyExists") {
    throw new StorageError("OBJECT_EXISTS", "Object key sudah digunakan.");
  }
  throw new StorageError("STORAGE_UNAVAILABLE", "Operasi Supabase Storage gagal.");
}

function validateBucket(bucket) {
  if (!Object.values(buckets).includes(bucket)) throw new StorageError("INVALID_BUCKET", "Bucket Storage tidak diizinkan.");
  return bucket;
}

export function createSupabaseStorage(client) {
  const byBucket = bucket => client.storage.from(validateBucket(bucket));
  return {
    async createSignedUploadUrl(key) {
      const reply = storageResult(await byBucket(buckets.staging).createSignedUploadUrl(validateObjectKey(key), { upsert: false }));
      return { url: reply.signedUrl, token: reply.token, path: reply.path };
    },
    // Customer uploads (User Backend PRD §09) land under customer/{uploadId}/ in the private media bucket; only
    // verified, re-encoded bytes are later written to the final invitation key.
    async createSignedMediaUploadUrl(key) {
      const path = validateObjectKey(key);
      if (!path.startsWith("customer/")) throw new StorageError("INVALID_KEY", "Object key upload pelanggan tidak valid.");
      const reply = storageResult(await byBucket(buckets.media).createSignedUploadUrl(path, { upsert: false }));
      return { url: reply.signedUrl, token: reply.token, path: reply.path };
    },
    async downloadObject(bucket, key, maxBytes) {
      const path = validateObjectKey(key);
      const provider = byBucket(bucket);
      const info = storageResult(await provider.info(path));
      if (!Number.isSafeInteger(info.size) || info.size < 1 || info.size > maxBytes) {
        throw new StorageError("FILE_TOO_LARGE", "Ukuran objek Storage tidak valid.");
      }
      const body = storageResult(await provider.download(path).asStream());
      const reader = body.getReader();
      const chunks = [];
      let size = 0;
      try {
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          size += value.byteLength;
          if (size > info.size) {
            await reader.cancel();
            throw new StorageError("INVALID_SIZE", "Ukuran objek berubah saat dibaca.");
          }
          chunks.push(value);
        }
      } finally {
        reader.releaseLock();
      }
      if (size !== info.size) throw new StorageError("INVALID_SIZE", "Ukuran objek berubah saat dibaca.");
      return { bytes: Buffer.concat(chunks, size), mimeType: info.contentType };
    },
    async createSignedDownloadUrl(bucket, key, expiresIn) {
      if (!Number.isInteger(expiresIn) || expiresIn < 1 || expiresIn > 3600) {
        throw new StorageError("INVALID_EXPIRY", "Masa berlaku signed URL tidak valid.");
      }
      const result = storageResult(await byBucket(bucket).createSignedUrl(validateObjectKey(key), expiresIn));
      return result.signedUrl;
    },
    resolvePublicImageUrl(key) {
      return byBucket(buckets.images).getPublicUrl(validateObjectKey(key)).data.publicUrl;
    },
    async copyObject(bucket, key, verified) {
      // Write the exact verified bytes with a create-only operation. A key never gets new bytes (versioned or
      // checksummed paths, no upsert), so browsers and the CDN may keep the file for a week instead of an hour.
      storageResult(await byBucket(bucket).upload(validateObjectKey(key), verified.bytes, {
        upsert: false, contentType: verified.mimeType, cacheControl: "604800",
      }));
    },
    async objectExists(bucket, key) {
      const response = await byBucket(bucket).exists(validateObjectKey(key));
      return response.data === false ? false : storageResult(response);
    },
    async deleteObject(bucket, key) {
      try {
        storageResult(await byBucket(bucket).remove([validateObjectKey(key)]));
      } catch (error) {
        if (error.code !== "OBJECT_MISSING") throw error;
      }
    },
  };
}

export async function ensureBuckets(client, definitions) {
  const current = storageResult(await client.storage.listBuckets());
  for (const { id, ...settings } of definitions) {
    const existing = current.find(bucket => bucket.id === id);
    if (!existing) {
      storageResult(await client.storage.createBucket(id, settings));
      continue;
    }
    const expectedMimes = (settings.allowedMimeTypes ?? []).toSorted().join(",");
    const actualMimes = (existing.allowed_mime_types ?? []).toSorted().join(",");
    if (existing.public !== settings.public || Number(existing.file_size_limit) !== settings.fileSizeLimit ||
        expectedMimes !== actualMimes) {
      throw new StorageError("BUCKET_MISMATCH", "Pengaturan bucket berbeda dari konfigurasi: " + id);
    }
  }
}
