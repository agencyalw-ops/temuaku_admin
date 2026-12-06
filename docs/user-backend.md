# User Backend (PRD User Backend v1.0)

Backend pelanggan dibangun di repo ini sebagai bagian dari satu backend kanonik bersama admin (§02). Tidak ada database, engine template, atau sistem auth kedua. Modul pelanggan memakai tabel, fungsi lifecycle, Storage, dan engine yang sama dengan admin. Hanya kebijakan otorisasinya yang berbeda.

## §02 Arsitektur dan batas deployment

| Keputusan | Implementasi |
| --- | --- |
| Modular monolith | Next.js App Router di repo admin. Service pelanggan ada di `src/lib/server/user-api/`, route di `src/app/api/user/[...path]`. |
| Satu database dan Storage | Supabase PostgreSQL dan Storage yang sama. Kredensial hanya di server. |
| Frontend pelanggan di origin lain | Pelanggan mengirim access token Supabase lewat `Authorization: Bearer …`. Cookie lintas domain tidak dipakai, sehingga CSRF berbasis cookie tidak berlaku untuk API pelanggan. |
| CORS | Hanya origin di `USER_APP_ORIGINS` (dipisah koma) dan origin aplikasi ini yang dilayani. Origin lain ditolak `403 ORIGIN_DENIED` sebelum handler berjalan. Preflight `OPTIONS` mengizinkan `Authorization`, `Content-Type`, `Idempotency-Key`. |
| Kontrak respons | `{data, meta?}` / `{error:{code,message,fields?}}`, `X-Request-Id`, `Cache-Control: private, no-store`, nominal uang sebagai string desimal. |
| Rate limit | Per pengguna (atau alamat klien untuk endpoint publik) per grup route, memakai penghitung bersama PostgreSQL `admin_rate_hit` dengan fallback lokal. Default 120 baca dan 30 mutasi per menit; route sensitif memakai batas sendiri. |
| Akun ditangguhkan | Boleh membaca, semua mutasi ditolak `403 ACCOUNT_SUSPENDED`. |

```
Frontend pelanggan (origin lain) ──Bearer token──▶ /api/user/*  ─┐
Frontend admin (origin ini)      ──cookie admin──▶ /api/admin/* ─┼─▶ service bersama ─▶ PostgreSQL / Storage / Midtrans
Publik                           ───────────────▶ /api/catalog/*, /[slug], /api/webhooks/midtrans
```

Endpoint kesehatan: `GET /api/user/health` (tanpa login) mengembalikan `serverNow`.

Frontend pelanggan berada di repo terpisah (`D:\ADATEMU\adatemu`, Next.js). Repo itu hanya berisi UI dan konfigurasi publik.

## §03 Autentikasi dan profil

Registrasi, verifikasi email, login email/password, Google OAuth (PKCE), dan reset password dijalankan frontend langsung dengan Supabase Auth (publishable key). Backend tidak membuat sistem auth kedua.

| Fungsi | Implementasi |
| --- | --- |
| Validasi sesi | Setiap request: `supabase.auth.getUser(token)`. Gangguan Auth (status 0/429/5xx) dijawab `503 AUTH_UNAVAILABLE`, token tidak valid `401`. |
| Profil | Dibuat otomatis saat panggilan pertama (`ensure_customer_profile`). Role `USER` dan status `ACTIVE` adalah default kolom, tidak pernah dari payload. Email disinkronkan dari Supabase setelah diverifikasi ulang. Nomor HP dari formulir daftar (`user_metadata.phone_number`) disalin sekali saat profil dibuat, hanya bila formatnya `+628…` valid; setelah itu hanya diubah lewat `PATCH /profile`. |
| `GET /api/user/profile` | `id, fullName, email, emailVerified, provider, avatarUrl, status, deletionRequest`. Tidak ada token, hash, atau role. |
| `PATCH /api/user/profile` | Hanya `fullName` (1–120, tanpa `<>`/kontrol) dan `avatarUrl` (https, host Storage proyek atau `lh3.googleusercontent.com`, atau `null`). Field lain → `422`. |
| `POST /api/user/auth/logout` | `{scope:"local"|"global"}` mencabut refresh token Supabase. Access token berakhir sendiri; frontend langsung membuangnya. |
| `POST /api/user/account/deletion` | `{confirm:true, reason?}` mencatat satu permintaan terbuka. Tidak ada pencabutan akses atau penghapusan otomatis sampai kebijakan §21 diputuskan. `DELETE` membatalkan. |
| Email terverifikasi | `requireVerified(actor)` dipakai checkout/pembayaran: `403 EMAIL_NOT_VERIFIED`. |
| Redirect aman | `safeRedirectPath(next)` hanya menerima path relatif satu situs. URL Redirect OAuth didaftarkan di Supabase Dashboard → Auth → URL Configuration. |

Rate limit login/reset password berlaku di Supabase Auth (Dashboard → Auth → Rate Limits). Pesan pemulihan akun di frontend harus generik ("Jika email terdaftar, tautan telah dikirim").

## §04 Database

Skema admin v1.2 dipakai ulang dan diperluas lewat migrasi SQL `20261211000000_user_accounts` dan `20261212000000_user_backend_schema`. Tidak ada model duplikat. Nama di PRD dipetakan ke skema yang sudah ada: `order_type PURCHASE/EXTENSION` = INITIAL/EXTENSION, `invitation_extensions` = penerapan perpanjangan unik per order.

| Perubahan | Aturan |
| --- | --- |
| `invitations.slug` nullable | Kosong sampai publikasi pertama memesan slug dari nama pasangan. Setelah terisi tidak dapat diubah atau dikosongkan (trigger). Baris undangan tidak pernah dihapus (purge mempertahankan baris), sehingga slug lama tidak bisa diambil alih. |
| `invitations.revision` | Token optimistic concurrency. Trigger menaikkannya pada setiap UPDATE (editor, admin, atau job), jadi klien yang basi mendapat `409 STALE_REVISION`. Nilai dari statement diabaikan. |
| `entitlement_events` | Log lifecycle append-only yang ditulis trigger: FULFILLED, FIRST_PUBLISHED, PUBLISHED, UNPUBLISHED, EXPIRED, ACTIVATION_EXPIRED, DEADLINE_EXTENDED, REOPENED, EXTENDED, REACTIVATED, TRASHED, RESTORED, REVOKED, PURGED. Unik `(order_id, event_type)` untuk FULFILLED/EXTENDED. |
| `payment_attempts` | Satu sesi Snap per percobaan. `attempt_ref` = referensi order + `-n` dipakai sebagai `order_id` Midtrans. Hanya satu percobaan terbuka (CREATING/AMBIGUOUS/OPEN) per order. |
| `payment_events` | Notifikasi gateway yang sudah diredaksi. Unik `(gateway, event_key)` untuk replay. |
| `idempotency_keys` | PK `(actor_scope, operation, key)` dan hash SHA-256 payload. Key yang sama dengan payload berbeda menghasilkan `409`. |
| `customer_media_uploads` | Reservasi kuota foto/musik. Reservasi PENDING yang belum kedaluwarsa ikut dihitung terhadap `max_photos_snapshot` di bawah kunci baris undangan, sehingga upload bersamaan tidak bisa melewati batas. Penggantian (`replace_media_id`) tidak memakai kuota tambahan. |
| `invitation_media.checksum` | SHA-256 objek terverifikasi. |
| Indeks | `invitations(user_id,status)`, `invitations(user_id,created_at)`, `refunds(order_id,status)`, `refunds(requested_by,created_at)`, ditambah indeks admin yang sudah ada. |
| Keamanan | Semua tabel baru: RLS aktif, akses `anon`/`authenticated` dicabut. Hanya server yang menulis. |

Fulfilment (`confirm_order_payment`) tidak lagi membuat slug sementara. Aturan "publikasi pertama wajib punya slug" ditambahkan bersama fungsi publikasi di §10.

## §05 Katalog publik dan preview demo

Endpoint tanpa login di `/api/catalog/*` (CORS mengikuti `USER_APP_ORIGINS`). Route lama `GET /api/catalog?featured=` tetap ada untuk kompatibilitas.

