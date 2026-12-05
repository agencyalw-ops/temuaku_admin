# Integrasi UI admin

Jalankan `npm install` dan `npm run dev` dari project admin. Buka `http://localhost:3100/login` dan masuk memakai email Supabase Auth dengan profil `SUPER_ADMIN` aktif dan email terverifikasi. Pengaturan menampilkan status koneksi PostgreSQL, Storage, dan Auth.

- Isi `DATABASE_URL`, `SUPABASE_URL`, `SUPABASE_SECRET_KEY`, dan limit Storage dari `.env.example`. Koneksi database yang memerlukan CA menggunakan `DATABASE_SSL_CA_FILE`. Rahasia dibaca server.
- `SUPABASE_PUBLISHABLE_KEY` opsional untuk autentikasi. Jika kosong, klien Supabase Auth berjalan di server dengan kunci yang sudah diatur di `SUPABASE_SECRET_KEY`.
- Di Vercel atau hosting serverless lain, file `.env*` dan sertifikat lokal tidak ikut ter-deploy. Isi `DATABASE_SSL_CA` dengan isi sertifikat CA Supabase (PEM), jangan `DATABASE_SSL_CA_FILE`. Tanpa koneksi database, login berhenti dengan "Autentikasi belum tersedia" karena profil admin tidak dapat dibaca.
- Fungsi Vercel dijalankan di region yang sama dengan Supabase (`vercel.json`: `syd1` untuk `ap-southeast-2`). Region yang jauh membuat setiap request admin menunggu beberapa perjalanan lintas benua.
- `APP_ORIGIN` opsional.

### Cache data di browser

Halaman admin memakai cache bersama di `live/request.js`. Data yang sudah dibuka ditampilkan langsung saat kembali ke halaman. Data yang berumur di bawah 2 menit dipakai tanpa request; data yang lebih lama tetap tampil lalu diperbarui di belakang layar. Request yang sama digabung menjadi satu. Setiap perubahan yang berhasil (POST/PUT/PATCH/DELETE) menandai seluruh cache usang sehingga kunjungan berikutnya mengambil data terbaru. Tombol aksi yang memuat ulang data tetap selalu meminta ke server. Router Next juga menyimpan halaman yang sudah dikunjungi selama 2 menit (`staleTimes.dynamic`). Cache hanya ada di memori halaman dan hilang saat logout atau refresh. API tetap memeriksa sesi dan role di setiap request. Pencarian global hanya mengirim request setelah pengetikan berhenti sekitar 350 ms.

Setelah halaman pertama selesai memuat, admin memuat layar pertama semua menu secara bertahap di belakang layar (`live/preload.js`). Urutannya: dashboard, template, undangan, pesanan, pembayaran, refund, voucher, kategori, paket, koleksi, storage, lalu audit. Preload hanya menjalankan satu request berprioritas rendah pada satu waktu. Preload berhenti selama halaman yang sedang dibuka menunggu datanya, saat tab tidak terlihat, dan saat browser memakai mode hemat data. Membuka menu lain, misalnya Undangan, langsung meminta datanya dengan prioritas tinggi. Bila data itu sedang di-preload, halaman memakai request yang sama. Preload yang gagal tidak meninggalkan error, sehingga halaman tetap meminta datanya sendiri. Pengaturan tidak di-preload karena memeriksa koneksi secara langsung. Path preload dibentuk dengan `listPath` yang sama dengan halaman daftar, sehingga hasilnya langsung terpakai. Pada deployment dengan reverse proxy, isi dengan origin HTTPS panel admin agar login dan mutasi cookie cocok dengan origin browser.

## Alur template

