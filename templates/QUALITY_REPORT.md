# Laporan kualitas · 20 template undangan

Tanggal uji: 11 Desember 2026. Hasil mentahnya ada di `catalog.json` (field `qa`) dan `dist/qa-results.json`. Ringkasan per template di bawah memakai hasil terakhir `node templates/tools/qa.mjs`.

## Ringkasan

| Pemeriksaan | Hasil |
| --- | --- |
| Template dibangun lewat importer dan engine asli | 20/20 (`build.mjs`, laporan impor kosong) |
| Manifest lolos `parseManifest` | 20/20 · 8 section, 8 field (4 wajib), 3 slot gambar, 5 komponen |
| Tata letak pada 9 ukuran layar (320–1920 px, termasuk lanskap 844×390) | 20/20 tanpa temuan |
| Fungsi (tombol buka, hitung mundur, tautan Maps, galeri, musik, Tab) | 20/20 |
| Data minimal (hanya field wajib, tanggal lewat, tanpa foto) | 20/20 · "Acara telah dimulai", tidak ada gambar rusak |
| CLS | 0 di 20 template |
| JavaScript template | 0 byte. Satu-satunya skrip adalah helper engine (1.544 byte, sama untuk semua) |
| Test suite admin (`node --test tests/*.test.mjs`) | 112 lulus, 0 gagal (setelah form diringkas) |
| ESLint pada berkas yang diubah | tanpa temuan |

## Yang diuji dan caranya

`qa.mjs` membuka `dist/NN-slug/index.html` dan `minimal.html` di Chrome lokal (puppeteer-core) lewat server lokal.

- **Tata letak**, pada 320×640, 360×740, 390×844, 430×932, 768×1024, 1024×768, 1440×900, 1920×1080, dan 844×390. Yang diperiksa: overflow horizontal, teks keluar layar atau terpotong, target sentuh di bawah 44×44 px, gambar rusak, dan placeholder `{{…}}` yang tersisa. Pemeriksaan memakai `prefers-reduced-motion: reduce`, sehingga posisi akhir tanpa animasi juga teruji.
- **Fungsi.** Tombol buka menggulir ke section berikutnya, hitung mundur berjalan, semua tautan peta berupa URL Google Maps yang aman, galeri berisi 7 foto, tombol musik tersembunyi bila tidak ada musik, dan elemen pertama yang terfokus dengan Tab adalah tombol buka.
- **Metrik lab** pada 390×844 (mobile, DPR 2, cache mati), diukur sebelum menggulir: LCP, CLS, byte yang ditransfer, dan byte skrip inline.
- **Thumbnail** 390×844 dengan gerak dikurangi, serta screenshot 390, 1440, dan minimal-390 di `dist/NN-slug/shots/`. Semua screenshot sudah ditinjau secara visual.

## Hasil per template

LCP dan transfer awal adalah satu kali ukur di mesin lokal, setelah form diringkas. Ini bukan Lighthouse dan bukan data lapangan.

| # | Template | Kategori | QA | LCP lab | CLS | Transfer awal | Dokumen | Font |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 01 | Maison Blanche | Luxury | lulus | 2.408 ms | 0 | 578 KB | 57 KB | 2 |
| 02 | Botanical Garden | Garden | lulus | 596 ms | 0 | 612 KB | 77 KB | 2 |
| 03 | Eternal Java | Traditional | lulus | 1.252 ms | 0 | 586 KB | 62 KB | 2 |
| 04 | Modern Romance | Minimalist | lulus | 344 ms | 0 | 384 KB | 65 KB | 2 |
| 05 | Cinematic Love | Cinematic | lulus | 392 ms | 0 | 468 KB | 46 KB | 2 |
| 06 | The Newspaper | Vintage | lulus | 3.028 ms | 0 | 650 KB | 82 KB | 2 |
| 07 | Dear Diary | Playful | lulus | 1.016 ms | 0 | 551 KB | 102 KB | 2 |
| 08 | French Countryside | Romantic | lulus | 724 ms | 0 | 648 KB | 96 KB | 2 |
| 09 | Japanese Zen | Minimalist | lulus | 496 ms | 0 | 439 KB | 49 KB | 1 |
| 10 | Golden Heritage | Luxury | lulus | 304 ms | 0 | 492 KB | 74 KB | 2 |
| 11 | Ocean Breeze | Coastal | lulus | 268 ms | 0 | 473 KB | 51 KB | 2 |
| 12 | Fine Art | Editorial | lulus | 224 ms | 0 | 374 KB | 75 KB | 2 |
| 13 | Midnight Promise | Luxury | lulus | 236 ms | 0 | 237 KB | 54 KB | 2 |
| 14 | Tropical Escape | Destination | lulus | 516 ms | 0 | 338 KB | 60 KB | 2 |
| 15 | Retro Film | Retro | lulus | 480 ms | 0 | 545 KB | 106 KB | 2 |
| 16 | The Love Letter | Romantic | lulus | 396 ms | 0 | 476 KB | 66 KB | 2 |
| 17 | Architectural | Modern | lulus | 280 ms | 0 | 255 KB | 56 KB | 2 |
| 18 | Watercolor Bloom | Romantic | lulus | 388 ms | 0 | 606 KB | 74 KB | 2 |
| 19 | Celestial | Dreamy | lulus | 332 ms | 0 | 509 KB | 80 KB | 2 |
| 20 | Nusantara Contemporary | Modern Traditional | lulus | 252 ms | 0 | 595 KB | 67 KB | 2 |

