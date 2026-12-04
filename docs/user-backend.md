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
| Profil | Dibuat otomatis saat panggilan pertama (`ensure_customer_profile`). Role `USER` dan status `ACTIVE` adalah default kolom, tidak pernah dari payload. Email disinkronkan dari Supabase setelah diverifikasi ulang. |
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
| `GET /api/catalog/templates` | `page` (≥1), `limit` (1–50, default 12), `search` (≤100), `category` (slug), `sort` = `newest`/`oldest`/`name`/`price_asc`/`price_desc`. Item: `id, slug, name, description, category{slug,name}, thumbnailUrl, startingPrice, publishedAt`. |
| `GET /api/catalog/templates/[slug]` | Ditambah `version{id,number}`, `images[]` (slot template, URL publik), `sections[]` (key, required), `components[]`, `bundles[]` aktif dengan harga efektif (`price_override` atau harga bundle). |
| `GET /api/catalog/templates/[slug]/preview` | HTML demo dari versi terbit dengan data contoh. Parameter opsional berupa nilai field teks manifest (mis. `?groom_name=Arka`), maksimal 80 karakter dan di-escape. Tidak membuat undangan. Bisa di-iframe dari origin frontend (`frame-ancestors`), sandbox, `noindex`. Batas 30/menit per IP. |
| `GET /api/catalog/categories` | Kategori aktif dan jumlah template terbit. |
| `GET /api/catalog/collection` | `{available, items}`. Tujuh item kurasi admin sesuai `position`, tanpa ditambah atau dideduplikasi. Sebelum Collection diaktifkan: `{available:false, items:[]}`. |
| `GET /api/catalog/bundles` | Bundle aktif (harga dasar). |

Yang tidak pernah dikirim: object key file privat (HTML/CSS/manifest), template draft, data pelanggan, signed URL. Hasil query dicache di server (`"use cache"`, tag `published-catalog`, profil `minutes`) dan di-invalidate oleh API admin saat publish/archive/remove, perubahan bundle, dan Collection. Checkout (§06) selalu menghitung ulang harga dari database, bukan dari cache.

Rollback §04: migrasi ini aditif. Untuk mundur, hapus tabel baru, trigger `a_track_invitation_revision`/`record_invitation_events`/`record_extension_event`, kolom `revision`/`checksum`, lalu kembalikan `confirm_order_payment` dari migrasi `20261208000000`. Slug NULL harus diisi sebelum `slug` dibuat NOT NULL lagi. Jalankan dulu di database dev dan buat backup sebelum produksi.

Uji: `npm run user:test`.