| Endpoint | Isi |
| --- | --- |
| `GET /api/catalog/templates` | `page` (≥1), `limit` (1–50, default 12), `search` (≤100), `category` (slug), `sort` = `newest`/`oldest`/`name`/`price_asc`/`price_desc`. Item: `id, slug, name, description, category{slug,name}, thumbnailUrl, previewImageUrl, startingPrice, publishedAt`. `previewImageUrl` = screenshot mobile demo (lihat "Gambar kartu katalog" di bawah), `null` sampai diambil. |
| `GET /api/catalog/templates/[slug]` | Ditambah `version{id,number}`, `images[]` (slot template, URL publik), `sections[]` (key, required), `components[]`, `fields[]` (definisi field manifest: key, type, label, required, maxLength/maxItems; tanpa nilai), `bundles[]` aktif dengan harga efektif (`price_override` atau harga bundle). |
| `GET /api/catalog/templates/[slug]/preview` | HTML demo dari versi terbit dengan data contoh. Parameter opsional berupa nilai field teks manifest (mis. `?groom_name=Arka`), maksimal 80 karakter dan di-escape. Tidak membuat undangan. Bisa di-iframe dari origin frontend (`frame-ancestors`), sandbox, `noindex`. Batas 30/menit per IP. |
| `GET /api/catalog/templates/[slug]/try-on` | **Coba edit** sebelum membeli, sepenuhnya di browser: isian dan foto pengunjung **tidak pernah dikirim** ke server atau database. Endpoint ini hanya memberi kerangka template sekali: `{data:{html, defaults}}`. `html` = dokumen demo yang dirender engine dengan penanda di tempat setiap nilai (`@@tmk:t:{field}@@` teks, `@@tmk:p:{field}@@` foto, `@@tmk:gallery@@`, `@@tmk:maps@@`, `@@tmk:event_date_iso@@`), tanpa nilai contoh di dalamnya, dan bertanda air "PRATINJAU · TEMUAKU" yang tidak bisa disembunyikan CSS template. CSP dokumen ini mengizinkan `img-src data:` agar foto lokal tampil. `defaults` = nilai contoh (`text`, `photos`, `gallery`, `eventDateIso`, `maps`). Browser mengganti penanda dengan isian yang di-escape (atau contoh bila kosong) dan menampilkannya di iframe `srcdoc` ber-sandbox (`allow-scripts`, origin opaque). Hasilnya hanya pratinjau: tidak bisa disimpan, diterbitkan, atau dibagikan. Tidak ada endpoint yang menerima isian Coba edit. Batas 30/menit per IP. |
| `GET /api/catalog/categories` | Kategori aktif dan jumlah template terbit. |
| `GET /api/catalog/collection` | `{available, items}`. Tujuh item kurasi admin sesuai `position`, tanpa ditambah atau dideduplikasi. Sebelum Collection diaktifkan: `{available:false, items:[]}`. |
| `GET /api/catalog/bundles` | Bundle aktif (harga dasar). |

Yang tidak pernah dikirim: object key file privat (HTML/CSS/manifest), template draft, data pelanggan, signed URL. Hasil query dicache di server (`"use cache"`, tag `published-catalog`, profil `minutes`) dan di-invalidate oleh API admin saat publish/archive/remove, perubahan bundle, dan Collection. Checkout (§06) selalu menghitung ulang harga dari database, bukan dari cache.

## §06 Checkout, order, dan pembayaran (Midtrans Snap)

| Endpoint | Aturan |
| --- | --- |
| `POST /api/user/checkout/quote` | `{templateId, bundleId, voucherCode?}`. Harga dibaca langsung dari database (bukan cache katalog), voucher divalidasi `quote_voucher`. Hasil: `price, discount, amount` (string), versi, dan ketentuan bundle. |
| `POST /api/user/orders` | Email terverifikasi wajib. `{templateId, bundleId, voucherCode?, idempotencyKey}` (atau header `Idempotency-Key`). Field lain seperti `amount` ditolak `422`. `create_order` menyimpan snapshot versi, harga, diskon, durasi, jendela aktivasi, batas foto/musik, dan fitur, serta mencatat voucher secara atomik. Maksimal 5 order PENDING per akun. Replay dengan key yang sama → `200` dengan order yang sama; payload berbeda → `409 IDEMPOTENCY_CONFLICT`. |
| `POST /api/user/orders/[id]/payment` | Mengembalikan sesi Snap yang masih bisa dibayar `{attempt:{reference, token, redirectUrl, expiresAt}}`, atau membuat percobaan baru. Selama ada percobaan yang bisa dibayar, tidak ada transaksi kedua. |
| `POST /api/user/orders/[id]/payment/refresh` | Dipanggil frontend setelah callback Snap di browser. Memeriksa status API Midtrans. Callback browser sendiri tidak pernah memberi hak. |
| `POST /api/webhooks/midtrans` | Tanpa sesi. Signature SHA-512 diverifikasi, event disimpan sekali dalam bentuk teredaksi (`payment_events`), lalu status dibaca ulang dari status API. Hanya hasil status API yang diproses. |

Alur percobaan pembayaran (`payment_attempts`):
1. Di dalam transaksi DB, order dikunci, lalu dicek apakah sudah ada percobaan terbuka. Jika belum, baris `CREATING` dibuat dengan `attempt_ref = merchant_ref-n`. Durasi Snap dibatasi sisa umur order (`order.pending_ttl_minutes`). Jika sisa waktu kurang dari 15 menit, pelanggan diminta membuat order baru.
2. Di luar transaksi, Snap dipanggil. Jika berhasil → `OPEN` (token disimpan). Jika ditolak (4xx) → `FAILED`. Jika timeout atau 5xx → `AMBIGUOUS`, dan respons ke pelanggan `503 PAYMENT_UNAVAILABLE`.
3. Percobaan `AMBIGUOUS` (atau `CREATING` yang macet lebih dari 2 menit) selalu direkonsiliasi lewat status API sebelum percobaan baru dibuat. Jika transaksinya tidak ada di Midtrans → `EXPIRED`.

Penerapan status gateway (`applyStatus`, dipakai webhook, refresh, dan job):
- Lock order lalu attempt, dalam urutan yang sama dengan `confirm_order_payment`.
- `gross_amount` harus bilangan rupiah bulat yang sama dengan nominal attempt dan order. Jika berbeda → `AMOUNT_MISMATCH` dan tidak ada hak yang diberikan.
- `settlement`, atau `capture` dengan fraud `accept` → `confirm_order_payment`: pembayaran VERIFIED, order PAID, tepat satu undangan DRAFT, event `FULFILLED`, dan `activation_deadline = paid_at + snapshot`. Percobaan lain dari order yang sama ditutup.
- `pending`, `authorize`, atau `capture` dengan fraud `challenge` → tetap terbuka. `deny`/`failure`/`cancel`/`expire` hanya menutup attempt; order tetap PENDING dan bisa dicoba lagi.
- Replay dan event basi tidak mengubah apa pun. Order PAID tidak pernah turun status.
- Settlement kedua dengan transaksi lain → `DUPLICATE_SETTLEMENT`. Settlement setelah order EXPIRED → `LATE_SETTLEMENT`. Keduanya dicatat untuk review manual; kebijakan kompensasi masih terbuka (§21).
- Webhook menjawab `200` hanya setelah event tersimpan dan diproses. Jika status API belum mengonfirmasi notifikasi "dibayar", atau status API sedang down → `503`, sehingga Midtrans mengirim ulang.

Konfigurasi: `MIDTRANS_ENV` (`sandbox`/`production`) dan `MIDTRANS_SERVER_KEY` (prefix `SB-Mid-server-` untuk sandbox). Key yang tidak cocok dengan environment ditolak saat start. Tanpa key, endpoint pembayaran menjawab `503`. `MIDTRANS_CLIENT_KEY` (opsional, publik, environment yang sama) dikirim di `attempt.snap` bersama URL Snap.js agar frontend membuka Snap sebagai popup; tanpa key ini frontend mengarahkan ke halaman Snap. Client key yang salah environment diabaikan dan dicatat di log, tidak mematikan layanan. Signature notifikasi (dan field `signature_key` di jawaban Status API) diverifikasi dengan `MIDTRANS_SIGNATURE_SECRET_KEY`: sejak 28 Oktober 2026 Midtrans memisahkan Signature Secret Key dari Server Key (Dashboard > Settings > Access Keys). Bila kosong, Server Key dipakai (akun lama: nilainya sama). Saat rotasi, isi key lama di `MIDTRANS_SIGNATURE_SECRET_KEY_PREVIOUS` sampai tidak ada lagi notifikasi bertanda tangan key lama, lalu kosongkan. `USER_APP_URL` dipakai sebagai URL finish Snap (`/dashboard?order=…`). Biaya gateway sudah termasuk dalam harga tampil dan tidak dihitung di backend.

### Keranjang dan "Bayar ulang" (PRD Payment Recovery & Cart v1.1)

Keputusan (7 Des 2026): checkout tetap satu template per transaksi (tanpa `order_items`), satu database (tanpa Admin API offer reservation), Favorit di browser tetap ada di samping keranjang.

- Tabel `carts` (satu per akun), `cart_items` (UNIQUE `cart_id, template_id, bundle_id`, `revision`), `order_origins` (append-only: `retry_of_order_id` UNIQUE, `cart_item_id` + `cart_item_revision`). Migrasi `20261218000000_cart_and_retry`, hanya menambah. Order dan `create_order` tidak berubah karena snapshot order immutable.
- Pembayaran terverifikasi (`confirm_order_payment`) menghapus baris keranjang asal dalam transaksi yang sama, hanya bila `revision` masih sama.
- Bayar ulang (`retryOrder`, checkout.mjs): hanya PURCHASE yang CANCELLED/EXPIRED/FAILED. Order lama dikunci; order baru memakai nomor dan sesi Snap baru, menyalin baris keranjang asal. Token lama tidak pernah dipakai lagi. Harga dan voucher dicek ulang dan perubahan total harus dikonfirmasi (`PRICE_CHANGED`). Pembayaran terlambat di order lama tetap tercatat `LATE_SETTLEMENT` untuk ditinjau.

