# Koleksi 20 template undangan

Folder ini berisi 20 template undangan pernikahan yang siap diimpor ke Admin Temuaku. Setiap template punya identitas visual sendiri. Semua template memakai kontrak engine yang sama, sehingga satu formulir data pembeli cukup untuk ke-20 template.

| # | Template | Kategori | Huruf | Ide visual |
| --- | --- | --- | --- | --- |
| 01 | Maison Blanche | Luxury | Bodoni Moda | Sampul majalah mode, judul tersingkap dengan masker |
| 02 | Botanical Garden | Garden | Cormorant Garamond | Lengkung taman, potret oval, ranting CSS |
| 03 | Eternal Java | Traditional | Cinzel + Lora | Kawung, pintu gebyok yang terbuka, gunungan |
| 04 | Modern Romance | Minimalist | DM Serif Display + DM Sans | Minimalis, tabel waktu, galeri geser |
| 05 | Cinematic Love | Cinematic | Italiana + Manrope | Bingkai letterbox, kredit film, rasio 2.39:1 |
| 06 | The Newspaper | Vintage | UnifrakturMaguntia + Libre Caslon | Koran, foto hitam putih, kolom, iklan baris |
| 07 | Dear Diary | Playful | Caveat + Courier Prime | Buku harian, polaroid, selotip washi |
| 08 | French Countryside | Romantic | Pinyon Script + EB Garamond | Linen bergaris, vinyet oval, lavender, menu bistro |
| 09 | Japanese Zen | Minimalist | Shippori Mincho | Tulisan vertikal, hanko, ensō, galeri shoji |
| 10 | Golden Heritage | Luxury | Playfair Display + EB Garamond | Zamrud dan emas, damask, jendela lengkung istana |
| 11 | Ocean Breeze | Coastal | Josefin Sans | Tepi foto bergelombang, jendela kapal, tiket kapal, kerikil |
| 12 | Fine Art | Editorial | Instrument Serif + Inter | Pameran galeri, bingkai berpassepartout, label dinding |
| 13 | Midnight Promise | Luxury | Poiret One + Tenor Sans | Art deco malam, jendela bertingkat, jam, kartu logam |
| 14 | Tropical Escape | Destination | Fraunces + Outfit | Matahari bergaris, daun palem, label koper, kartu pos |
| 15 | Retro Film | Retro | Bebas Neue + Special Elite | Kotak rol film, negatif, slide 35mm, lembar kontak |
| 16 | The Love Letter | Romantic | Mrs Saint Delafield + Crimson Pro | Amplop bersegel lilin, satu surat panjang, tanda tangan |
| 17 | Architectural | Modern | Space Grotesk | Gambar kerja, garis ukuran, blok judul, diagram gantt |
| 18 | Watercolor Bloom | Romantic | Allura + Quicksand | Noda cat air, bunga CSS, foto bertepi lembut |
| 19 | Celestial | Dreamy | Forum + Cormorant Garamond | Langit malam, orbit, fase bulan, teropong |
| 20 | Nusantara Contemporary | Modern Traditional | Gloock + Plus Jakarta Sans | Bento terakota-nila-kunyit, tumpal, mega mendung |

Hasil uji tiap template ada di [QUALITY_REPORT.md](QUALITY_REPORT.md).

## Isi folder

```
templates/
├── NN-slug/
│   ├── index.html        sumber template (standar impor satu file)
│   ├── meta.json         nama, kategori, palet, huruf, gerak, foto demo per slot
│   ├── manifest.json     manifest v2 (dibuat build)
│   ├── demo-data.json    data demo yang dipakai pratinjau (dibuat build)
│   └── thumbnail.webp    layar pertama di ponsel 390×844 (dibuat qa)
├── shared/
│   ├── fields.json       definisi field standar (label, wajib/opsional, batas panjang); template memakai 9 di antaranya
│   ├── fonts/            44 file WOFF2 (lisensi SIL Open Font License, subset latin)
│   └── assets/images/    foto demo bersama + images.json (ukuran, checksum)
├── tools/                build, qa, serve, overview, review-sheet, prepare-images
├── preview/              katalog pratinjau untuk developer
├── catalog.json          ringkasan 20 template + hasil QA (dibuat build dan qa)
└── dist/                 hasil build, tidak di-commit (.gitignore)
```

