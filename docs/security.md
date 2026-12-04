# Keamanan admin (PRD 02)

Dokumen ini mencatat hasil audit autentikasi yang sudah ada terhadap PRD 02 v1.2 dan kontrol yang menutup celahnya. Auth tidak dimigrasikan: admin tetap memakai Supabase Auth email/password dengan email terverifikasi.

Verifikasi dengan `npm run security:test`. Setelah `npm run build`, jalankan `npm run security:bundle`.

## Autentikasi dan otorisasi

| Ketentuan PRD | Implementasi |
| --- | --- |
| Session diverifikasi di server | Halaman memanggil `requireAdminPage()`, yang memeriksa token ke Supabase Auth (`getUser`). API admin memverifikasi bearer token atau cookie `HttpOnly` di setiap request. State browser tidak dipercaya. |
| `requireAdmin()` setiap request | Profil wajib `role = SUPER_ADMIN`, `status = ACTIVE`, dan email terverifikasi. Pemeriksaan dibaca dari database pada setiap request API dan setiap render halaman. Fungsi database untuk aksi admin memeriksa ulang lewat `require_database_admin`. |
| Admin dibuat internal | Tidak ada pendaftaran di aplikasi admin. Login dengan akun non-admin ditolak `403` dan sesinya langsung dihapus. |
| Registrasi selalu `USER` | Kolom `role` default `USER`. Klien tidak punya hak `INSERT`/`UPDATE` pada `profiles`, jadi role dan status tidak dapat diubah dari klien. |
| `/admin` dan endpoint dilindungi mandiri | Tanpa cookie sesi, proxy langsung membalas `307` ke `/login` (API membalas `401`). Bila ada cookie, proxy hanya menyegarkannya; halaman dan setiap route API tetap memeriksa sesi dan profil SUPER_ADMIN sendiri. |
| Origin/CSRF | Mutasi yang memakai cookie wajib berasal dari origin aplikasi (`ORIGIN_DENIED`). Login dan logout juga memeriksa `Origin`. Cookie memakai `HttpOnly`, `SameSite=Lax`, dan `Secure` di HTTPS. |
| Rate limit | Login dibatasi 8 percobaan per email dan 30 per alamat klien per 15 menit. API admin dibatasi 120 baca, 60 mutasi, dan 30 pratinjau per menit. Penghitung disimpan di PostgreSQL (`admin_rate_hit`) sehingga berlaku di semua instance, dengan fallback lokal bila database tidak tersedia. |
| Secret tidak bocor | Tidak ada credential di `NEXT_PUBLIC_*`. Respons error tidak memuat detail internal, dan log server hanya mencatat `requestId`. `npm run security:bundle` memeriksa output build yang dapat diunduh browser. |

Alamat klien untuk rate limit login dibaca dari `x-forwarded-for` atau `x-real-ip`. Header ini hanya dapat dipercaya bila aplikasi berjalan di belakang proxy atau platform yang menimpanya. Batas per email tetap berlaku meski header dipalsukan.

## Matriks akses

| Resource | Anonymous | Customer (`authenticated`) | Admin |
| --- | --- | --- | --- |
| Katalog terbit (`published_catalog`, `featured_catalog`) | Baca field publik | Baca field publik | Kelola lewat API admin |
| Template draft, manifest, path sumber | Tidak | Tidak | Server terotorisasi |
| Profil | Tidak | Baca milik sendiri | Lewat server |
| Pesanan, pembayaran, undangan, refund, voucher | Tidak | Tidak langsung, melalui API pelanggan yang memeriksa kepemilikan | Tinjau lewat API admin |
| Log audit | Tidak | Tidak | Baca; ditambah oleh server (append-only) |
| Pengaturan, rate limit, `_prisma_migrations` | Tidak | Tidak | Operasi admin terkontrol |

Semua tabel di schema `public` memakai RLS dengan policy deny-by-default. Satu-satunya policy klien adalah `read_own_profile`. Tidak ada fungsi database yang dapat dieksekusi `anon` atau `authenticated`. Bucket Storage tidak punya policy klien. Hanya `template-images` yang publik untuk thumbnail katalog.

Supabase memberi `anon` dan `authenticated` hak pada objek baru di `public` secara default. Migrasi `20261210000000_security_hardening` mencabut default itu, menutup `_prisma_migrations`, dan mencabut `EXECUTE` default untuk fungsi baru. Objek baru dari aplikasi lain yang memakai database ini harus memberi hak akses secara eksplisit.

Prisma, service key, dan koneksi PostgreSQL server melewati RLS. Karena itu setiap service admin tetap memeriksa role, dan fungsi database memeriksa admin atau kepemilikan.

## Header HTTP

Semua halaman dan API mengirim:

- `Content-Security-Policy: frame-ancestors 'none'; base-uri 'self'; object-src 'none'; form-action 'self'` dan `X-Frame-Options: DENY`, untuk mencegah clickjacking.
- `X-Content-Type-Options: nosniff`.
- `Referrer-Policy: strict-origin-when-cross-origin`.
- `Permissions-Policy` yang menonaktifkan kamera, mikrofon, lokasi, pembayaran, dan USB.
- `Strict-Transport-Security` selama 2 tahun (diabaikan browser di HTTP lokal).

API admin juga mengirim `Cache-Control: private, no-store`.

## Keamanan template

| Ketentuan PRD | Implementasi |
| --- | --- |
| Allowlist HTML | Hanya tag struktural dan teks, atribut netral, `aria-*`, `data-section`/`data-component`/`data-action`. Ditolak antara lain: `script`, `iframe`, `form`, `input`, `svg`, `object`, `embed`, `base`, `meta`, atribut `on*`, atribut `style`, dan `srcset`. |
| URL | `img src` hanya placeholder server (`{{image_1}}`). `a href` hanya anchor `#…` atau `{{maps_url}}`, sehingga `javascript:` dan URL eksternal ditolak. Link peta disusun server dengan host yang diizinkan. |
| CSS | Diparse dengan css-tree, bukan regex. `@import`, fungsi gambar, `url()` selain font lokal `assets/*.woff2`, dan penutup `</style>` ditolak. |
| Preview | Iframe `srcdoc` dengan `sandbox="allow-scripts allow-popups allow-popups-to-escape-sandbox"` tanpa `allow-same-origin`. Origin-nya opaque, tidak dapat membaca cookie atau memanggil API admin. CSP nonce dari engine. |
| Escaping | Teks dan atribut di-escape sesuai konteks saat render. UI admin tidak memakai HTML mentah. |
| Impor satu file | Konverter memakai allowlist yang sama (diekspor dari `verify.mjs`), menghapus konten berbahaya, lalu memeriksa setiap hasil dengan `validateHtml`/`validateCss`. Endpoint hanya membaca, dan file hasil tetap diverifikasi ulang saat finalisasi. Pratinjau cepat memakai iframe `sandbox=""` tanpa skrip, dengan CSP yang hanya mengizinkan CSS inline dan gambar `data:`. |

## Di luar repo admin

- Google OAuth dan pendaftaran pelanggan ada di aplikasi pelanggan. Pembuatan profil saat signup harus selalu memakai `role = USER`.
- API pelanggan wajib memeriksa kepemilikan (pengguna A tidak dapat membaca data pengguna B). Di database, klien sudah tidak punya akses langsung ke tabel bisnis.