"Dokumen" adalah ukuran HTML hasil render, termasuk CSS dan font yang disisipkan sebagai `data:` URL. Setiap dokumen memuat satu gambar secara eager, yaitu gambar section pertama.

Catatan pengukuran:

- Template 04, 06, 08, 10, 12, 14, 16, dan 19 diukur ulang setelah file font italic dihapus (lihat Keterbatasan). Angkanya tetap berubah antar-run: 08 mencatat 2.724 ms lalu 788 ms, 19 mencatat 1.584, 2.324, 1.396, lalu 960 ms. Angka yang dipakai adalah run terakhir.
- Hasil berubah antar-run. Pada run penuh pertama, 06 mencatat LCP 6.396 ms dengan transfer hanya 338 KB, artinya pengukuran terpotong. Dua run ulang memberi 1.088 ms dan 872 ms. Angka yang dipakai adalah run terakhir.
- Transfer awal 10 template melewati 500 KB (01, 02, 03, 06, 07, 08, 15, 18, 19, 20). Isinya dokumen (font tertanam), foto sampul, dan foto lazy di dekat layar pertama yang langsung dimuat Chrome. Penyumbang terbesar adalah foto demo: `venue.webp` 387 KB dan `gallery-04.webp` 271 KB. Di produksi ukuran ini bergantung pada foto yang diunggah admin dan pembeli. Engine belum mendukung `srcset`, sehingga ponsel menerima foto ukuran penuh.

## Diferensiasi desain

Setiap template punya sistem visual sendiri. Tidak ada dua template yang berbagi kombinasi huruf, palet, bentuk bingkai foto, atau perlakuan galeri.

| # | Sampul | Bingkai foto | Acara | Galeri | Gerak khas |
| --- | --- | --- | --- | --- | --- |
| 01 | Sampul majalah | Potongan editorial | Dua kolom editorial | Grid 12 kolom | Judul tersingkap masker |
| 02 | Lengkung taman, split di desktop | Oval cameo | Kartu lengkung | Lengkung berulang | Naik perlahan |
| 03 | Pintu gebyok terbuka | Gunungan clip-path | Panel kawung | Pola 3n+1 | Pintu membuka |
| 04 | Tipografi minimal | Persegi bersih | Tabel waktu `dl` | Strip geser scroll-snap | Judul bergeser |
| 05 | Letterbox film | Still 2.39:1 | Kredit film | Rol film | Layar hitam memudar |
| 06 | Kepala koran | Hitam putih | Kolom berita | Foto berita | Tinta muncul |
| 07 | Kertas bergaris | Polaroid berselotip | Daftar tugas | Polaroid miring | Tulisan tangan berjalan |
| 08 | Linen bergaris | Vinyet oval | Menu bistro bertitik | Grid berbingkai | Ranting lavender |
| 09 | Tulisan vertikal | Persegi di atas washi | Daftar bergaris | Kisi shoji | Turun pelan |
| 10 | Bingkai ornamen | Jendela lengkung bergaris emas ganda | Panel berpuncak lengkung | Arkade lengkung | Kilau emas sekali |
| 11 | Foto bertepi gelombang di atas pasir | Jendela kapal bertali | Tiket kapal berlubang | Kerikil organik | Ombak bergulir |
| 12 | Poster pameran | Bingkai berpassepartout dan label dinding | Jadwal pameran | Susunan salon | Lampu galeri menyala |
| 13 | Jendela deco bertingkat dan sinar | Bingkai bersudut potong | Kartu bersudut potong | Ubin bersudut potong | Jarum jam berputar |
| 14 | Matahari bergaris dan daun palem | Kapsul dan label koper | Itinerary bertab warna | Masonry kolom (mobile) | Daun bergoyang |
| 15 | Kotak rol film | Cetakan foto, negatif berlubang, slide 35mm | Label kaleng film | Lembar kontak | Foto "dicuci" |
| 16 | Amplop bersegel lilin | Sudut foto pada surat | Kartu terselip berpita | Foto terselip miring | Tutup amplop terbuka |
| 17 | Gambar kerja dan blok judul | Garis ukuran | Tabel jadwal | Grid modular bergaris | Garis tergambar |
| 18 | Noda cat air | Tepi lembut (masker) | Kartu ber-wash | Ubin bertepi lembut | Pigmen menyebar |
| 19 | Langit berbintang dan bulan | Orbit dengan planet | Kartu bintang | Planet bulat | Planet beredar |
| 20 | Ubin bento | Ubin membulat | Ubin warna dan mega mendung | Bento foto | Ubin menyatu |