## §07 Dashboard dan riwayat

| Endpoint | Isi |
| --- | --- |
| `GET /api/user/dashboard` | `serverNow`, `timezone: "Asia/Jakarta"`, profil ringkas, `counts` per status turunan, daftar undangan (kecuali PURGED), order PENDING, dan 5 order terbaru. |
| `GET /api/user/orders` | Paginasi (`page`, `limit` ≤ 50, `status`, `type`). Label memakai snapshot order, sehingga tetap terbaca walau template dihapus. |
| `GET /api/user/orders/[id]` | Ketentuan snapshot; pembayaran terverifikasi dan percobaan terakhir (tanpa token); refund; undangan terkait; hasil perpanjangan; `invoiceAvailable`. |
| `GET /api/user/orders/[id]/invoice` | Hanya order PAID/REFUNDED dengan pembayaran terverifikasi. Nomor = referensi merchant. Subtotal, diskon, dan total dari snapshot. Tidak ada baris pajak yang dikarang. |
| `GET /api/user/invitations` | Paginasi dan `filter` = `draft`/`active`/`expired`/`trashed`/`refunded`/`purged`. |
| `GET /api/user/invitations/[id]` | Status mentah dan `state` turunan, `countdown`, `publicUrl` (hanya saat terbit), batas dan pemakaian foto, `revision`, dan `actions`. |

`state` turunan dihitung dari jam UTC server pada setiap request: DRAFT, PUBLISHED, UNPUBLISHED, EXPIRED, ACTIVATION_EXPIRED, TRASHED, REFUNDED, PURGED. Undangan yang lewat `expired_at` tampil EXPIRED walau job belum berjalan. Countdown draf mengikuti `activationDeadline` (`kind: ACTIVATION`); countdown aktif dimulai saat publikasi pertama (`kind: ACTIVE`).

Setiap aksi (`edit`, `uploadMedia`, `preview`, `publish`, `unpublish`, `trash`, `restore`, `extend`, `refund`) berbentuk `{allowed, reason?, message?}`, sehingga UI bisa menampilkan alasan tombol nonaktif: `TEMPLATE_REMOVED`, `DEADLINE_PASSED`, `REFUND_IN_PROGRESS`, `EXPIRED`, `TRASHED`, `NOT_PUBLISHED`, `EXTENSION_UNAVAILABLE`, `NOT_ELIGIBLE`, `ALREADY_PUBLISHED`, `NOT_RETAINED`, `MEDIA_LOCKED`. Fungsi database tetap memeriksa ulang setiap aturan di bawah lock.

`publicUrl` = `INVITATION_BASE_URL` (atau `APP_ORIGIN`) + `/{slug}`.

## §08 Editor dan personalisasi

| Endpoint | Aturan |
| --- | --- |
| `GET /api/user/invitations/[id]/editor` | Skema dinamis dari manifest v2 versi yang dipin: `fields` (key, type, label, required, maxLength/maxItems, mediaType, `designSlot`), `sections` (urutan kanonik, required, visible), `components`, `templateImages` (slot desain template, bisa diganti lewat field `image_N`), `limits` dan pemakaian foto/musik, `values`, `media`, `derived` (`eventDateIso`, `mapsUrl` dari server), dan `completeness` (siap terbit + isu per field). |
| `PATCH /api/user/invitations/[id]/content` | `{revision, personalization?, sectionPreferences?}` mengganti objek secara utuh. Revision basi → `409 STALE_REVISION` tanpa menimpa apa pun. Respons berisi `revision` baru dan status editor. |
| `POST /api/user/invitations/[id]/reset` | `{revision, confirm:true}` mengosongkan isian dan menampilkan semua section opsional. Media tetap terlampir (bisa dihapus lewat §09); tidak ada penghapusan Storage di sini. |

Validasi (memakai `fieldSchema` engine yang sama dengan renderer):
- Key yang tidak ada di manifest ditolak, termasuk field turunan `event_date_iso`/`maps_url`.
- Foto desain template bisa diganti pembeli: setiap slot `images.slots[]` muncul di `fields` sebagai field `image` opsional `image_N` (label dari slot, mis. "Foto cover"; `designSlot: N`), didahulukan sebelum field manifest. Media di-upload dengan `slotKey: "image_N"`, lalu id-nya disimpan sebagai nilai field. Bila kosong, template tetap memakai foto desainnya. Foto pengganti dihitung dalam kuota foto paket (`max_photos`). Katalog (`fields`) dan Coba edit memakai daftar yang sama (`customerFields`).
- Teks tanpa markup HTML (`<tag`) dan karakter kontrol; field `text` satu baris.
- `date` ISO, `datetime` ISO dengan offset.
- `location` = `{venue, address?, latitude?, longitude?}`. Label dan tautan Google Maps disusun server; URL dari pelanggan ditolak.
- Field media hanya menerima id media terverifikasi milik undangan ini dengan tipe yang sesuai. URL tidak diterima.
- Section wajib tidak dapat disembunyikan; section yang dinonaktifkan template tidak dikenal.
- Draf boleh belum lengkap. Kelengkapan untuk terbit (field wajib, media wajib, lokasi, batas paket) diperiksa di §10.

Edit diizinkan untuk DRAFT, ACTIVE, dan EXPIRED (selama masa retensi). Undangan di Sampah, yang direfund, atau yang di-purge terkunci. Mengedit tidak mengubah `first_published_at`/`expired_at`. Slug, versi, CSS, pemilik, dan status keuangan tidak dapat diubah dari editor.

## §09 Media pelanggan (Supabase Storage)

Bucket privat `invitation-media`. Browser mengunggah langsung ke Storage dengan signed upload URL; server tidak pernah menerima byte file lewat API, tetapi memverifikasi file sebelum dilampirkan.

| Endpoint | Aturan |
| --- | --- |
| `POST /api/user/invitations/[id]/media/upload-session` | `{slotKey, mimeType, size, replaceMediaId?}`. Cek pemilik, undangan DRAFT/ACTIVE dan tidak di Sampah, slot ada di manifest dengan tipe yang cocok (`image`/`images` → foto, `audio` → musik), ukuran ≤ batas. Membuat reservasi `customer_media_uploads` (menghitung kuota) lalu mengembalikan `{sessionId, bucket, path, uploadUrl, token, expiresAt, maxBytes}`. Path selalu `customer/{sessionId}/source` buatan server. |
| `POST /api/user/invitations/[id]/media/complete` | `{sessionId}`. Unduh file staging (≤ batas), verifikasi isi asli, tulis create-only ke `{userId}/{invitationId}/photos|music/{fileId}`, lalu dalam satu transaksi lampirkan `invitation_media` (id = fileId, checksum SHA-256) dan tandai sesi COMPLETED. Idempoten. Respons `{media, revision}`. |
| `DELETE /api/user/invitations/[id]/media/uploads/[sessionId]` | Membatalkan reservasi yang masih PENDING dan membebaskan kuotanya. |
| `DELETE /api/user/invitations/[id]/media/[mediaId]` | Melepas media, menghapus referensinya dari semua field personalisasi, menjadwalkan penghapusan objek. Respons `{id, revision}`. |
| `GET /api/user/invitations/[id]/media` | Daftar media milik undangan dengan signed URL 5 menit untuk thumbnail editor. URL tidak disimpan. |

Verifikasi:
- Foto: JPG/PNG/WebP asli (dibaca dengan sharp, bukan dari ekstensi/MIME), satu frame, ≤ 50 MP. Selalu di-encode ulang ke WebP (sisi terpanjang ≤ 2560 px, orientasi kamera diterapkan). Metadata EXIF/GPS tidak ikut tersimpan. SVG, GIF, HTML, dan file lain ditolak.
- Musik: MP3/M4A/OGG berdasarkan signature byte, satu file per undangan, ≤ `max_music_size_snapshot` paket.
- Byte yang diunggah melebihi ukuran yang diumumkan → ditolak. File gagal → sesi FAILED, objek staging dijadwalkan dihapus.
- Batas foto paket dihitung dari media terlampir + reservasi PENDING yang belum kedaluwarsa (trigger `guard_customer_media_upload`, dikunci di baris undangan), jadi upload paralel tidak bisa melewati batas. Penggantian (`replaceMediaId`) tidak memakai kuota tambahan.
- Batas foto per file: `min(STORAGE_MAX_MEDIA_BYTES, 15 MB)`. Masa berlaku sesi: `min(STORAGE_UPLOAD_SESSION_MINUTES, 60)` menit.

Penggantian menukar referensi secara atomik (baris lama dihapus, field personalisasi menunjuk id baru, `revision` naik). Objek lama, objek staging (`DELETE_CUSTOMER_STAGE`), dan objek final yang gagal dilampirkan dihapus oleh job `storage_jobs` yang aman diulang; `DELETE_INVITATION_MEDIA` hanya menghapus objek yang tidak lagi dirujuk. Worker untuk `DELETE_CUSTOMER_STAGE` dan reservasi kedaluwarsa ditambahkan di §16.

