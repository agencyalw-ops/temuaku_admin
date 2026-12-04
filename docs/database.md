# Database admin Temuaku

Implementasi mengikuti `01-database.md` di project admin. PostgreSQL menyimpan metadata, versi, section, slot gambar, aset font, paket, koleksi, status upload dan audit. Prisma mengelola skema `public`. Foreign key ke `auth.users` berada di migrasi SQL. Migrasi tidak membuat atau mengubah tabel milik Supabase Auth dan Storage.

## Pasang di Supabase development

1. Salin `.env.example` menjadi `.env`. Isi `DIRECT_URL` dari menu **Connect** di proyek Supabase development. Gunakan koneksi langsung atau Supavisor **Session**. Simpan URL di konfigurasi server. [Panduan koneksi Supabase](https://supabase.com/docs/guides/database/connecting-to-postgres)
2. Dari root project admin, jalankan:

   ```powershell
   npm ci
   npx prisma migrate deploy
   npm run db:seed
   ```

3. Jika perlu membuat migrasi baru, gunakan `npx prisma migrate dev` hanya pada database development dengan `SHADOW_DATABASE_URL` yang terpisah dan dapat dibuang. `prisma/shadow-auth.sql` menyiapkan referensi Auth minimum untuk shadow database. Prisma adalah satu-satunya jalur migrasi tabel aplikasi.

Untuk verifikasi TLS, unduh sertifikat CA proyek dari **Database → Settings → SSL Configuration** di Supabase. Simpan di `.env.supabase-postgres-ca.crt` dalam root project dan set `DATABASE_SSL_CA_FILE=.env.supabase-postgres-ca.crt` di `.env`. Prisma dan seed memakai sertifikat itu pada koneksi `DIRECT_URL`. [Pengaturan SSL Supabase](https://supabase.com/docs/guides/platform/ssl-enforcement)

Seed biasa menambahkan lima kategori tanpa menimpa data yang sudah ada. Untuk menambahkan paket Basic, isi `BASIC_PRICE_IDR`, `BASIC_ACTIVATION_WINDOW_DAYS`, dan `BASIC_MAX_MUSIC_SIZE_BYTES` sekaligus. Durasi Basic 7 hari dan batas 4 foto. Nilai biaya, batas aktivasi, dan ukuran musik mengikuti konfigurasi.

## Isi data dummy

Di project development, buat atau pilih akun admin dengan email yang sudah terverifikasi di Supabase Authentication. Ambil UUID akun, lalu jalankan SQL berikut melalui SQL Editor development. Ganti UUID contoh dengan UUID akun yang telah diperiksa.

```sql
INSERT INTO public.profiles (id, full_name, email, role)
SELECT id, 'Admin Development', email, 'SUPER_ADMIN'
FROM auth.users
WHERE id = '00000000-0000-0000-0000-000000000000'::uuid
  AND email_confirmed_at IS NOT NULL
RETURNING id;
```

Jika profil itu sudah ada, gunakan profil `SUPER_ADMIN` aktif yang disetujui. Isi `ALLOW_DEMO_DATA=true` dan `DEMO_ACTOR_ID` di `.env` development. Jalankan `npm run db:seed:demo`. Seed menambahkan tujuh template dummy terbit ke The Collection dan satu draft contoh dengan section. Menjalankan ulang seed memakai baris yang sama. Seed menolak proyek yang koleksinya berisi template non-demo. Referensi HTML, CSS, manifest dan gambar pada demo adalah metadata dummy untuk uji database.

```sql
SELECT id, slug, name FROM public.published_catalog ORDER BY name;
SELECT position, name FROM public.featured_catalog ORDER BY position;
```

## Fungsi dan akses

| Fungsi | Perilaku |
| --- | --- |
| `create_template_draft(actor, category, name, slug, description)` | Membuat template, versi pertama, dan audit dalam satu transaksi. |
| `reorder_template_sections(actor, version, section_ids)` | Menerima semua ID section draft tepat satu kali, menyimpan urutan atomik, dan mencatat perubahan. |
| `replace_featured_collection(ids, actor)` | Mengganti urutan tujuh template terbit unik secara atomik dan mencatat perubahan. |

Ketiganya mengecek profil admin aktif. Panggil melalui koneksi backend tepercaya dengan UUID yang diambil dari sesi server setelah autentikasi terintegrasi. Role Data API `anon` dan `authenticated` tidak mendapat akses eksekusi. RLS dan grant membatasi akses langsung. Katalog publik memaparkan metadata terbit melalui view. Pengguna terautentikasi hanya dapat membaca profilnya sendiri.

Koleksi boleh kosong sebelum aktivasi pertama. Setelah aktif, pengarsipan atau penghapusan template terpilih harus menyertakan pengganti dalam transaksi yang sama. Untuk transaksi backend yang menyentuh status versi dan pointer template, ambil lock `featured_collection_state` terlebih dahulu agar urutan lock konsisten, kemudian kunci versi. Publikasi dengan validasi aset dari Storage merupakan fase lanjutan. Ketika API ditambahkan, serialisasi `BigInt` sebagai string desimal.

## Verifikasi dan pemulihan

`npm run db:test` menjalankan migrasi dan seed pada PostgreSQL lokal tertanam (PGlite) dengan simulasi minimum skema Auth. Tes mencakup constraint, data demo yang dapat di-seed ulang, audit, RLS, versi terbit, dan The Collection.

Sebelum menjalankan migrasi pada proyek yang berisi data, cadangkan database dan verifikasi backup pada proyek development terpisah. Migrasi awal dijalankan dalam satu transaksi. Jika migrasi gagal, baca `npx prisma migrate status`, periksa keadaan skema dan log, lalu gunakan `migrate resolve --rolled-back` hanya untuk migrasi gagal yang memang telah di-rollback sebelum mencoba lagi. Jika migrasi berhasil dan perlu diurungkan, pulihkan backup ke proyek terpisah dan verifikasi sebelum mengalihkan aplikasi, atau siapkan migrasi korektif.
