# Kontrak API Pelanggan Temuaku (User Backend PRD §14)

Dokumen ini untuk tim frontend aplikasi pelanggan. Semua endpoint dilayani oleh backend pusat (repo admin). Rincian aturan bisnis per bagian ada di [user-backend.md](user-backend.md).

## Konvensi

**Base URL.** `{API}` = origin backend (`APP_ORIGIN`). Prefix:
- `/api/user/*`: pelanggan, wajib login.
- `/api/catalog/*`: publik.
- `/api/webhooks/*`: gateway pembayaran.
- `/{slug}` dan `/api/preview/*`: halaman HTML.

**Autentikasi.** Kirim header `Authorization: Bearer <access_token Supabase>`. Tidak ada cookie lintas domain. Login, daftar, callback OAuth, dan reset kata sandi memakai Supabase Auth langsung dari frontend; backend tidak punya sistem auth paralel.

Kode auth:
- Token hilang atau tidak valid → `401 UNAUTHENTICATED`.
- Layanan auth sedang gangguan → `503`.
- Akun ditangguhkan: semua mutasi → `403 ACCOUNT_SUSPENDED`.
- Mutasi yang butuh email terverifikasi (order, pembayaran, terbit, perpanjangan, refund) → `403 EMAIL_NOT_VERIFIED`.

**CORS.** Hanya origin di `USER_APP_ORIGINS`. Origin lain → `403 ORIGIN_DENIED`. Header yang diizinkan: `Authorization`, `Content-Type`, `Idempotency-Key`.

**Body.**
- Gunakan `Content-Type: application/json`, UTF-8.
- Field yang tidak dikenal ditolak.
- Body rusak → `400 INVALID_JSON`; tipe konten salah → `400 INVALID_CONTENT_TYPE`; body terlalu besar → `400 BODY_TOO_LARGE`.

**Respons.**
- Sukses: `{ "data": ..., "meta"?: ... }`. Daftar berhalaman memakai `meta: { page, limit, total }`, dengan `limit` maksimal 50.
- Gagal: `{ "error": { "code", "message", "fields"? } }`.
  - `message` berbahasa Indonesia, aman ditampilkan.
  - `fields` memetakan path field ke pesan, misalnya `personalization.groom_name`.
- Tidak ada stack trace.
- Setiap respons membawa `X-Request-Id`; cantumkan saat melapor bug.
- Semua respons `Cache-Control: private, no-store`.

**Tipe data.**
- Uang: string desimal rupiah tanpa pecahan (`"99000"`), mata uang `IDR`. Ukuran byte juga string.
- Waktu: ISO 8601 UTC. Hitung mundur memakai `serverNow` dari backend, bukan jam perangkat.
- ID: UUID. ID yang tidak valid atau bukan milik pengguna → `404 NOT_FOUND`, tanpa membedakan keduanya.

**Status HTTP.**

| Status | Arti |
| --- | --- |
| 200, 201, 204 | Sukses (201 untuk resource baru). |
| 400 | Request rusak. |
| 401 | Belum login. |
| 403 | Dilarang (origin, akun ditangguhkan, email belum terverifikasi). |
| 404 | Tidak ada atau bukan milik pengguna. |
| 409 | Konflik status atau revisi: `INVALID_STATE`, `STALE_REVISION`, `PAYMENT_PENDING`, `IDEMPOTENCY_CONFLICT`, `RETRY_TRANSACTION`. |
| 422 | Validasi semantik: `INVALID_INPUT`, `INVALID_CONTENT`, `LIMIT_REACHED`, `NOT_ELIGIBLE`, `INVALID_VOUCHER`. |
| 429 | `RATE_LIMITED` (lihat `Retry-After`). |
| 500, 503 | Gangguan server atau layanan luar. Pesan sudah disanitasi. |

**Idempotensi.**
- Kirim `idempotencyKey` di body atau header `Idempotency-Key`: 8–128 karakter `A-Z a-z 0-9 _ . : -`.
- Buat satu kunci per niat pengguna (misalnya per klik "Bayar") dan pakai ulang saat retry.
- Kunci yang sama dengan payload sama → respons pertama diulang (`200`).
- Kunci yang sama dengan payload berbeda → `409 IDEMPOTENCY_CONFLICT`.
- Kunci disimpan 24 jam.