## §10 Publikasi, slug, dan siklus hak pakai

| Endpoint | Aturan |
| --- | --- |
| `POST /api/user/invitations/[id]/publish` | `{revision, idempotencyKey?}` (atau header `Idempotency-Key`). Email harus terverifikasi. Revision harus terbaru (`409 STALE_REVISION`). Konten harus lengkap (`422 INVALID_CONTENT` + isu per field dari `publicationIssues`). Respons: tampilan undangan (`state`, `slug`, `publicUrl`, `expiredAt`, `revision`). |
| `POST /api/user/invitations/[id]/unpublish` | `{revision?}`. Menyembunyikan tautan publik. Timer tidak berhenti. |
| `POST /api/user/invitations/[id]/trash` | `{confirm:true, revision?}`. Akses publik dicabut langsung. |
| `POST /api/user/invitations/[id]/restore` | `{revision?}`. Kembali dari Sampah sebelum purge, dengan expiry asli dan selalu tidak terbit. |

Aturan aksi yang tidak diizinkan → `409 INVALID_STATE` dengan `fields.action` = alasan (`ALREADY_PUBLISHED`, `TRASHED`, `DEADLINE_PASSED`, `EXPIRED`, `REFUND_IN_PROGRESS`, `NOT_PUBLISHED`, …). Fungsi database memeriksa ulang aturan yang sama di bawah lock baris undangan, lalu order (`FOR SHARE`).

Terbit pertama (`publish_invitation(target, owner, at, slug_base)`):
- Syarat: pemilik, order masih PAID, batas aktivasi belum lewat, tidak ada refund berjalan, isian lengkap.
- Slug dibuat dari nama pasangan (`groom_name`, `bride_name`; aksen dilipat ke ASCII): `Arka & Nara` → `arka-nara`. Database menormalkan ulang (maks. 60 karakter dasar), menolak rute aplikasi (`is_reserved_slug`, daftar sama dengan `slug.mjs`), dan memakai sufiks acak 5 heksa saat bentrok (`arka-nara-3f9a1`). Unique index menjamin satu pemilik per slug; percobaan diulang dengan aman saat balapan.
- Slug permanen sejak dipesan dan tidak pernah dipakai ulang (baris yang di-purge tetap menyimpannya sebagai tombstone), sehingga tautan lama tidak bisa diambil alih. Tidak ada kustomisasi slug manual.
- `first_published_at` diisi sekali; `expired_at = first_published_at + duration_snapshot` hari; status ACTIVE. Event `FIRST_PUBLISHED` dicatat sekali walau ada permintaan paralel.
- Terbit ulang memakai slug dan expiry yang sama. Undangan kedaluwarsa hanya hidup lagi lewat perpanjangan (§12).
- Constraint `invitations_published_slug_check`: undangan yang pernah/ sedang terbit selalu punya slug.

Sampah (`trash_invitation`): `deleted_at` diisi, tidak terbit, `purge_at` = tenggat terpanjang (30 hari setelah dibuang; untuk konten yang masih punya masa aktif juga 30 hari setelah `expired_at`). Ini mengikuti kebijakan "retensi terpanjang menang" dari PRD admin 08 yang dipakai `purge_invitation`. PRD user §10 mengusulkan tenggat lebih awal; perbedaan ini dicatat di §21.

Pemulihan (`restore_invitation`): hanya sebelum purge, bukan untuk undangan yang direfund. Expiry asli tetap. Status kembali tidak terbit; `purge_at` dihitung ulang dari expiry bila sudah EXPIRED, kosong bila masih aktif.

Render publik dilakukan per permintaan (§11), jadi perubahan status langsung berlaku tanpa invalidasi cache.

## §11 Render publik dan pratinjau pemilik

| Rute | Aturan |
| --- | --- |
| `GET /{slug}` | Halaman undangan publik, dirender per permintaan dengan engine template admin dari versi yang dipin. |
| `GET /api/user/invitations/[id]/preview` | Pemilik meminta tautan pratinjau `{url, expiresAt}` (HMAC, 10 menit) karena iframe tidak dapat mengirim bearer token. |
| `GET /api/preview/[token]` | Pratinjau draf tersimpan (field wajib boleh masih kosong). Kepemilikan, status akun, dan aksi `preview` dicek ulang setiap dibuka. Hanya boleh di-iframe oleh `USER_APP_ORIGINS`. |

Gerbang publik dievaluasi setiap permintaan dari baris database dan jam server (UTC):
- Tampil hanya bila pernah terbit, `is_published`, status ACTIVE, belum lewat `expired_at`, tidak di Sampah, tidak direfund/di-purge, dan akun pemilik ACTIVE.
- Kedaluwarsa (status EXPIRED atau `expired_at` ≤ sekarang walau job belum jalan) → `302` ke beranda (`USER_APP_URL`).
- Semua status tersembunyi lain (tidak ada, tidak terbit, Sampah, refund, purge, akun ditangguhkan, rute terlarang) → halaman generik yang sama, `404`, tanpa detail.
- Media pelanggan hanya dari baris `invitation_media` terverifikasi milik undangan itu, dengan signed URL ≤ 5 menit (tidak lebih lama dari sisa masa aktif). Media milik undangan lain → gagal tertutup (`503`, tanpa membocorkan id).
- Header: `Cache-Control: private, no-store`, `X-Robots-Tag: noindex, nofollow`, CSP dengan nonce dari engine, `frame-ancestors 'none'` untuk halaman publik.
- Batas laju 120 permintaan/menit per IP (`429`).
- Section opsional yang disembunyikan pelanggan (`sectionPreferences[key] = false`) tidak dirender; section nonaktif template tidak pernah tampil.

Kata sandi undangan belum diimplementasikan (`passwordRequired` selalu `false`). UI tidak boleh menawarkan proteksi kata sandi sampai keputusan §21 diambil.

`USER_PREVIEW_SECRET` (≥ 32 karakter) disarankan; tanpa itu kunci diturunkan dari `SUPABASE_SECRET_KEY`. Tautan pratinjau hanya memberi akses ke draf milik pembuatnya dan kedaluwarsa dalam 10 menit.

## §12 Perpanjangan masa aktif

| Endpoint | Aturan |
| --- | --- |
| `POST /api/user/invitations/[id]/extension/quote` `{voucherCode?}` (juga `GET ?voucherCode=`) | `{eligible, reason?, message?, price, discount, amount, durationDays, currentExpiredAt, projectedExpiredAt, republishRequired, pendingOrderId}`. Tidak eligible dijawab `200` dengan alasan (`NOT_PUBLISHED`, `NOT_RETAINED`, `TEMPLATE_REMOVED`, `EXTENSION_UNAVAILABLE`, `REFUND_IN_PROGRESS`). |
| `POST /api/user/invitations/[id]/extension/orders` | `{idempotencyKey, voucherCode?}`. Email harus terverifikasi. Membuat order `EXTENSION` untuk undangan yang sama (bukan undangan baru). Satu perpanjangan PENDING per undangan (`409 PAYMENT_PENDING` + `fields.orderId`) dan maksimal 5 order PENDING per akun. |

Pembayaran memakai endpoint order §06 (`POST /api/user/orders/[id]/payment`, `.../payment/refresh`, webhook Midtrans).

Aturan:
- Hanya undangan yang pernah terbit, masih tersimpan (bukan Sampah/refund/purge), templatenya tidak REMOVED, dan bundelnya mengaktifkan perpanjangan. Diperiksa saat quote, saat order dibuat (`create_order`), dan lagi saat pembayaran terverifikasi diterapkan (`apply_invitation_extension`).
- Harga dari `extension_price` bundel saat ini; durasi memperbarui snapshot paket asli (`duration_snapshot`). Voucher berlaku bila kelayakannya mencakup `EXTENSION`.
- Expiry baru = `max(waktu settlement, expired_at) + durasi`, diterapkan sekali per order (`invitation_extensions` + event `EXTENDED`). Notifikasi ulang tidak menambah waktu.
- Undangan aktif tetap terbit. Undangan kedaluwarsa kembali ACTIVE tetapi tidak terbit sampai pemilik menerbitkan ulang; `purge_at` dikosongkan. Slug dan `first_published_at` tidak berubah. Perpanjangan bukan aktivasi pertama.
- Bila undangan menjadi tidak eligible antara checkout dan settlement (misalnya dibuang ke Sampah), pembayaran tetap tercatat PAID, waktu tidak ditambahkan, dan log `paid extension not applied; manual review` muncul untuk ditindaklanjuti admin (terapkan manual atau kompensasi). Dana tidak pernah diabaikan diam-diam.

## §13 Refund

