# API admin Temuaku

API fase ini mengikuti `06-api.md`. Rute admin menerima access token Supabase Auth melalui `Authorization: Bearer <access_token>`. Server memverifikasi email dan memeriksa profil `SUPER_ADMIN` aktif pada setiap request. UI admin memakai sesi Supabase Auth melalui cookie `HttpOnly`. Kunci API Supabase tetap berada di server.

Response JSON memakai `{data}`, dan list menambahkan `meta: {page, limit, total}`. Error memakai `{error: {code, message, fields?}}`. Server mengirim `X-Request-Id` dan `Cache-Control: private, no-store`. List menerima `page`, `limit` (maksimum 100), `search`, `sort` (`newest`, `oldest`, `name`) serta filter sesuai resource. Harga dan ukuran besar dikirim sebagai string desimal.

Rate limit proses berlaku untuk admin terverifikasi. Batasnya 120 pembacaan, 60 mutasi, dan 30 pratinjau per menit. Deployment multi-instance memerlukan rate limiter bersama. Klien API dapat mengirim bearer token secara eksplisit. Mutasi yang memakai cookie harus berasal dari origin aplikasi.

## Rute admin

| Method | Path setelah `/api/admin` | Kontrak |
| --- | --- | --- |
| GET | `/dashboard` | Total profil, template, kategori dan job nyata, plus alert `failedVersions`, `expiredUploadSessions`, dan `collectionRequired`. Metrik fase berikutnya ditandai belum tersedia. |
| GET/POST | `/templates` | Filter status/kategori, dan buat draft dengan `name`, `categoryId`, `description`, `slug?`. Request key boleh lewat header `Idempotency-Key`. |
| GET/PATCH | `/templates/:id` | Detail dan perubahan metadata sebagian. |
| GET/POST | `/templates/:id/versions` | Daftar versi, buat versi baru dengan `version`, `baseVersionId?`, dan `releaseNotes?`. Salin ulang memakai nomor versi dan sumber yang sama. |
| GET | `/template-versions/:id` | Inspeksi versi apa pun (termasuk terbit/pensiun): metadata, revisi, checksum, section, gambar, font, dan manifest. |
| GET/PUT | `/template-versions/:id/editor-state` | Draf wizard di server: `thumbnailSlot?` (1–3 atau `null`) dan `manifestText?` (maks. 60.000 karakter). Hanya untuk versi DRAFT/READY/FAILED dan tidak mengubah revisi versi. |
| POST | `/template-versions/:id/upload-session` | `idempotencyKey` mengembalikan sesi yang terikat pada aktor dan versi. |
| POST | `/template-versions/:id/upload-url` | `sessionId`, `kind`, `mimeType`, `size`, serta `sectionKey`, `slot`, atau nama font bila sesuai jenis. `replace: true` mengganti file yang masih di staging. Server menentukan key. |
| GET/POST | `/template-versions/:id/sections` | Daftar atau tambah section dengan `sectionKey`, `name`, `type`, `required?`, `enabled?`. Buat baris section sebelum upload HTML. `htmlKey?` hanya dicocokkan dengan key kanonis server. |
| PATCH/DELETE | `/template-versions/:id/sections/:sectionId` | Edit label, tipe dan status section draft. Section yang masih ditandai wajib harus aktif dan tidak boleh dihapus. |
| PUT | `/template-versions/:id/sections/reorder` | `sectionIds` berisi seluruh ID section versi tepat satu kali. |
| GET | `/template-versions/:id/images` | Metadata slot dan URL gambar desain. |
| PUT/DELETE | `/template-versions/:id/images/:slot` | PUT menerima `sessionId` serta `stagingKey?` dan hanya memfinalisasi batch yang berisi slot tersebut. DELETE melepas gambar draft dan menjadwalkan cleanup objek yang tercatat. |
| PUT | `/template-versions/:id/config` | `sessionId?`, `thumbnailSlot?`, `bundleIds?`, `cssKey?`, `manifestKey?`. Key opsional hanya untuk mencocokkan objek yang telah diverifikasi server. |
| POST | `/template-versions/:id/validate` | `sessionId?` untuk menyelesaikan upload terlebih dahulu. Respons berisi `valid`, `findings` dan `version.revision`. |
| GET | `/template-versions/:id/preview` | HTML dengan CSP sandbox, opsional `?section=cover`. |
| POST | `/template-versions/:id/publish` | `idempotencyKey`, `expectedRevision` dari hasil validasi, dan `sessionId?`. Server memeriksa ulang paket dan menyimpan pointer versi aktif. |
| POST | `/templates/:id/archive`, `/templates/:id/remove` | `reason` wajib. Tambahkan `templateIds` pengganti bila template sedang dipilih untuk The Collection. |
| GET/POST/PATCH | `/categories`, `/categories/:id` | Daftar, buat, ubah dan aktifkan kategori. `sort=name` mengurutkan berdasarkan urutan tampilan. Kategori yang dipakai template terbit tidak dapat dinonaktifkan (`409 CATEGORY_IN_USE`). |
| DELETE | `/categories/:id` | `reason` wajib. Ditolak `409 CATEGORY_IN_USE` bila masih dipakai template apa pun. |
| GET/POST/PATCH | `/bundles`, `/bundles/:id` | Daftar, buat dan ubah harga serta konfigurasi paket. Menonaktifkan paket satu-satunya milik template terbit ditolak `409 BUNDLE_REQUIRED`. |
| DELETE | `/bundles/:id` | `reason` wajib. Ditolak `409 BUNDLE_IN_USE` bila paket pernah dipasang pada template; nonaktifkan untuk menjaga riwayat harga. |
| PUT | `/templates/:id/bundles` | `bundles: [{bundleId,priceOverride?}]` mengganti penetapan paket aktif. |
| GET/PUT | `/collection` | Baca status dan urutan. PUT menerima tepat tujuh ID template terbit unik. |
| GET | `/audit-logs` | Read-only. Filter `action`, `actorId`, dan `resourceType`. |
| GET | `/storage/sessions` | Daftar sesi upload dengan jumlah objek. |
| GET | `/storage/sessions/:id` | Metadata objek per sesi (jenis, target, MIME, ukuran, key permanen dan staging, checksum) serta job cleanup terkait. |
| GET | `/storage/jobs` | Filter status antrean cleanup. |
| POST | `/storage/jobs/:id/retry` | `reason` wajib. Mengantrekan kembali job cleanup yang gagal. |

URL upload terikat ke sesi. Perubahan desain yang masih di staging dilakukan di sesi draft, dan finalisasi melakukan copy tanpa menimpa objek permanen. Untuk mengganti paket yang sudah tersalin ke key permanen, buat versi baru dan gunakan sesi baru. Pengiriman ulang publish dengan idempotency key dan revisi yang sama mengembalikan hasil sebelumnya.

`GET /api/catalog` bersifat publik. Response hanya memuat metadata terbit, harga awal bila ada paket aktif, dan URL thumbnail publik. `GET /api/catalog?featured=true` memuat urutan koleksi. Modul undangan, pembayaran, transaksi, refund, pelanggan, dan laporan masih mengikuti fase bisnis.

## Verifikasi

Jalankan `npm run api:test` untuk tes integrasi HTTP contract dengan PostgreSQL tertanam dan Storage simulasi. Tes meliputi otorisasi, pagination, ID yang terikat pada versi, staging, clone, validasi, publikasi serentak, penggantian koleksi secara atomik, draf editor, inspeksi versi, metadata sesi Storage, serta pemeriksaan dependensi kategori dan paket.
