# Supabase Storage admin

Kode fase ini mengikuti `03-storage.md`. Provisioning memakai Supabase Storage API jika secret key tersedia. Setup juga mendukung pembuatan definisi bucket via PostgreSQL. Prisma mengelola tabel sesi dan job di skema aplikasi. Tiap versi tetap memiliki maksimal tiga slot gambar bawaan, termasuk slot yang dipilih sebagai thumbnail pada fase pengelolaan template.

## Konfigurasi development

Di `.env` admin, isi `SUPABASE_URL` dan `SUPABASE_SECRET_KEY` dari dashboard proyek development yang sama dengan database. Gunakan secret key khusus server. Isi batas Storage sesuai proyek. Nilai berikut merupakan contoh uji development.

```dotenv
STORAGE_MAX_FILE_BYTES=8388608
STORAGE_MAX_MEDIA_BYTES=16777216
STORAGE_MAX_SECTIONS=12
STORAGE_MAX_FONTS=2
STORAGE_MAX_IMAGE_WIDTH=2400
STORAGE_MAX_IMAGE_HEIGHT=2400
STORAGE_UPLOAD_SESSION_MINUTES=30
```

Jalankan dari root project admin:

```powershell
npx prisma migrate deploy
npm run storage:setup
npm run storage:test
```

| Bucket | Akses | Isi |
| --- | --- | --- |
| `template-files` | Private | Fragmen HTML, CSS, manifest, font WOFF2 |
| `template-images` | Public | Gambar desain WebP yang sudah divalidasi |
| `template-staging` | Private | Upload sementara yang terikat ke sesi |
| `invitation-media` | Private | Ruang untuk foto dan musik pelanggan |

Perintah setup dapat dijalankan kembali. Jalur SQL setup hanya menambahkan definisi bucket baru sesuai dokumentasi Supabase. Aplikasi selalu melakukan operasi file melalui Storage API. [Membuat bucket di Supabase](https://supabase.com/docs/guides/storage/buckets/creating-buckets) Jika bucket yang sudah ada memiliki konfigurasi berbeda, perintah melaporkan konflik. Atur batas per bucket dan limit global di project Supabase sesuai konfigurasi. URL publik gambar dapat diakses siapa pun yang mengetahui URL. Simpan media pribadi hanya di bucket private. Pertahankan kebijakan Storage default deny untuk akses tulis pengguna langsung. [Bucket Supabase](https://supabase.com/docs/guides/storage/buckets/fundamentals)

## Upload dan finalisasi

`getStorageServices()` tersedia dari modul server `src/lib/server/storage/index.js`. Panggilan upload menerima UUID aktor yang sudah diverifikasi oleh server. Service memeriksa bahwa profil aktor berstatus `ACTIVE` dengan role `SUPER_ADMIN` dan hanya membuka sesi milik aktor itu. Fase ini belum menyediakan endpoint atau autentikasi UI.

1. `createUploadSession(versionId, actorId, idempotencyKey)` mengunci versi dan membuat satu sesi aktif per versi draft. Idempotency key yang sama mengembalikan sesi yang sama.
2. `createSignedUploadUrl(actorId, sessionId, input)` menerima metadata file, misalnya `{ kind: "image", slot: 1, mimeType: "image/png", size: 4096 }`. Server menentukan object key staging dan destination. Klien memakai path, token, data file, serta Content-Type pada proses upload. Signed URL tidak disimpan di database. [Signed upload Supabase](https://supabase.com/docs/reference/javascript/file-buckets-uploadtosignedurl)
3. `finalizeUploadSession(actorId, sessionId)` memeriksa ukuran, MIME, struktur dan checksum. Gambar PNG, JPEG, dan WebP yang lolos dinormalisasi menjadi WebP. Service mencatat checksum kandidat sebelum melakukan copy create-only dan memeriksa kembali checksum tujuan. Metadata, audit, status sesi, dan job cleanup tercatat dalam transaksi database. Versi tetap draft sampai publish pada fase berikutnya.
4. Jika copy berhasil tetapi transaksi database gagal, sesi berstatus `FINALIZING` dapat dicoba ulang. Objek tujuan dengan checksum berbeda ditolak. `cancelUploadSession` mengakhiri sesi dan menjadwalkan pembersihan objek terlantar.

Validasi format pada fase Storage mencakup fragmen HTML dengan allowlist, CSS terurai, objek JSON dengan `schemaVersion: 2`, gambar, dan header WOFF2. ZIP tidak tersedia. Validasi manifest penuh dan renderer preview masuk fase pengelolaan template.

## Cleanup

Jalankan `npm run storage:cleanup` melalui scheduler backend. Satu eksekusi menangani paling banyak 100 sesi kedaluwarsa dan 100 job jatuh tempo. Worker mengunci versi dengan `SKIP LOCKED`, memeriksa ulang sesi dan referensi, memverifikasi checksum orphan, serta menerapkan backoff jika provider gagal. File staging baru dihapus setelah jendela token upload Supabase habis. Job selesai ketika penghapusan terkonfirmasi atau objek yang dituju sudah tidak ada. Pembersihan media pelanggan akan mengikuti fase bisnis. [Masa berlaku signed upload](https://supabase.com/docs/reference/javascript/file-buckets-createsigneduploadurl)

Scheduler tidak dipasang oleh migrasi. Gunakan `npm run storage:test` untuk verifikasi lifecycle lokal dengan PostgreSQL tertanam dan provider Storage simulasi. Live upload membutuhkan kredensial Storage development dan akun admin yang sudah diverifikasi.