| Endpoint | Aturan |
| --- | --- |
| `GET /api/user/orders/[id]/refund/quote` | `{eligible, eligibleAmount, paidAmount, percentage: 80, roundingUnit, reason?, message?}`. Alasan tidak eligible: `NOT_PAID`, `REFUNDED`, `REFUND_IN_PROGRESS`, `POLICY_PENDING` (sudah terbit / order perpanjangan), `NOT_ELIGIBLE`. |
| `POST /api/user/orders/[id]/refunds` | `{reason, idempotencyKey}`. Email harus terverifikasi. Alasan 10–1000 karakter teks biasa. Membuat refund `REQUESTED` sebesar nilai dari database. Permintaan aktif ganda → `409 INVALID_STATE` (`fields.reason = REFUND_IN_PROGRESS`); tidak eligible → `422 NOT_ELIGIBLE`. |
| `GET /api/user/refunds` | Riwayat refund milik pengguna (paginasi `page`, `limit`). |
| `GET /api/user/refunds/[id]` | Detail: status, nominal diminta/disetujui, alasan, catatan keputusan admin (`decisionNote`), waktu review/proses. Referensi gateway tidak ditampilkan. |

Kebijakan yang dipakai (sudah diputuskan di PRD admin 08):
- Hanya pembelian awal yang sudah dibayar terverifikasi dan belum pernah terbit: 80% dari nominal dibayar, dibulatkan ke bawah ke `refund.rounding_unit` (default Rp1.000), tanpa biaya tambahan. Nominal selalu dihitung database (`refund_eligible_amount`), bukan dari klien.
- Refund setelah terbit dan refund perpanjangan belum diputuskan: dilaporkan `POLICY_PENDING`, tidak pernah disetujui/ditolak otomatis (§21).

Alur: pelanggan mengajukan → `REQUESTED` (undangan dikunci dari terbit pertama selama refund aktif) → admin meninjau (`APPROVED`/`REJECTED` + catatan) → layanan admin memproses ke gateway (`PROCESSING`) → `COMPLETED` setelah hasil terverifikasi (order dan pembayaran `REFUNDED`, undangan `REVOKED`) atau `FAILED` untuk review manual. Hak pakai tidak dicabut hanya karena permintaan. Setelah `REJECTED`/`FAILED` pelanggan dapat mengajukan lagi. Pelanggan tidak pernah memanggil API refund gateway.

## §15 Keamanan, konkurensi, dan observabilitas

Keamanan:
- **Database deny-by-default.** Semua tabel `public` memakai RLS. Klien (`anon`, `authenticated`) hanya bisa membaca katalog publik dan profil sendiri, dan tidak bisa menjalankan fungsi database. Ini diuji untuk semua migrasi di `tests/security.test.mjs`. Backend memakai koneksi server, jadi kepemilikan dan peran selalu dicek eksplisit di kode dan di fungsi database (`owner`, `user_id`).
- **Tulis hanya lewat API.** Pelanggan tidak bisa menulis status order/pembayaran, timestamp hak pakai, metadata template, atau audit secara langsung. Body memakai skema Zod `strict`, sehingga field seperti `status` atau `expiredAt` ditolak (`422`).
- **CSRF dan CORS.** Token bearer tidak dikirim otomatis oleh browser, jadi tidak ada vektor CSRF berbasis cookie. CORS dibatasi ke `USER_APP_ORIGINS`; origin lain ditolak sebelum handler berjalan.
- **Header.** `X-Request-Id`, `Cache-Control: private, no-store`, `X-Content-Type-Options: nosniff`, `Referrer-Policy: no-referrer`. Halaman HTML memakai CSP dengan nonce, `noindex`, dan `frame-ancestors` terbatas.
- **Rate limit.** Dibagi per grup per akun atau IP lewat `admin_rate_hit` (fallback in-memory). Contoh: order 10/menit, pembayaran 10/menit, media 30/menit, refund 5/menit, halaman publik 120/menit per IP.
- **SSRF.** Server hanya membaca object key yang dibuat sendiri di bucket yang diizinkan (`validateObjectKey`, `checkedStorageUrl`). URL dari pelanggan tidak pernah di-fetch; avatar dibatasi ke host yang dikenal.
- **Upload.** Ukuran dicek sebelum dan sesudah, isi diverifikasi, foto di-encode ulang, kunci dibuat server, penulisan create-only.

Konkurensi:
- Idempotency key per aktor + operasi (`idempotency_keys`, advisory lock).
- Urutan lock konsisten: baris undangan → order/refund → baris anak. Berlaku untuk settlement, terbit, refund, perpanjangan, purge, dan media.
- Panggilan jaringan (Midtrans, Storage, sharp) di luar transaksi; kegagalan lintas layanan diselesaikan oleh job/rekonsiliasi (§16).

Observabilitas (`observability.mjs`):
- **Log.** `createLogger(label)` menulis satu baris JSON per kejadian dan menyaring token/JWT, secret, tanda tangan, kata sandi, email, isi personalisasi, nama pasangan, dan payload. Yang tersisa: `requestId`, `orderId`, `attemptRef`, dan kode error. Transisi siklus hidup tercatat di `entitlement_events`, dan notifikasi pembayaran di `payment_events` (payload sudah disaring).
- **Metrik.** `operationalMetrics(db)` selalu dihitung dari database:
  - pembayaran: order PENDING > 24 jam, attempt ambigu/lewat waktu, webhook gagal + umur tertua, pembayaran perlu review manual, perpanjangan terbayar yang belum diterapkan;
  - upload: reservasi kedaluwarsa;
  - Storage: job pending/gagal + umur antrian;
  - siklus hidup: kedaluwarsa/aktivasi yang tertinggal, purge terlambat;
  - refund: terbuka/gagal + umur.
- **Alert.** `alerts(metrics)` mengubah metrik menjadi peringatan berkode (`PAYMENT_MANUAL_REVIEW`, `EXTENSION_NOT_APPLIED`, `WEBHOOK_BACKLOG`, `STORAGE_JOB_FAILED`, `PURGE_OVERDUE`, dll.). Keduanya diekspos lewat endpoint worker terlindungi (§16).

Operasional yang tetap menjadi tanggung jawab tim: backup dan pemulihan Supabase, rotasi secret (Midtrans, Supabase, `USER_PREVIEW_SECRET`, secret worker), least privilege, tidak ada migrasi destruktif di produksi, dan tinjauan hukum/bisnis untuk retensi data finansial dan personal (§21).

## §16 Job terjadwal

Satu batch berisi semua job dijalankan lewat:
- `GET` atau `POST /api/internal/jobs` dengan header `Authorization: Bearer <USER_WORKER_SECRET>` (≥ 32 karakter; `CRON_SECRET` diterima bila `USER_WORKER_SECRET` kosong, mengikuti konvensi Vercel Cron), atau
- `npm run jobs:user` untuk scheduler berbasis perintah.

Tanpa secret → `503 WORKER_NOT_CONFIGURED`; secret server < 32 karakter → `503 WORKER_SECRET_TOO_SHORT`; secret salah → `401`. Endpoint ini bukan bagian API pelanggan.

Tes konfigurasi tanpa menjalankan job: tambahkan `?check=1` (jawaban `200 {"data":{"check":"ok"}}` bila secret cocok).
- Dari komputer: `npm run cron:check` (meminta secret bila `CRON_SECRET` tidak ada di environment; tidak pernah mencetak atau menyimpannya). `npm run cron:check -- --run` menjalankan satu batch. `JOBS_URL` mengganti URL produksi.
- Dari GitHub: tab Actions > "User jobs" > Run workflow, mode `check` (default) atau `run`. Jalan manual tanpa secret repo gagal dengan pesan jelas; jadwal per jam tanpa secret hanya memberi peringatan.

| Langkah | Isi |
| --- | --- |
| `business` | `run_business_jobs()`: order PENDING kedaluwarsa, undangan kedaluwarsa (`purge_at` dari `expired_at` asli), batas aktivasi lewat, purge konten yang sudah melewati retensi. Kelayakan purge dicek ulang di bawah lock; media dijadwalkan lewat `storage_jobs`. |
| `payments` | Rekonsiliasi attempt Midtrans PENDING/ambigu dengan status API (maks. 50 per batch), di luar transaksi. |
| `uploads` | Reservasi upload PENDING yang lewat `expires_at` + 10 menit menjadi EXPIRED; objek staging dijadwalkan dihapus (`DELETE_CUSTOMER_STAGE`). |
| `staging` | Hapus objek `customer/{id}/source`. Job diklaim dengan lease 10 menit, penghapusan di luar transaksi, retry backoff `2^n` menit, FAILED setelah 8 percobaan. Objek milik reservasi yang masih aktif tidak dihapus. Key di luar pola staging ditolak (`INVALID_CLEANUP_JOB`). |
| `media` | `cleanupInvitationMedia`: hapus media yang sudah dilepas atau di-purge, hanya bila tidak ada baris yang masih merujuk. |
| `previews` | Ambil screenshot mobile katalog untuk versi terbit yang belum punya (maks. 3 per batch, dalam anggaran waktu). Lihat "Gambar kartu katalog". |

Sifat batch:
- Setiap langkah idempoten dan dibatasi (maks. 200 job Storage per batch, anggaran waktu 50 detik untuk endpoint dan 10 menit untuk skrip).
- Kegagalan satu langkah tidak menghentikan langkah lain.
- Run yang tumpang tindih aman (`FOR UPDATE SKIP LOCKED`, lease, unique index job aktif).
- Laporan berisi hasil per langkah, error per langkah, metrik, dan alert (§15).