1. Dari **Template**, buat draft dengan nama, kategori aktif, slug opsional, dan deskripsi.
2. Tambahkan section, upload fragmen HTML, dan urutkan dengan menyeret item atau tombol panah. Cara cepatnya: pakai **Impor dari 1 file HTML** (lihat [Impor satu file](#impor-satu-file)). Simpan file gambar pada tiga slot yang tersedia dan pilih salah satunya sebagai thumbnail.
3. Upload CSS global serta font WOFF2 bila dibutuhkan. Sesuaikan `fields` dan `components` pada manifest v2 atau impor JSON. Wizard menyelaraskan daftar section, urutan, dan slot gambar. Pilih paket aktif lalu simpan konfigurasi untuk memfinalisasi file.
4. Jalankan validasi. Pratinjau dapat dibuka di mode mobile atau desktop dengan semua section atau satu section aktif. Publikasi memakai revisi hasil validasi. Jika server melaporkan konflik revisi, muat ulang lalu validasi kembali.
5. Atur urutan **The Collection** dari **Konten** dengan memilih tujuh template terbit yang berbeda.

### Impor satu file

Di tahap **Section**, admin dapat mengunggah satu file `.html` (maksimal 1 MB) berisi markup dan CSS di dalam `<style>`. Server (`POST /api/admin/template-versions/:id/import-html`) mengubahnya menjadi rencana tanpa menyimpan apa pun. Wizard menampilkan laporan dan pratinjau cepat. **Terapkan** lalu membuat section, mengunggah fragmen dan CSS lewat sesi upload biasa, dan menambahkan `fields`/`components` ke draf manifest. Semua file tetap diverifikasi ulang saat finalisasi. Jangan memakai **Impor manifest v2** untuk file HTML; tombol itu hanya menerima JSON.

Standar file:

- Setiap `<section>` atau elemen dengan `data-section` menjadi satu section. Kunci diambil dari `data-section`, lalu `id`, lalu nama kelas yang dikenal. Konten di luar section (misalnya `<nav>` atau `<footer>`) menjadi section tersendiri. Tanpa penanda, seluruh body menjadi satu section.
- Gambar desain memakai `<img>`. `src="{{image_1}}"` sampai `{{image_3}}` dipertahankan. `<img>` tanpa URL atau dengan URL lain diarahkan ke slot kosong, dan `src` yang sama memakai satu slot. Upload gambarnya di tahap **Gambar**; slot yang dipakai HTML diberi tanda **Dipakai HTML**. Template dapat divalidasi dan dipratinjau setelah semua slot itu terisi.
- Tahap **Gambar** menamai tiap input menurut tempat gambarnya dipakai: alt gambar, atau section pertama yang memakainya ("Foto cover", "Foto galeri"; nama kembar diberi nomor). Nama ini ikut disimpan di manifest (`images.slots[].label`) sehingga tetap tampil setelah halaman dibuka ulang atau di versi berikutnya.
- `<img src="{{groom_photo}}">` (placeholder selain `image_N`) adalah foto pembeli: menjadi field `image` opsional di manifest dan diupload pembeli sendiri. Label diambil dari nama baku (`groom_photo` → "Foto mempelai pria", `bride_photo` → "Foto mempelai wanita") atau dari alt-nya. Di tahap Gambar setiap foto pembeli mendapat input **foto contoh** opsional yang hanya dipakai di pratinjau admin, demo katalog, dan screenshot kartu katalog. Foto pembeli yang kosong (tanpa foto contoh di pratinjau) disembunyikan, bukan tampil sebagai gambar rusak.
- Placeholder teks `{{nama_field}}` menjadi saran `fields`. `data-component` dan `data-action` menjadi `components`. Tautan Google Maps diganti `{{maps_url}}` (komponen `google_maps`).

Penyesuaian otomatis selalu dilaporkan:

- Pembungkus dokumen dan metadata `<head>` dilepas.
- Elemen yang membungkus section (mis. `<main class="tema">`) dan kelas pada `<body>` dipertahankan di sekitar setiap section, sehingga CSS seperti `.tema section` tetap berlaku. Id pembungkus menjadi kelas `tpl-root-<id>` dan selector `#id` ditulis ulang.
- `script`, `iframe`, `svg`, form, dan media dihapus beserta isinya. Tag lain di luar allowlist dilepas, teksnya dipertahankan.
- Atribut `on*`, `target`, `srcset`, dan atribut lain di luar allowlist dihapus. Atribut `style` dipindah ke kelas `tpl-inline-*` dengan `!important`.
- Tautan eksternal menjadi `#`.
- `@import`, font eksternal, `url()` gambar di CSS, dan CSS yang tidak dapat diurai dihapus.

Hal berikut ditolak, bukan ditebak: komponen tidak dikenal atau dipasang pada tag yang salah, placeholder tidak valid atau berada di atribut yang tidak didukung, jumlah section melebihi batas, dan lebih dari 3 gambar desain berbeda.

Draft dan file yang sudah sampai ke staging tersedia saat membuka ulang URL wizard atau memilih **Lanjutkan draft** dari detail template. Pilihan thumbnail langsung disimpan ke server, dan draf manifest tersimpan otomatis sekitar satu detik setelah berhenti mengetik, sehingga keduanya pulih setelah refresh. Setelah paket aset difinalisasi, buat draft versi kosong untuk mengganti aset. Opsi salin versi mempertahankan paket aset sumber.

Dashboard, template, kategori, paket, The Collection, Storage, audit, dan pengaturan memakai API. Halaman transaksi dan konten di luar The Collection bertanda simulasi selama modul bisnis terkait belum terhubung. Halaman simulasi hanya menampilkan data contoh dan tidak pernah menampilkan toast sukses palsu. Jalankan `npm run api:test`, `npm run lint`, dan `npm run build` untuk pemeriksaan lokal.


## Catatan penyesuaian PRD 07 (v1.2)

Perubahan berikut menutup selisih antara implementasi dan `07-admin-integration.md`. Terapkan migrasi baru dengan `npx prisma migrate deploy` sebelum menjalankan versi ini.

| Ketentuan PRD 07 | Tambahan |
| --- | --- |
| Acceptance: tanpa toast sukses tiruan | `useAdminData` kini read-only dan setiap aksi simulasi (pesanan, pembayaran, undangan, refund, pelanggan, voucher, laporan, serta tab Hero/Banner/FAQ/Footer) mengembalikan pesan "Mode simulasi…" sebagai error yang dapat ditindaklanjuti. Data contoh tidak lagi diubah di localStorage. Banner simulasi menjelaskan bahwa aksi belum disimpan. |
| `/admin/categories`: CRUD dan pemeriksaan dependensi | Endpoint dan tombol **Hapus** dengan alasan wajib. Penghapusan ditolak bila kategori dipakai template; penonaktifan ditolak dengan jumlah template terbit yang terdampak. Daftar default memakai urutan tampilan, ditambah filter status dan pilihan urutan. |
| `/admin/bundles`: CRUD, status aktif, menjaga snapshot | Endpoint dan tombol **Hapus** dengan alasan wajib. Paket yang pernah dipasang tidak dapat dihapus agar riwayat harga tetap utuh. Paket tidak dapat dinonaktifkan bila menjadi satu-satunya paket aktif template terbit; pesan error menyebut template terkait. |
| Draft/sesi disimpan di server dan pulih setelah refresh | Tabel baru `template_version_editor_states` (migrasi `20261205000000_admin_editor_state`) dan endpoint `/template-versions/:id/editor-state`. Pilihan thumbnail dan draf manifest tersimpan di server tanpa mengubah revisi versi. Thumbnail draf dibersihkan saat gambar slotnya dihapus atau sesi upload dibatalkan. |
| SectionManager: progres dan validasi per section | Upload memakai `XMLHttpRequest` dengan persentase progres per file yang tampil pada baris section, kartu slot gambar, dan CSS/font. Temuan validasi muncul pada section, slot gambar, atau tahap konfigurasi terkait, lengkap dengan tombol menuju tahap yang perlu diperbaiki. Temuan validasi terakhir dipulihkan dari log audit setelah refresh. |
| VersionManager: inspeksi versi lama dan publikasi | Tombol **Inspeksi** di detail template membuka metadata, revisi, checksum, section, gambar, font, dan manifest untuk versi apa pun melalui `GET /template-versions/:id`. Versi READY dapat diterbitkan langsung dari detail dengan konfirmasi; konflik revisi menawarkan muat ulang. |
| `/admin/storage`: metadata objek | Tombol **Detail objek** pada sesi upload menampilkan jenis, target, MIME, ukuran, key permanen dan staging, checksum, asal salinan, serta job cleanup terkait melalui `GET /storage/sessions/:id`. |
| `/admin`: alert operasional | Dashboard menambahkan jumlah versi gagal validasi, sesi upload kedaluwarsa, dan status "Konfigurasi belum lengkap" bila template terbit kurang dari tujuh. |
| Collection: konfigurasi belum lengkap bila kurang dari 7 | Halaman Konten menampilkan "Konfigurasi admin belum lengkap" berdasarkan total template terbit (bukan hasil pencarian), status aktif koleksi, dan jumlah pilihan pada pratinjau. Penyimpanan tetap terkunci sampai tepat tujuh template terbit unik. |
| Error backend yang dapat ditindaklanjuti | Field error ditampilkan dengan label yang mudah dibaca, dan error publikasi `VALIDATION_FAILED` dikelompokkan per sumber (misalnya `sections.cover`), bukan per indeks. |

Verifikasi: `npm run api:test` (8 tes, termasuk skenario PRD 07), `npm run db:test`, `npm run storage:test`, `npm run template:test`, `npm run engine:test`, `npm run lint`, dan `npm run build` lulus.