Kolom Acara menjelaskan gaya kartunya. Sejak form diringkas, tiap template hanya menampilkan satu kartu ("Akad & Resepsi"), diletakkan di tengah.

## Aksesibilitas

Yang sudah dikerjakan:

- Semua template memakai `lang="id"`, satu `h1` di sampul, dan judul section berurutan.
- Foto punya alt deskriptif. Ornamen ditandai `aria-hidden`.
- Tombol musik punya `aria-label`.
- Setiap template punya gaya `:focus-visible` sendiri.
- Target sentuh minimal 44 px, diperiksa otomatis.
- Semua gerak hanya berjalan dengan `prefers-reduced-motion: no-preference`. Tanpa dukungan scroll-driven animation, konten langsung tampil karena animasinya ada di dalam `@supports`.

Yang belum diuji:

- Kontras warna belum diukur dengan alat, hanya diperiksa visual pada screenshot. Teks kecil berwarna lembut perlu dicek ulang dengan alat kontras sebelum klaim WCAG AA. Contohnya label pada 12 Fine Art dan 18 Watercolor Bloom, serta teks emas pucat di atas nila pada 19 Celestial.
- Belum diuji dengan pembaca layar.

## Keterbatasan yang diketahui

Keterbatasan dari engine saat ini. Template mengikuti engine tanpa mengubahnya:

- Template tidak boleh berisi JavaScript. Efek "muncul saat digulir" memakai CSS scroll-driven animation, bukan Intersection Observer. Di browser yang belum mendukungnya, konten tampil tanpa animasi.
- Engine tidak punya nama tamu per tautan. Sampul memakai sapaan tetap "Kepada Yth. Bapak/Ibu/Saudara/i".
- Form edit pembeli sengaja diringkas menjadi 8 field (nama mempelai, tanggal, tempat dan alamat, foto, galeri, musik). Section cerita, RSVP, dan amplop digital, kartu resepsi, nama orang tua, dan tagar dihapus dari ke-20 template. Ayat dan pesan penutup menjadi teks tetap.
- Tidak ada lightbox galeri dan tidak ada `srcset`.
- Hanya satu acara dan satu tautan peta, dibuat dari `event_location`.
- Paling banyak 2 file font per template (`STORAGE_MAX_FONTS=2` di produksi; batas ini juga dicek engine saat render). Template 04, 06, 08, 10, 12, 14, 16, dan 19 semula memakai 3 file, yang ketiga versi italic. File italic itu dihapus, jadi teks miring di template tersebut adalah italic tiruan buatan browser, bukan huruf italic asli. Bentuknya kurang halus, terutama pada DM Serif Display (04), Playfair Display (10), Instrument Serif (12), Fraunces (14), dan Cormorant Garamond (19). Screenshot 04 sudah diperiksa dan teksnya tetap terbaca.
- Di katalog produksi, galeri demo diisi foto desain (maksimal 3). Galeri 7 foto hanya tampil bila pembeli mengunggah galeri. Pratinjau lokal mensimulasikan galeri 7 foto.

Keterbatasan pengujian:

- Pengujian hanya di Chrome desktop dengan emulasi mobile. Safari iOS, Firefox, Android, dan perangkat fisik belum diuji. Fitur yang dipakai antara lain `:has()`, `mask-composite`, `writing-mode`, properti `translate`/`rotate`, dan `animation-timeline`. Template yang bergantung pada `mask` (11, 14, 15, 16, 18) sudah memakai awalan `-webkit-`.
- Lighthouse dan WebPageTest tidak dijalankan. Angka performa adalah metrik lab sekali ukur.
- Ke-20 template sudah diimpor ke produksi sebagai draft lewat `scripts/template-collection-import.mjs`, dan semuanya lolos pemeriksaan paket (pemeriksa yang sama dengan tombol Validasi). Validasi resmi, pratinjau di Admin, dan penerbitan belum dilakukan karena paket dan harga belum ditetapkan. Tampilan dari Storage produksi belum dilihat langsung.
- Screenshot QA memaksa semua foto dimuat (`loading` diubah ke eager setelah metrik diukur) supaya bingkai tidak kosong. Hal ini tidak memengaruhi angka LCP dan transfer.

## Perubahan di luar folder template

`src/lib/server/templates/engine/manifest.mjs` sekarang punya nilai contoh untuk field baru: nama lengkap, orang tua, resepsi, cerita, rekening, dan lainnya. Tanggal dan lokasi resepsi kini memakai nilai contoh sendiri, tidak lagi menyalin akad. Perubahan ini memengaruhi pratinjau admin dan demo katalog untuk template yang sudah ada begitu dideploy. Data pembeli tidak terpengaruh. Satu asersi di `tests/template-import.test.mjs` disesuaikan dengan nilai contoh baru. Setelah form diringkas, nilai contoh `event_location` menjadi "Gedung Kirana, Jakarta Selatan" (nama tempat dan alamat, sesuai isian lokasi di editor), dan asersi tautan Maps di tes yang sama ikut disesuaikan.