Jadwal yang disarankan: setiap 5–15 menit (minimal per jam). Pemicunya bebas (Vercel Cron, GitHub Actions, Supabase `pg_cron` + `pg_net`, atau pinger eksternal); tidak ada asumsi paket cron berbayar. Akses publik tidak bergantung pada job karena kedaluwarsa dicek di setiap permintaan. Produksi memakai GitHub Actions `.github/workflows/user-jobs.yml` (setiap jam, menit ke-17) dengan secret repo `CRON_SECRET` yang sama dengan `CRON_SECRET` di Vercel; jalankan manual dari tab Actions untuk memeriksa konfigurasi.

Di luar cakupan worker pelanggan:
- Refund diproses oleh layanan admin (gateway refund + rekonsiliasi hasil).
- Penyapuan objek yatim tanpa catatan database belum ada. Semua objek pelanggan berasal dari reservasi atau baris media yang tercatat, sehingga job di atas sudah menutup jalur normal.


### Gambar kartu katalog (screenshot preview mobile)

Kartu template di frontend menampilkan template persis seperti di ponsel, bukan gambar aset pilihan admin.
- `src/lib/server/templates/preview-shots.mjs` membuka demo publik (HTML yang sama dengan `/api/catalog/templates/[slug]/preview`, data contoh) di headless Chromium dengan viewport 390×844 px (2×), menunggu event `load` + 2,5 detik, lalu menyimpan hasilnya sebagai WebP di bucket publik `template-images` dengan key `previews/{versionId}-{checksum12}.webp`, dicatat di `public.template_preview_shots` (satu baris per versi).
- Versi terbit tidak berubah, jadi screenshot diambil sekali per versi. Template yang memakai versi baru otomatis mendapat screenshot baru.
- Pemicu:
  - setelah respons publish di admin (`after()`, best effort);
  - langkah worker `previews` (maks. 3 per batch);
  - `npm run previews:generate [-- --limit=20]` untuk backfill manual dari komputer lokal.
- Browser: `CHROME_EXECUTABLE_PATH`, atau Chrome/Edge lokal (Windows/macOS), atau `@sparticuz/chromium` di Linux/Vercel. Binary Chromium ikut di-trace hanya untuk route `/api/admin/[...path]` dan `/api/internal/jobs` (`next.config.ts`).
- API katalog mengembalikan `previewImageUrl` di samping `thumbnailUrl`. Frontend menampilkan screenshot rata atas tanpa teks tambahan; bila `null`, kartu memakai art CSS lama dengan `thumbnailUrl`.
- Uji: `tests/user/preview-shots.test.mjs`.

## §17 Integrasi frontend pelanggan

Frontend pelanggan ada di repo terpisah (`D:\ADATEMU\adatemu`, branch `user-backend`, commit "user 17: integrasi frontend pelanggan"). Desain yang sudah disetujui dipertahankan; hanya sumber datanya yang diganti.

| Bagian UI | Endpoint |
| --- | --- |
| Beranda: koleksi tujuh slide, template terbaru | `GET /api/catalog/collection`, `/templates`, `/categories` (cache server beberapa menit) |
| Katalog, detail, pilih paket | `GET /api/catalog/templates[/slug]` (cari, kategori, urutan, halaman lewat URL) |
| Preview demo | iframe `GET /api/catalog/templates/[slug]/preview` |
| Coba edit `/template/[slug]/coba` (tanpa login) | `GET templates/[slug]` (`fields`), `GET templates/[slug]/try-on` (kerangka, sekali). Pratinjau disusun di browser; tidak ada isian yang dikirim. Isian disimpan hanya di perangkat: teks di `localStorage` (`temuaku:coba:v1:{slug}`), foto di IndexedDB `temuaku-coba` (salinan kecil ≤ 900 px untuk pratinjau dan file asli). Setelah membeli, editor menawarkan "Pakai isian" bila `template.slug` cocok: teks disimpan sekali, foto asli diupload lewat alur media biasa (dalam batas foto paket), lalu salinan lokal dihapus. |
| Masuk, daftar, Google, callback, lupa/atur sandi | Supabase Auth langsung (PKCE), lalu bearer token ke `/api/user/*` |
| Checkout | `checkout/quote` → `orders` (idempoten) → `orders/[id]/payment` → redirect Snap |
| Kembali dari Snap | finish URL `/dashboard?order=[id]` → `/pesanan/[id]` → `payment/refresh` → status dari `GET orders/[id]` |
| Dashboard | `dashboard` (agregat nyata), aksi `invitations/[id]/{unpublish,trash,restore}` |
| Pesanan, invoice, refund | `orders`, `orders/[id]`, `orders/[id]/invoice`, `orders/[id]/refund/quote`, `orders/[id]/refunds`, `refunds[/id]` |
| Editor `/editor/[id]` | `invitations/[id]/editor`, `content`, `reset`, `media/*`, `preview`, `publish` |
| Perpanjangan `/undangan/[id]/perpanjang` | `extension/quote`, `extension/orders`, lalu pembayaran biasa |
| Pratinjau pemilik `/undangan/[id]/preview` | iframe tautan bertanda tangan dari `invitations/[id]/preview` |
| Profil | `profile`, `auth/logout` (lokal/global), `account/deletion` |

Aturan yang dijaga frontend:
- Status lunas dan terbit hanya ditampilkan dari respons backend. Halaman "selesai" Snap hanya memicu `payment/refresh`.
- Tautan publik (salin/bagikan) hanya muncul jika `publicUrl` tidak null, yaitu setelah terbit.
- Tombol aksi mengikuti `actions.*`. Alasan dari backend ditampilkan untuk aksi yang tidak tersedia (template dihapus, batas aktivasi lewat, refund diproses, retensi habis).
- Editor mengirim seluruh isian dengan `revision`. `409 STALE_REVISION` menampilkan banner "Muat versi terbaru"; tidak ada penimpaan diam-diam.
- Upload memakai XHR ke signed URL (progres), lalu `media/complete`. Upload gagal membatalkan sesi dan bisa dicoba lagi.
- Satu idempotency key per niat (klik bayar, terbit, refund), dipakai ulang saat retry.
- Data mock template dihapus. Saat API gagal, UI menampilkan keadaan "tidak tersedia". Satu-satunya isian di browser adalah Coba edit (sebelum membeli), yang tidak pernah dianggap sebagai data undangan sampai pemilik memakainya di editor.
- Favorit tetap disimpan di browser (tidak ada endpoint favorit). Filter harga dihapus karena backend tidak mendukungnya.

Konfigurasi yang harus cocok:
- Backend: `USER_APP_ORIGINS` memuat origin frontend (CORS dan `frame-ancestors` untuk pratinjau); `USER_APP_URL` = origin frontend (finish URL Snap).
- Frontend: `NEXT_PUBLIC_API_URL`, `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY` (lihat `.env.example` di repo frontend).
- Supabase Auth: Site URL = origin frontend; Redirect URLs memuat `{origin}/auth/callback`. Provider Google diaktifkan bila dipakai.

## §18 Struktur modul

PRD §18 mengusulkan `src/modules/*`. Repo ini sudah memakai `src/lib/server/*` untuk admin, jadi modul pelanggan mengikuti pola yang sama agar admin dan pelanggan berbagi helper, storage, dan engine yang sama. Pemetaannya:

| Modul PRD | Lokasi di repo |
| --- | --- |
| `catalog/` | `src/lib/server/user-api/catalog.mjs`, `catalog-runtime.js`; route `src/app/api/catalog/[...path]` |
| `customers/` | `user-api/profile.mjs`, `user-api/auth.mjs`; dashboard di `user-api/orders.mjs` |
| `checkout/` | `user-api/checkout.mjs` (quote, voucher, order) |
| `orders/` | `user-api/orders.mjs` (riwayat, detail, invoice) |
| `payments/` | `user-api/payments.mjs` (Snap, webhook, rekonsiliasi), `user-api/midtrans.mjs` (adapter); route `src/app/api/webhooks/midtrans` |
| `invitations/` | `user-api/invitations.mjs` (state, aksi), `editor.mjs`, `publication.mjs`, `slug.mjs`, `public-invitation.mjs` (render publik dan pratinjau); route `src/app/[slug]`, `src/app/api/preview/[token]` |
| `media/` | `user-api/media.mjs` |
| `extensions/` | `user-api/extension.mjs` |
| `refunds/` | `user-api/refunds.mjs` |
| `jobs/` | `user-api/jobs.mjs`, `worker-runtime.js`, `scripts/user-jobs.mjs`; route `src/app/api/internal/jobs` |
| `lib/auth/` | `user-api/auth.mjs` (bearer Supabase), `src/lib/server/admin-auth/` (admin) |
| `lib/storage/` | `src/lib/server/storage/` (dipakai bersama) |
| `lib/template-engine/` | `src/lib/server/templates/engine/` (dipakai bersama) |
| `prisma.*` | `prisma/schema.prisma` hanya dokumentasi; skema berlaku ada di `prisma/migrations/*/migration.sql` |