**Aksi undangan.**
- Setiap tampilan undangan membawa `actions.{edit, uploadMedia, preview, publish, unpublish, trash, restore, extend, refund}`, masing-masing `{allowed, reason?, message?}`.
- Tampilkan atau nonaktifkan tombol berdasarkan nilai ini. Server tetap memeriksa ulang.
- Aksi yang tidak diizinkan → `409 INVALID_STATE` dengan `fields.action = reason`.

## Katalog publik

| Method | Path | Input | Output |
| --- | --- | --- | --- |
| GET | `/api/catalog/templates` | `page`, `limit` (≤ 50, default 12), `search`, `category` (slug), `sort` = `newest`\|`oldest`\|`name`\|`price_asc`\|`price_desc` | Daftar template terbit + `meta`. Tiap item memuat `thumbnailUrl` (gambar pilihan admin) dan `previewImageUrl` (screenshot mobile demo 780×1688 WebP, `null` bila belum ada). |
| GET | `/api/catalog/templates/[slug]` | – | Metadata aman, bundel + harga, URL thumbnail. |
| GET | `/api/catalog/templates/[slug]/preview` | Query teks opsional (mis. `groom_name`) | HTML demo dengan data contoh (bukan hak pakai). Boleh di-iframe oleh `USER_APP_ORIGINS`. |
| GET | `/api/catalog/templates/[slug]/try-on` | — (Coba edit; tidak menerima isian apa pun) | `{data:{html, defaults}}`: kerangka demo bertanda air dengan penanda `@@tmk:…@@` di tempat setiap nilai, plus nilai contoh. Browser mengisi penanda sendiri. 30/menit per IP. |
| GET | `/api/catalog/categories` | – | Kategori aktif. |
| GET | `/api/catalog/collection` | – | `{available, items}` (7 item unggulan berurutan). |
| GET | `/api/catalog/mobile-featured` | – | `{revision, items}`: 0–3 Template Unggulan mobile berurutan (`position`), bentuk item sama dengan katalog. Template yang tidak lagi tersedia dihilangkan (view `mobile_featured_catalog`), tidak pernah diisi data palsu. Cache tag `published-catalog`, diinvalidasi saat admin menyimpan. |
| GET | `/api/catalog/bundles` | – | Bundel aktif. |

## Profil dan akun

| Method | Path | Input | Catatan |
| --- | --- | --- | --- |
| GET | `/api/user/profile` | – | Profil, peran, status, verifikasi email. |
| PATCH | `/api/user/profile` | `{fullName?, phone?, avatarUrl?}` | Avatar hanya dari Storage proyek atau foto profil Google. `phone`: nomor HP Indonesia (08…/62…/+62…), disimpan sebagai `+628…`; `null` menghapusnya. |
| POST | `/api/user/auth/logout` | `{scope?: "local"\|"global"}` | `204`. |
| POST | `/api/user/account/deletion` | `{confirm: true, reason?}` | Hanya mencatat permintaan (kebijakan §21). |
| DELETE | `/api/user/account/deletion` | – | Membatalkan permintaan. |
| GET | `/api/user/dashboard` | – | Ringkasan milik pengguna + `serverNow`, zona waktu `Asia/Jakarta`. |

## Checkout dan pembayaran (Midtrans Snap)

