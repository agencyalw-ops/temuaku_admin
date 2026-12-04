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

Uji: `npm run user:test`.