Lapisan dalam setiap modul:
- **Handler tipis.** `route(method, pattern, handler, options)` di `user-api/http.mjs` menangani auth, CORS, rate limit, dan format respons. Handler hanya membaca input dan memanggil service.
- **Validasi.** Skema zod di setiap modul (`strictObject`, field tak dikenal ditolak) dan `readJson` dengan batas ukuran.
- **Service.** Factory `createXxxApi({ transact, ... })` berisi logika bisnis. Ketergantungan luar (Storage, Midtrans, engine) disuntikkan dari `user-api/runtime.js`, sehingga test memakai PGlite dan fake.
- **Persistensi.** SQL langsung di service untuk baca/tulis sederhana. Aturan yang harus atomik (order, konfirmasi bayar, terbit, refund, perpanjangan, purge) ada di fungsi PostgreSQL di migrasi. Fungsi itu dipakai admin dan pelanggan; otorisasinya berbeda (pemilik vs admin), aturannya sama.
- **Bersama.** `http.mjs`, `routes.mjs`, `idempotency.mjs`, `db-errors.mjs`, `observability.mjs`.

Perbedaan dari usulan PRD: tidak ada lapisan repository terpisah. Query sudah dibatasi pemilik di satu tempat (`ownedInvitation`, `ownedOrder`), dan aturan transaksional berada di database. Menambah lapisan repository hanya akan memindahkan SQL tanpa menambah jaminan.

## §19 Pengujian dan kriteria penerimaan

Setiap baris tabel PRD §19 dipetakan ke test otomatis. Semua test memakai PGlite dengan migrasi asli, plus fake untuk Supabase Auth, Storage, dan Midtrans.

| Kriteria PRD §19 | Test |
| --- | --- |
| Pembelian anonim / email belum terverifikasi ditolak | `user/http` (bearer wajib), `user/checkout` (order butuh email terverifikasi), `user/profile` |
| Pelanggan A mengakses order/editor/media B | `user/acceptance` (sapuan semua endpoint → 404, tanpa perubahan), plus `user/history`, `user/media`, `user/extension` |
| Katalog publik tanpa data privat; tujuh item koleksi | `user/catalog` |
| Total dimanipulasi / bundel tidak aktif | `user/checkout` (quote dihitung server, field tak dikenal ditolak), `user/security` |
| Webhook ganda / retry checkout bersamaan | `user/checkout` (satu draf, replay tidak mengubah apa pun, order idempoten), `user/schema` |
| "Sukses" dari browser tanpa verifikasi gateway | `user/checkout` |
| Event pembayaran tidak berurutan / timeout | `user/checkout` (event basi, timeout Snap direkonsiliasi) |
| Empat foto Basic lalu foto kelima (termasuk bersamaan) | `user/media`, `user/schema` (kuota menghitung reservasi bersamaan) |
| File berbahaya atau terlalu besar | `user/media` (ditolak, staging dijadwalkan untuk dihapus), `user/jobs` |
| Field tak dikenal / script di nama | `user/editor`, `user/public` (nilai di-escape saat render) |
| Menyembunyikan bagian wajib | `user/editor` |
| Revisi editor basi | `user/editor` (409, tidak ada update yang hilang) |
| Terbit pertama bersamaan | `user/publication` (kunci idempotensi sama), `user/acceptance` (kunci berbeda: satu terbit, satu timestamp, satu slug) |
| Terbit ulang / edit / tarik terbit tidak mereset timer | `user/publication`, `user/editor`, `user/acceptance` |
| Batas aktivasi lewat | `user/acceptance` (terbit diblokir dengan alasan, hak pakai tidak hangus), `user/history` |
| URL kedaluwarsa tanpa cron | `user/public` (redirect ke beranda) |
| Versi template lama setelah admin update | `user/editor` (skema dari manifest yang dipin), `template-engine` |
| Perpanjangan untuk template yang dihapus | `user/acceptance`, `user/history` (alasan `TEMPLATE_REMOVED`) |
| Webhook perpanjangan berulang | `user/extension` (durasi ditambah sekali) |
| Refund layak sebelum terbit | `user/refunds` (80%, dibulatkan ke bawah per `refund.rounding_unit`) |
| Balapan terbit vs refund | `user/acceptance` (tepat satu berhasil, state konsisten), `user/refunds` |
| Refund setelah terbit | `user/refunds` (`POLICY_PENDING`, tanpa persentase karangan) |
| Pulihkan dari Sampah sebelum cutoff / setelah purge | `user/publication` (pulihkan), `user/acceptance` (ditolak setelah purge) |
| Cleanup vs perpanjangan | `business` (purge memeriksa ulang retensi; perpanjangan valid menang), `user/extension` |
| Kata sandi / media privat / cache | `user/public` (media milik undangan lain gagal tertutup, header privat, `no-store`). Fitur kata sandi tidak dibuat (§21). |
| Riwayat finansial setelah purge | `user/acceptance` (order, invoice, dan label snapshot tetap; media dihapus lewat job) |

Menjalankan:

```
npm run user:test        # semua test pelanggan (tests/user/*.test.mjs)
npm run security:test    # RLS, grant, dan hardening untuk semua migrasi
npm run business:test    # fungsi bisnis bersama admin/pelanggan
npm run api:test && npm run engine:test && npm run db:test && npm run storage:test
```

Belum bisa dijalankan di lingkungan ini (butuh kredensial atau infrastruktur, lihat §21):
- Integrasi dengan PostgreSQL/Storage Supabase dev sungguhan dan dry run migrasi `20261211`–`20261213`.
- Midtrans sandbox (test memakai gateway palsu dengan tanda tangan asli).
- End-to-end browser pada frontend pelanggan. Yang sudah dilakukan: lint, build, dan smoke test dengan mock API katalog.
- Uji pemulihan backup dan uji beban renderer publik.

## §20 Urutan implementasi, setup, dan deliverable

Status deliverable PRD §20:

| Deliverable | Lokasi |
| --- | --- |
| Skema dan migrasi | `prisma/migrations/20261211000000_user_accounts`, `20261212000000_user_backend_schema`, `20261213000000_user_publication`, `20261214000000_template_preview_shots`, `20261215000000_template_sample_photos` (Prisma schema hanya dokumentasi) |
| RLS dan kebijakan Storage | Tabel baru: RLS aktif tanpa grant ke `anon`/`authenticated` (diuji `security:test`). Bucket `invitation-media` privat; upload hanya lewat signed URL dari backend ke `customer/{id}/source`. |
| Service bersama dan handler API | `src/lib/server/user-api/*` (§18), route `src/app/api/{user,catalog,webhooks,preview,internal}`, `src/app/[slug]` |
| Test | `tests/user/*.test.mjs` (§19) |
| Integrasi UI | Repo frontend, branch `user-backend` (§17) |
| `.env.example` tanpa secret | Repo ini (backend) dan repo frontend (hanya nilai publik) |
| Instruksi setup dan worker | Di bawah ini dan §16 |
| Laporan sandbox Midtrans | Belum ada: butuh kredensial sandbox (§21) |
| Rencana migrasi dan rollback | Di bawah ini |

Setup, berurutan:
1. Isi env backend dari `.env.example`: `USER_APP_ORIGINS`, `USER_APP_URL`, opsional `INVITATION_BASE_URL`, `MIDTRANS_ENV` + `MIDTRANS_SERVER_KEY`, `USER_PREVIEW_SECRET`, dan `USER_WORKER_SECRET` atau `CRON_SECRET`. Buat secret dengan `node -e "console.log(require('crypto').randomBytes(32).toString('base64url'))"`.
2. Terapkan migrasi ke database **development** dulu: `npx prisma migrate deploy`, lalu `npx prisma migrate status`.
3. Jalankan seluruh test (§19) dan coba alur di frontend dengan Midtrans sandbox.
4. Midtrans dashboard (sandbox, lalu produksi): Payment Notification URL = `{APP_ORIGIN}/api/webhooks/midtrans`. Finish redirect diisi otomatis per transaksi (`{USER_APP_URL}/dashboard?order=…`).
5. Supabase Auth: Site URL = origin frontend; Redirect URLs memuat `{origin frontend}/auth/callback`; aktifkan konfirmasi email; aktifkan Google bila dipakai.
6. Jadwalkan worker (§16) setiap 5–15 menit ke `/api/internal/jobs`.
7. Frontend: isi `NEXT_PUBLIC_API_URL`, `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY`, lalu deploy.
8. Produksi hanya setelah keputusan §21 disetujui dan uji sandbox lulus.

Rencana migrasi (lihat juga `docs/database.md`):
- Cadangkan database produksi dan verifikasi backup di proyek terpisah sebelum `migrate deploy`.
- Migrasi berjalan berurutan dan masing-masing dalam satu transaksi. Jika gagal: `npx prisma migrate status`, periksa skema, lalu `migrate resolve --rolled-back` hanya untuk migrasi yang benar-benar sudah di-rollback.
- Semuanya aditif terhadap data yang ada. `20261213` mengisi slug untuk undangan yang sudah pernah terbit sebelum menambahkan CHECK.
- `20261214_template_preview_shots` wajib diterapkan **sebelum** kode ini dideploy: API katalog membaca tabel itu, jadi tanpa migrasi semua endpoint daftar katalog gagal.
- `20261215_template_sample_photos` hanya mengganti CHECK `template_assets_metadata_check` (menambah `SAMPLE_PHOTO`). Terapkan sebelum deploy: tanpa migrasi ini, finalisasi upload yang berisi foto contoh ditolak database. Fitur lain tidak terpengaruh.