| Method | Path | Input | Catatan |
| --- | --- | --- | --- |
| POST | `/api/user/checkout/quote` | `{templateId, bundleId, voucherCode?}` | Harga dari database. |
| POST | `/api/user/orders` | `{templateId, bundleId, voucherCode?, cartItemId?, idempotencyKey}` | `201` order PENDING. Maksimal 5 order PENDING per akun. Setiap pembelian terikat ke baris keranjang: `cartItemId` = baris asal (harus masih berisi template + paket yang sama, `409 STALE_REVISION` bila berubah); tanpa `cartItemId` ("Beli Sekarang") penawaran dimasukkan ke keranjang dulu (keranjang penuh: tanpa baris). Baris yang pembayarannya masih berjalan → `409 PAYMENT_ACTIVE` (`fields.orderId`). Order tertutup terakhir dari baris itu otomatis menjadi `retryOfOrderId`. |
| POST | `/api/user/orders/[id]/retry` | `{expectedAmount, idempotencyKey}` | "Bayar ulang" pesanan PURCHASE yang CANCELLED/EXPIRED/FAILED: order baru (nomor baru) yang tertaut ke order lama. Harga, versi, dan voucher dicek ulang; total ≠ `expectedAmount` → `409 PRICE_CHANGED` dengan `fields {price, discount, amount, previousAmount, voucherCode, voucherDropped}`, tanpa membuat order. Order hanya bisa dibayar ulang sekali; permintaan ulang mendapat order yang sama (`200`). Belum ditutup / sudah dibayar → `409 RETRY_NOT_ELIGIBLE`. Lanjutkan dengan `POST orders/[id]/payment` order baru. |
| POST | `/api/user/orders/[id]/payment` | `{idempotencyKey?}` | Membuat atau mengembalikan sesi Snap `{token, redirectUrl, ...}`. |
| POST | `/api/user/orders/[id]/cancel` | – | Batalkan pesanan yang belum dibayar. Transaksi Midtrans yang menunggu dibatalkan dulu (Cancel API); bila ternyata sudah dibayar → `409 INVALID_STATE` dan pesanan tetap PAID; Midtrans menolak → `409 PAYMENT_PENDING`. Pesanan, percobaan bayar, dan pemakaian voucher dilepas; diulang aman. |
| POST | `/api/user/orders/[id]/payment/change` | – | Ganti metode pembayaran: transaksi Midtrans yang masih menunggu dibatalkan (Cancel API) lalu sesi Snap baru dibuka. Belum memilih metode → sesi yang sama. Sudah dibayar → pesanan PAID dikembalikan. Midtrans menolak pembatalan → `409 PAYMENT_PENDING`. |
| POST | `/api/user/orders/[id]/payment/refresh` | – | Cek status ke Midtrans; dipakai setelah kembali dari Snap. |
| GET | `/api/user/orders` | `page`, `limit`, `status`, `type`, `scope` | Riwayat pembelian: default (`scope=history`) hanya pesanan yang pernah dibayar, termasuk yang direfund. Pesanan belum dibayar/gagal tampil di keranjang. `scope=all`: semua pesanan. |
| GET | `/api/user/orders/[id]` | – | Detail, status pembayaran terverifikasi, refund, perpanjangan, `retry {eligible, orderId, retryOfOrderId}`. |
| GET | `/api/user/orders/[id]/invoice` | – | Hanya untuk order PAID/REFUNDED. |
| POST | `/api/webhooks/midtrans` | Payload Midtrans | Untuk Midtrans saja; diverifikasi tanda tangan + status API. |

## Keranjang

Satu keranjang per akun, tersimpan di server (ikut login). Baris = template + paket; tidak membuat order, pembayaran, atau undangan. Harga hanya perkiraan; checkout menghitung ulang. Checkout satu template per transaksi (`POST orders` dengan `cartItemId`). Setelah pembayaran terverifikasi baris dihapus. Selama pembayarannya berjalan baris tidak bisa diubah, dihapus, atau di-checkout lagi (`409 PAYMENT_ACTIVE`); pembayaran gagal/kedaluwarsa/dibatalkan mengembalikan baris ke belum dibayar (Cart-first PRD v1.2).