## Perintah

Jalankan dari root repo admin (`D:\ADMINADATEMU\admin`):

```bash
node templates/tools/build.mjs            # bangun 20 template dan tulis catalog.json
node templates/tools/build.mjs --only=07  # bangun satu template
node templates/tools/qa.mjs               # uji 9 ukuran layar, fungsi, metrik lab, thumbnail
node templates/tools/serve.mjs            # katalog pratinjau di http://localhost:4610/preview/
```

`qa.mjs` memakai Chrome atau Edge lokal melalui `puppeteer-core`. Bila Chrome ada di lokasi lain, set `CHROME_EXECUTABLE_PATH`. Build menghapus `dist/NN-slug/` termasuk screenshot QA, jadi jalankan `qa.mjs` lagi setelah build.

## Cara kerja build

`build.mjs` memakai modul engine yang sama dengan Admin. Template tidak punya jalur render sendiri.

1. `index.html` dibaca oleh `importTemplateHtml`, importer yang sama dengan **Admin › Template › Impor dari 1 file HTML**. Build gagal bila importer mengubah apa pun selain melepas pembungkus `<html>`/`<head>`.
2. Section, slot gambar, dan komponen dari importer digabung dengan `shared/fields.json` menjadi `manifest.json`, lalu diperiksa oleh `parseManifest`.
3. `dist/NN-slug/package/` berisi berkas yang disimpan wizard: `manifest.json`, `style.css`, `sections/*.html`, dan `assets/*.woff2`.
4. `dist/NN-slug/index.html` adalah dokumen hasil `renderDocument` dengan data demo dan galeri 7 foto. `minimal.html` hanya memakai field wajib, tanpa foto, dengan tanggal yang sudah lewat.

## Kontrak field

Form edit pembeli dibuat singkat: semua template memakai 9 field yang sama dari `shared/fields.json`.

- **Wajib (4):** `groom_name`, `bride_name`, `event_date` (datetime, tanggal dan jam acara), `event_location` (location, alamat acara).
- **Opsional (5):** `venue_name` (nama tempat), `groom_photo`, `bride_photo`, `gallery_photos` (maks. 20) dan `music`.
- Satu acara saja ("Akad & Resepsi"). Ayat (QS. Ar-Rum: 21) dan pesan penutup adalah teks tetap di desain. Tidak ada section cerita, RSVP, amplop digital, nama orang tua, atau tagar. `shared/fields.json` masih menyimpan definisi field lama itu, tetapi tidak ada template yang memakainya.
- **Slot desain:** `image_1` sampai `image_3`, foto milik template yang diunggah admin. Label tiap slot ada di `meta.json` → `imageSlots`.
- **Komponen:** `opening`, `countdown`, `gallery`, `music_player`, `google_maps`. Tautan peta selalu `{{maps_url}}`, yang dibuat engine dari `event_location`.

Field opsional yang kosong tidak meninggalkan ruang kosong. Elemen `.opt:empty` (misalnya nama tempat yang kosong) disembunyikan, dan foto pembeli yang kosong disembunyikan engine. `minimal.html` dipakai untuk memeriksa hal ini.

## Impor ke Admin

Cara cepat untuk semua template: `node scripts/template-collection-import.mjs` (dry-run, tidak menulis apa pun) lalu `--apply`. Skrip membuat draft lewat layanan yang sama dengan wizard, memasang folder "Foto dasar Temuaku", dan tidak menerbitkan apa pun. Paket, harga, dan visibilitas diatur di Admin. Pemetaan kategori ada di bagian atas skrip.

Cara manual, untuk setiap template:

