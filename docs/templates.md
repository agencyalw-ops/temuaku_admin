# Manajemen template admin

## Langkah 1 · Informasi template

Modul `src/lib/server/templates/index.js` menyediakan kategori aktif dan operasi draft untuk langkah Informasi pada wizard. Panggil modul dari backend dengan UUID dari sesi admin yang sudah diverifikasi. Service memeriksa role dan status profil melalui PostgreSQL.

| Operasi | Hasil |
| --- | --- |
| `listActiveCategories(actorId)` | ID, nama, dan slug kategori aktif sesuai urutan yang disimpan. |
| `createDraft(actorId, metadata, requestKey)` | Template draft, versi pertama, sesi upload, dan audit disimpan dalam satu transaksi. Gunakan request key yang sama untuk retry dengan metadata awal yang sama. |
| `updateDraftMetadata(actorId, templateId, metadata)` | Nama, slug, kategori, dan deskripsi diperbarui pada draft serta ditulis ke audit. Perubahan metadata mengembalikan versi READY ke DRAFT. |

Layanan memakai PostgreSQL yang sudah terkonfigurasi di `.env` admin dan pengaturan `STORAGE_UPLOAD_SESSION_MINUTES`. Pembuatan draft belum membutuhkan panggilan ke Storage API. Sesi yang dikembalikan dapat digunakan dengan service upload tahap berikutnya. Jalankan `npm run template:test` untuk memeriksa transaksi, retry, rollback, metadata, serta role.

## Sambungan ke wizard

Wizard browser masih memakai simulasi. Sambungkan UI setelah login admin tervalidasi dan endpoint server tersedia. Langkah berikutnya mencakup pengelolaan section dan slot gambar, sinkronisasi manifest dan bundle, preview yang terisolasi, serta publikasi yang memeriksa ulang versi. Upload langsung membutuhkan `SUPABASE_SECRET_KEY` di server.