| Method | Path | Input | Catatan |
| --- | --- | --- | --- |
| GET | `/api/user/cart` | – | `{items:[{id, revision, available, template{id, slug, name, thumbnailUrl, previewImageUrl}, bundle{id, name}, estimatedPrice, bundleOptions[]}], count, estimatedTotal, maxItems}`. Baris yang template/paketnya tidak lagi dijual: `available:false`, harga `null`. Tiap baris punya `payment {state, orderId, reference, amount, lastOutcome, actions}`: `state` UNPAID / AWAITING_PAYMENT / PROCESSING, `lastOutcome` FAILED/EXPIRED/CANCELLED dari order terakhir, `actions` subset dari `checkout, edit, delete, continue, cancel, refresh` (ditentukan server). `orders[]`: pesanan belum selesai yang tidak terikat ke baris (dibuat sebelum checkout lewat keranjang): PENDING (`continue`, `cancel`) dan PURCHASE tertutup ≤14 hari yang belum dibayar ulang (`restore`). |
| GET | `/api/user/cart/count` | – | `{count}` untuk ikon keranjang. |
| POST | `/api/user/cart/items` | `{templateId, bundleId}` | `201 {id, revision, count}`. Kombinasi sama → `409 ALREADY_IN_CART` (`fields.itemId`). Tidak dijual → `422 ITEM_UNAVAILABLE`. Maksimal 30 baris → `422 LIMIT_REACHED`. |
| PATCH | `/api/user/cart/items/[id]` | `{bundleId, revision}` | Ganti paket. Revisi lama → `409 STALE_REVISION`; kombinasi sudah ada → `409 ALREADY_IN_CART`; pembayaran berjalan → `409 PAYMENT_ACTIVE`. |
| DELETE | `/api/user/cart/items/[id]` | – | Hapus baris milik sendiri. Pembayaran berjalan → `409 PAYMENT_ACTIVE`. |
| POST | `/api/user/cart/restore` | `{orderId}` | "Kembalikan ke keranjang" untuk pesanan dari `orders[]` dengan aksi `restore`: penawaran masuk keranjang dan pesanan ditautkan ke barisnya. `200 {itemId, restored}`; diulang → `restored:false`. Tidak memenuhi syarat → `409 RETRY_NOT_ELIGIBLE`; tidak dijual → `422 ITEM_UNAVAILABLE`. |

Halaman "pembayaran berhasil" dari browser tidak memberi hak pakai. Tampilkan status dari `GET /orders/[id]` atau `/payment/refresh`.

## Undangan, editor, dan media

| Method | Path | Input | Catatan |
| --- | --- | --- | --- |
| GET | `/api/user/invitations` | `page`, `limit`, `filter` = `draft`\|`active`\|`expired`\|`trashed`\|`refunded`\|`purged` | Daftar milik pengguna. |
| GET | `/api/user/invitations/[id]` | – | `state`, slug, `publicUrl`, expiry, `countdown`, `actions`, `revision`. |
| GET | `/api/user/invitations/[id]/editor` | – | Skema field dari manifest yang dipin, nilai, media, batas paket, kelengkapan. |
| PATCH | `/api/user/invitations/[id]/content` | `{revision, personalization?, sectionPreferences?}` | Mengganti objek utuh. Respons memuat `revision` baru. Revisi basi → `409 STALE_REVISION`. |
| POST | `/api/user/invitations/[id]/reset` | `{revision, confirm: true}` | Kembali ke default. |
| GET | `/api/user/invitations/[id]/preview` | – | `{url, expiresAt}`: tautan pratinjau draf 10 menit untuk iframe. |
| GET | `/api/user/invitations/[id]/media` | – | Media + signed URL 5 menit. |
| POST | `/api/user/invitations/[id]/media/upload-session` | `{slotKey, mimeType, size, replaceMediaId?}` | `201 {sessionId, bucket, path, uploadUrl, token, expiresAt, maxBytes}`. |
| POST | `/api/user/invitations/[id]/media/complete` | `{sessionId}` | Verifikasi dan lampirkan → `{media, revision}`. |
| DELETE | `/api/user/invitations/[id]/media/uploads/[sessionId]` | – | Batalkan upload yang belum selesai. |
| DELETE | `/api/user/invitations/[id]/media/[mediaId]` | – | Lepas media dari semua field → `{id, revision}`. |
| POST | `/api/user/invitations/[id]/publish` | `{revision, idempotencyKey?}` | Isian belum lengkap → `422 INVALID_CONTENT` + `fields`. |
| POST | `/api/user/invitations/[id]/unpublish` | `{revision?}` | Timer tetap berjalan. |
| POST | `/api/user/invitations/[id]/trash` | `{confirm: true, revision?}` | |
| POST | `/api/user/invitations/[id]/restore` | `{revision?}` | Kembali tidak terbit dengan expiry asli. |

