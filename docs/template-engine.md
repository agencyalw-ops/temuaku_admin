# Engine template

Engine admin memuat versi yang dipilih ke satu dokumen HTML. Template individual berada di Supabase Storage. PostgreSQL menyimpan manifest dan referensi objek.

## Preview admin

`GET /api/admin/template-versions/[id]/preview` menerima access token Supabase Auth milik admin terverifikasi pada header `Authorization: Bearer …`. Tambahkan `?section=cover` untuk memilih satu section, termasuk section opsional yang sedang dinonaktifkan. Preview penuh memakai section aktif sesuai urutan database.

Endpoint memverifikasi email dan profil `SUPER_ADMIN` aktif pada tiap permintaan. Batas preview adalah 30 permintaan per menit per admin per proses. Untuk deployment multi-instance, gunakan rate limit bersama. Untuk menampilkan hasil fetch di wizard, gunakan iframe `srcDoc` dengan atribut `sandbox="allow-scripts allow-popups allow-popups-to-escape-sandbox"` tanpa `allow-same-origin`. Dokumen juga membawa CSP ketat. UI wizard saat ini menunggu integrasi login admin dan endpoint template. [Isolasi iframe](https://developer.mozilla.org/en-US/docs/Web/API/HTMLIFrameElement/srcdoc)

## Sumber paket dan checksum

`loadVersionSnapshot` mengambil manifest, CSS, section, gambar dan font berdasarkan ID versi. Loader menolak object key di luar namespace versi, memvalidasi referensi manifest, dan memeriksa ukuran, MIME serta SHA-256 setiap objek yang dipakai. Salinan manifest Storage harus sama dengan JSONB. CSS dan manifest yang baru difinalisasi menyimpan checksum melalui migrasi `20261204020000_template_engine_digests`.

Fragmen diproses sebagai pohon HTML. Nilai personalisasi hanya masuk ke konteks teks atau atribut yang sesuai. URL foto berasal dari Storage, URL Maps diturunkan dari label atau koordinat, dan font berasal dari aset WOFF2 yang telah diperiksa. Skrip komponen tepercaya mengaktifkan opening, countdown, gallery, music player, Google Maps, dan animasi yang diizinkan. CSS dan skrip dipasang di dokumen terisolasi. Preview memakai nilai contoh.

Data template versi terbit disimpan di cache proses dengan pasangan ID versi dan checksum. Status versi tetap dibaca pada setiap permintaan. Preview draft dan dokumen personalisasi tidak disimpan di cache bersama. Paket tanpa checksum yang diperlukan, termasuk seed template dummy tanpa file, gagal dengan aman.

## Kontrak undangan publik

`createTemplateEngine(…).publicRenderer({ resolveInvitation, verifyPassword, resolveMedia, homeUrl })` menerima fungsi resolver yang harus dipasok oleh modul undangan. Resolver undangan mengembalikan ID pemilik dan undangan, slug, ID versi yang terkunci, status publikasi, visibilitas, status pemilik, waktu terbit dan kedaluwarsa, flag password, nilai personalisasi, section opsional tersembunyi, dan batas media paket. Kode public memeriksa semua akses itu sebelum membaca template. Versi terbit yang sudah retired tetap dapat dirender oleh undangan yang mengacu padanya. Undangan expired memberi hasil redirect ke `homeUrl`.

Resolver media wajib memverifikasi kepemilikan dan mengembalikan referensi file yang disimpan di DB. Engine memeriksa kesamaan owner, invitation, file, jenis, bucket dan path, kemudian menerbitkan signed URL berumur pendek. Media pelanggan dipisahkan dari tiga gambar bawaan. Foto dihitung dari seluruh bidang gambar, musik divalidasi terhadap batas ukuran paket, dan section wajib tetap ditampilkan. Nilai data pelanggan dan URL sementara tidak masuk cache bersama.

Halaman publik dan autentikasi pemilik undangan difinalisasi saat data undangan tersedia pada fase bisnis. Kontrak ini belum membuka route publik. Endpoint yang memakai `verifyPassword` harus menerapkan rate limit untuk percobaan password.

## Verifikasi

Jalankan `npm run engine:test`. Tes meliputi role admin, pembacaan snapshot PostgreSQL, checksum, escaping HTML, pemisahan akses publik dan preview, cache desain bersama, batas media, expiry, serta kegagalan aman saat objek rusak atau hilang.