Rollback bila migrasi berhasil tetapi harus diurungkan. Utamakan pemulihan backup atau migrasi korektif; langkah manual hanya untuk dev:
- `20261215_template_sample_photos`: hapus baris `template_assets` ber-`asset_type = 'SAMPLE_PHOTO'` pada versi draft (versi terbit tidak dapat diubah, jadi tolak rollback bila sudah ada versi terbit yang memakainya), lalu kembalikan CHECK ke `asset_type = 'FONT' AND mime_type = 'font/woff2' AND file_size > 0`.
- `20261214_template_preview_shots`: `DROP TABLE public.template_preview_shots`, lalu hapus objek `previews/` di bucket `template-images`.
- `20261213_user_publication`: hapus CHECK `invitations_published_slug_check`; hapus `trash_invitation`, `restore_invitation`, `normalize_slug_base`, `is_reserved_slug`; buat ulang `publish_invitation(uuid, uuid, timestamptz)` dari `20261207000000_business_policies`. Slug yang sudah dibuat tetap ada (permanen menurut kebijakan).
- `20261212_user_backend_schema`: lihat "Rollback §04" di bawah.
- `20261211_user_accounts`: hapus `ensure_customer_profile`, tabel `account_deletion_requests`, dan tipe `AccountDeletionStatus`. Profil pelanggan yang sudah dibuat tetap ada; profil itu baris biasa dengan role `USER`.
- Kode: kembalikan deployment ke commit sebelum "user 02". Route pelanggan tidak dipakai admin, jadi aplikasi admin tetap berjalan.

## §21 Keputusan terbuka dan blocker produksi

Tidak ada kebijakan TBD yang difinalkan diam-diam. Kolom "Perilaku sekarang" adalah default teknis yang sudah ada di kode (sebagian besar dari kebijakan admin PRD 08) dan **perlu disetujui** sebelum menyentuh uang, akses, atau penghapusan pelanggan sungguhan.

### Kebijakan bisnis yang perlu diputuskan

| Topik | Perilaku sekarang | Yang perlu diputuskan |
| --- | --- | --- |
| Topologi deployment | Monolit modular di repo admin (satu deployment, satu proyek Supabase). Frontend pelanggan di repo terpisah yang memanggil API lewat CORS. | Konfirmasi domain produksi: app pelanggan, API, dan domain tautan undangan (`INVITATION_BASE_URL`). |
| Harga paket, jendela aktivasi, harga dan durasi perpanjangan | Diambil dari data `bundles` (dikelola admin); seed memakai `BASIC_*`. | Angka final per paket. |
| Perpanjangan untuk template ARCHIVED | Ditolak hanya bila template REMOVED; ARCHIVED masih bisa diperpanjang. | Apakah ARCHIVED juga ditolak. |
| Batas aktivasi lewat | Terbit diblokir (`DEADLINE_PASSED`, "hubungi admin"), order tetap PAID, tidak ada refund otomatis. Job menandai EXPIRED dan konten di-purge 30 hari kemudian (aturan admin). | Hasil akhirnya: hangus, perpanjangan batas, atau refund. |
| Refund setelah terbit | Ditolak dengan `POLICY_PENDING` (diarahkan ke admin). | Boleh atau tidak, dan persentasenya. |
| Refund perpanjangan | Ditolak dengan `POLICY_PENDING`. | Boleh atau tidak. |
| Pembulatan refund | 80% dibulatkan ke bawah per `refund.rounding_unit` (default 1000). | Konfirmasi persentase dan unit. |
| Dukungan refund per metode bayar | Refund diproses oleh layanan admin. | Metode Midtrans yang bisa direfund otomatis vs manual. |
| Masa berlaku attempt bayar | Order PENDING kedaluwarsa setelah `order.pending_ttl_minutes` (default 1440). | Konfirmasi durasi. |
| Settlement terlambat / ganda / selisih nominal | Tidak memberi hak pakai baru; dicatat dan memicu alert `PAYMENT_MANUAL_REVIEW`. | Kompensasi (refund atau aktivasi manual) dan siapa yang memproses. |
| Overlap kedaluwarsa dan Sampah | "Retensi terlama menang": `purge_at` = maks(trash + 30 hari, expiry + 30 hari). Ini berbeda dari usulan PRD §10 (tenggat lebih awal). | Pilih salah satu. |
| Pulihkan dari Sampah | Kembali tidak terbit dengan expiry asli; timer tidak dijeda selama di Sampah. | Konfirmasi. |
| Retensi draf | Draf di Sampah di-purge 30 hari setelah dibuang. | Konfirmasi. |
| Penghapusan akun dan backup | Hanya mencatat permintaan; tidak ada data yang dihapus otomatis. | Prosedur penghapusan, retensi backup, dan apa yang dianonimkan. |
| Retensi catatan finansial | Order, pembayaran, refund, dan snapshot disimpan tanpa batas waktu, juga setelah purge. | Tinjauan hukum (masa simpan dan anonimisasi). |
| Batas foto dan audio | Foto ≤ min(`STORAGE_MAX_MEDIA_BYTES`, 15 MB), input ≤ 50 MP, disimpan WebP sisi terpanjang 2560 px. Musik mengikuti `max_music_size` paket. | Angka final. |
| Cara menghitung slot foto | Total foto per undangan di semua field, termasuk reservasi upload yang belum selesai. | Konfirmasi (bukan per section). |
| Proteksi kata sandi undangan | Tidak dibuat; UI tidak menjanjikannya. | Apakah fitur ini ada. |
| Latensi pencabutan media publik | Signed URL media publik dan pratinjau berlaku maks. 5 menit setelah halaman dibuka. | Konfirmasi bahwa 5 menit dapat diterima. |
| Slug | Otomatis dari nama pasangan, sufiks acak 5 heksa bila bentrok, daftar kata terlarang, tidak bisa diubah, tidak pernah dipakai ulang (tombstone, juga setelah purge). | Konfirmasi; termasuk apakah pelanggan boleh memilih slug. |
| Akun ditangguhkan | Hanya baca (mutasi 403). Undangan publiknya disembunyikan dengan halaman 404 generik. | Konfirmasi, termasuk perlakuan pesanan PENDING. |
| Field wajib manifest pernikahan | Mengikuti `required` di manifest setiap template. | Daftar minimum field wajib untuk template pernikahan. |
| Reset isian | Mengosongkan isian dan menampilkan semua bagian; media tetap terlampir. | Konfirmasi. |
| Masa reservasi voucher | Kuota dihitung untuk order PENDING, PAID, dan REFUNDED. Order PENDING menahan kuota sampai kedaluwarsa (`order.pending_ttl_minutes`); order gagal, kedaluwarsa, atau batal melepasnya. | Konfirmasi lama reservasi voucher. |

### Blocker sebelum produksi (perlu tindakan pemilik)

1. **Kredensial**, diisi langsung di env deployment, bukan di repo:
   - Midtrans sandbox, lalu produksi (`MIDTRANS_SERVER_KEY`, `MIDTRANS_ENV`).
   - `USER_PREVIEW_SECRET` dan `USER_WORKER_SECRET` (atau `CRON_SECRET`).
   - `USER_APP_ORIGINS` dan `USER_APP_URL`.
   - Env publik frontend.
2. **Migrasi Supabase** `20261211`, `20261212`, `20261213`, `20261214`: belum diterapkan. Terapkan ke dev dulu, lalu produksi setelah backup (§20). Perlu konfirmasi eksplisit sebelum dijalankan.
3. **Supabase Auth:** Site URL, Redirect URL `/auth/callback`, konfirmasi email, dan provider Google.
4. **Midtrans dashboard:** Notification URL `{APP_ORIGIN}/api/webhooks/midtrans`.
5. **Penjadwal worker** untuk `/api/internal/jobs` (§16).
6. **Pengujian yang belum bisa dilakukan di sini:**
   - Alur sandbox Midtrans end-to-end beserta laporannya.
   - E2E browser pada frontend dengan backend sungguhan.
   - Uji pemulihan backup.
   - Uji beban renderer publik.
7. **Keamanan:** rotasi kata sandi super admin yang pernah dibagikan selama pengembangan.
8. **Rilis:** merge ke `main` memicu deploy produksi. Merge hanya setelah poin 1–7 dan keputusan di atas disetujui.

Rollback §04: migrasi ini aditif. Untuk mundur, hapus tabel baru, trigger `a_track_invitation_revision`/`record_invitation_events`/`record_extension_event`, kolom `revision`/`checksum`, lalu kembalikan `confirm_order_payment` dari migrasi `20261208000000`. Slug NULL harus diisi sebelum `slug` dibuat NOT NULL lagi. Jalankan dulu di database dev dan buat backup sebelum produksi.

Uji: `npm run user:test`.