Contoh simpan isian:

```json
{"revision":3,"personalization":{"groom_name":"Arka","bride_name":"Nara","event_date":"2027-06-20T10:00:00+07:00","event_location":{"venue":"Lokasi Demo","address":"Wonosobo"}},"sectionPreferences":{"gallery":false}}
```

Nilai field mengikuti `fields[].type` dari editor:
- `text`, `textarea`: teks biasa tanpa HTML.
- `date`: `YYYY-MM-DD`.
- `datetime`: ISO dengan offset.
- `location`: `{venue, address?, latitude?, longitude?}`.
- `boolean`.
- `image`: satu id media.
- `images`: array id media.
- `audio`: satu id media.

Media hanya berupa id hasil `media/complete`; URL tidak diterima.

Alur upload:
1. Panggil `upload-session`.
2. Unggah langsung ke Supabase Storage dengan `supabase.storage.from(bucket).uploadToSignedUrl(path, token, file, { contentType: mimeType })`.
3. Panggil `media/complete`.
4. Simpan id media ke field lewat `PATCH content` dengan `revision` terbaru.

File yang ditolak verifikasi → `422 INVALID_CONTENT`; ulangi dari langkah 1.

## Perpanjangan dan refund

| Method | Path | Input | Catatan |
| --- | --- | --- | --- |
| POST | `/api/user/invitations/[id]/extension/quote` | `{voucherCode?}` (juga `GET ?voucherCode=`) | `{eligible, reason?, price, discount, amount, projectedExpiredAt, republishRequired, pendingOrderId}`. |
| POST | `/api/user/invitations/[id]/extension/orders` | `{idempotencyKey, voucherCode?}` | `201` order EXTENSION. Bayar lewat `/orders/[id]/payment`. Perpanjangan memperbarui bundel asli, jadi tidak ada `offerId`. |
| GET | `/api/user/orders/[id]/refund/quote` | – | `{eligible, eligibleAmount, paidAmount, percentage, roundingUnit, reason?}`. |
| POST | `/api/user/orders/[id]/refunds` | `{reason, idempotencyKey}` | `201` refund REQUESTED. |
| GET | `/api/user/refunds` | `page`, `limit` | Riwayat refund. |
| GET | `/api/user/refunds/[id]` | – | Detail + `decisionNote` admin. |

## Halaman publik

| Method | Path | Catatan |
| --- | --- | --- |
| GET | `/{slug}` | Undangan publik. Kedaluwarsa → `302` ke beranda. Status tersembunyi lain → halaman generik `404`. `noindex`, `no-store`. |
| GET | `/api/preview/[token]` | Pratinjau draf dari `GET /invitations/[id]/preview`. Hanya bisa di-iframe oleh aplikasi pelanggan. |

`POST /api/public/invitations/[slug]/access` (kata sandi undangan) tidak tersedia: fitur kata sandi menunggu keputusan §21, dan UI tidak boleh menjanjikan proteksi kata sandi.

## Perbedaan dari usulan path PRD

- Unpublish, trash, dan restore menerima `revision` secara opsional, bukan wajib.
- Quote perpanjangan menerima `POST` (sesuai PRD) dan juga `GET`.
- Order perpanjangan tidak memakai `offerId` karena perpanjangan selalu memperbarui bundel asli (kebijakan PRD admin 08).
- Tambahan yang tidak ada di daftar PRD:
  - `media` (daftar media), `media/uploads/[sessionId]` (batal upload);
  - `orders/[id]/payment/refresh`, `orders/[id]/refund/quote`;
  - `auth/logout`, `account/deletion`;
  - `/api/preview/[token]`, karena iframe tidak dapat mengirim bearer token.
- Endpoint internal worker (§16) memerlukan kredensial worker dan bukan bagian API pelanggan.
