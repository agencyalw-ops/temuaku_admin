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

Uji: `npm run user:test`.