1. Buat draft template di Admin. Isi nama, slug, kategori, dan deskripsi dari `meta.json`.
2. Di tahap **Section**, pilih **Impor dari 1 file HTML** lalu unggah `NN-slug/index.html`. Periksa laporan impornya: laporan harus kosong, kecuali pelepasan pembungkus dokumen. Klik **Terapkan**.
3. Di tahap **Gambar**, unggah foto untuk `image_1` sampai `image_3`. Rasio yang disarankan ada di `imageSlots` pada `meta.json`. Pasang folder foto bersama "Foto dasar Temuaku" untuk mengisi foto contoh mempelai.
4. Di tahap CSS/font, unggah semua berkas `dist/NN-slug/package/assets/*.woff2`. Nama berkas harus sama karena CSS merujuk `assets/<nama>.woff2`.
5. Di tahap konfigurasi, impor `NN-slug/manifest.json` agar label, batas panjang, dan urutan field sama dengan template lain.
6. Validasi, pratinjau, lalu terbitkan.

## Penyimpanan objek dan CDN

Saat ini produksi menyimpan paket template di Supabase Storage. Bucket `template-files` menyimpan section, CSS, manifest, dan font. Bucket `template-images` menyimpan gambar desain. Bucket `invitation-media` menyimpan foto pembeli. Isi paket tidak bergantung pada penyedia penyimpanan:

- Semua rujukan di dalam paket bersifat relatif (`assets/*.woff2`). Gambar dirujuk lewat placeholder yang diisi engine dengan URL publik.
- Saat render, engine menyisipkan font sebagai `data:` URL. Dokumen tamu tidak memuat font lintas origin, sehingga tidak butuh pengaturan CORS untuk font.
- CSP dokumen membatasi `img-src` dan `media-src` ke satu origin, yaitu origin URL storage (`SUPABASE_URL`, lihat `engine/service.mjs`). Server saat ini hanya punya adapter Supabase (`src/lib/server/storage/supabase.mjs`). Pindah ke penyimpanan lain yang kompatibel S3, misalnya Cloudflare R2 dengan domain CDN, butuh adapter baru dengan antarmuka yang sama: URL publik, URL bertanda tangan, dan hapus objek. Origin CSP lalu harus diturunkan dari domain baru itu. Template dan paketnya tidak perlu diubah.
- Bila CDN dipasang di depan bucket, pakai cache panjang untuk objek berversi. Kunci objek per versi tidak pernah ditimpa. Untuk `GET`/`HEAD` dari domain undangan, CORS hanya perlu bila browser mengambil objek lewat `fetch`. Tag `<img>` biasa tidak membutuhkannya.

Saran pemetaan folder di penyimpanan objek, mengikuti namespace versi yang sudah dipakai loader:

```
template-files/<template-id>/<version-id>/manifest.json
template-files/<template-id>/<version-id>/style.css
template-files/<template-id>/<version-id>/sections/<urutan>-<key>.html
template-files/<template-id>/<version-id>/assets/<font>.woff2
template-images/<template-id>/<version-id>/image-01.webp … image-03.webp
```

## Menambah atau mengubah template

- Pakai hanya tag dan atribut yang diizinkan validator (`src/lib/server/storage/verify.mjs`). Tag `main`, atribut `style`, `fetchpriority`, dan `srcset` tidak diizinkan.
- CSS tidak boleh memakai `url()` selain `assets/*.woff2` di dalam `@font-face`. Gradien boleh dipakai.
- Template tidak boleh berisi JavaScript. Animasi memakai CSS, termasuk scroll-driven animation (`animation-timeline: view()`) di dalam `@supports`. Setiap animasi dibungkus `prefers-reduced-motion: no-preference`.
- Paling banyak 2 file font (`STORAGE_MAX_FONTS`). Jangan menambah file italic terpisah bila template sudah memakai 2 font.
- Elemen sampul yang menjadi LCP tidak boleh dimulai dari `opacity: 0`, karena Chrome tidak akan mencatat LCP. Pakai `transform` atau `clip-path` parsial.
- Jalankan `build.mjs --only=NN`, lalu `qa.mjs --only=NN`, lalu periksa screenshot di `dist/NN-slug/shots/`.
