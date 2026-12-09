# Laporan Performa Web — Temuaku (9 Desember 2026)

Dasar: Advanced Web Performance PRD v2.0. Belum ada yang di-deploy. Migrasi `20261222_preview_shot_variants` **belum** diterapkan ke produksi.

**Ringkasan.** Di ponsel lambat, LCP beranda turun dari 5,1 s ke 2,4 s. Katalog turun dari 4,1 s ke 3,2 s, dan halaman detail dari 2,7 s ke 2,1 s. JavaScript awal turun 120–130 KB di setiap rute, dan transfer beranda turun 20%.

Yang tetap utuh: desain, 7 slide, maks. 3 template unggulan, alur WhatsApp, dan SEO.

Yang belum memenuhi anggaran:
- LCP katalog: 3,2 s, target 2,5 s;
- JS katalog dan detail: 209–212 KB, target 200 KB.

Varian gambar 480 px untuk kartu sudah dibuat (−49% byte gambar pratinjau), tetapi baru berlaku setelah migrasi dan deploy admin.

## Kondisi pengukuran

| | |
|---|---|
| Build | `next build` produksi, dijalankan lokal (`next start`). API: `https://temuakuadmin.vercel.app` (data produksi, hanya baca). |
| Perangkat | Chrome headless, viewport ponsel 390×844 @2x. |
| Jaringan / CPU | Slow 4G 1,6 Mbps / 150 ms (CDP), CPU ×4. |
| Lari | 5 cold (cache kosong) + 5 warm per rute. Angka di bawah adalah **median**; rentang ada di JSON. |
| Alat | `tests/e2e/web-perf.mjs` (LCP/FCP/TTFB/CLS/TBT, byte per jenis, gambar kebesaran, gambar lazy di viewport) dan `tests/e2e/perf-regression.mjs` (regresi fungsional). |
| Sebelum | Frontend `e29657c` + admin `6bea0a7`. |
| Sesudah | Perubahan di laporan ini (belum di-commit saat diukur). Frontend belum menerima `previewImageSrcSet` dari API produksi, jadi angka "sesudah" **belum** memuat penghematan varian 480 px. |

Lighthouse dan lab desktop tidak dijalankan (lihat NOT RUN). TBT adalah diagnostik lab, bukan INP lapangan.

## Sebelum → sesudah (ponsel, cold, median)

| Rute | LCP (ms) | FCP (ms) | CLS | TBT (ms) | Transfer (KB) | JS (KB) | Gambar (KB) | Heap (MB) | LCP warm (ms) |
|---|---|---|---|---|---|---|---|---|---|
| `/` | 5104 → **2384** | 1416 → 1520 | 0 → 0 | 160 → 214 | 1040 → **838** | 313 → **192** | 557 → 476 | 6,4 → 5,3 | 512 → 364 |
| `/template` | 4064 → **3240** | 1268 → 1712 | 0 → 0 | 216 → 249 | 897 → **767** | 340 → **209** | 387 → 387 | 5,8 → 5,2 | 708 → 716 |
| `/template/doodle` | 2724 → **2096** | 1300 → 1464 | 0 → 0 | 180 → 241 | 568 → **443** | 338 → **212** | 55 → 55 | 5,7 → 5,1 | 660 → 672 |
| `/template/doodle/preview` | 1024 → 1032 | 1024 → 1032 | 0 → 0 | 163 → 94 | 382 → **315** | 232 → **165** | 0 → 0 | 4,2 → 3,7 | 288 → 352 |
| `/ali` (undangan terbit) | 2732 → tidak diukur ulang | | | | 474 | 0 | 468 | | |

Varian 480 px (diukur pada 7 pratinjau produksi): 384 KB → 196 KB (−49%), per kartu 22–37 KB. Ini masuk anggaran PRD §4 (30–80 KB). Setelah deploy, byte gambar `/template` diperkirakan turun ±190 KB. LCP katalog diperkirakan membaik ±150 ms, karena gambar LCP 55 KB menjadi 28 KB. Ini perkiraan, belum pengukuran.

### Penyebab dan perbaikan

| Temuan sebelum | Perbaikan |
|---|---|
| LCP beranda ponsel adalah `background-image` CSS. Browser baru menemukannya setelah CSS selesai dimuat, dan foto desktop 1920 px ikut diunduh di ponsel. | Hero memakai `<picture>` dengan `<img fetchpriority="high">` di HTML server. Breakpoint yang tersembunyi diisi GIF 1×1, sehingga tiap viewport hanya mengunduh satu hero (ADV-01). |
| Gambar LCP katalog dan detail di-*lazy-load*. | Kartu pertama `fetchpriority="high"`, kartu 2–4 `eager`, sisanya lazy. Sampul detail `high`. Tidak ada `preload` ganda. |
| Coverflow mengunduh 7 pratinjau 780 px sekaligus saat halaman dibuka. | Kartu aktif dan tetangganya dimuat langsung. Sisanya dimuat setelah `load` + idle (maks. 3 s). Ketujuh slide tetap tampil dan bisa dinavigasi. |
| Library `motion` (±51 KB) dimuat di setiap halaman untuk dua efek. | Efek yang sama ditulis ulang dengan IntersectionObserver dan rAF (transform/opacity saja, mati saat reduced motion). Dependensi dihapus. |
| `supabase-js` (±60 KB) dimuat untuk setiap pengunjung, termasuk tamu. | Diimpor dinamis hanya jika sesi mungkin ada atau saat dialog login dipakai. Tamu tidak mengunduhnya (diverifikasi: 0 permintaan auth/REST, tidak ada chunk supabase). |
| Ornamen hero 1080 px dipakai di ukuran ±140 px. | Varian 280 px (16,7 KB). |
| Pratinjau kartu 780 px tampil di 243–347 px (ADV-07). | Varian WebP 480 px dibuat saat unggah, `srcset` + `sizes` dikirim lewat API. Gambar yang sudah ada diisi bertahap oleh langkah `previews` di worker (5 per jalan). |

### Konsekuensi yang diterima: FCP naik 100–440 ms

Gambar LCP yang diprioritaskan kini berbagi bandwidth 1,6 Mbps dengan CSS, font, dan JS sejak awal. Dulu gambar itu lazy dan baru diunduh setelah render.

Pertukarannya: LCP −630 s.d. −2720 ms, FCP +100 s.d. +440 ms. Median FCP tetap ≤ 1,8 s (ambang "baik" web.dev).

Sudah dicoba: hanya kartu pertama yang eager. Hasilnya FCP katalog 1524 ms, tetapi 3 gambar yang terlihat jadi lazy, yang melanggar PRD §11.1 P1. Percobaan dibatalkan.

TBT naik 30–60 ms di tiga rute. Rentang per lari 13–372 ms tumpang-tindih dengan sebelum (72–379 ms), jadi ini belum bisa dibedakan dari noise. Lab TBT juga bukan INP. Perlu dipantau dengan data lapangan.

## Status per kasus

PASS = lulus dengan bukti. FAIL = gagal. BLOCKED = butuh data, izin, atau perangkat yang belum ada. NOT RUN = belum dijalankan.

| ID | Status | Bukti / alasan |
|---|---|---|
| PERF-01 Beranda cold ponsel | PASS | LCP 2384 ms (rentang 2256–2852), CLS 0, transfer 838 KB ≤ 1 MB, JS 192 KB ≤ 200 KB. Tidak ada halaman kosong. |
| PERF-02 Kunjungan ulang | PASS | Warm: 30 KB transfer, LCP 364 ms. Tidak ada permintaan ganda; katalog benar. |
| PERF-03 Geser 7 slide | PASS | Panah ×7: penghitung 1/07 → … → 7/07 → 1/07, 7 link Explore berbeda, 7/7 gambar terdekode. Jank tidak diukur dengan trace. |
| PERF-04 Cari/filter cepat | NOT RUN | Kode pencarian tidak diubah. |
| PERF-05 Gulir katalog | PASS | 0 gambar lazy di viewport, kartu ke-5 dst. lazy, CLS 0. |
| PERF-06 Pratinjau buka/tutup ×20 | PASS | Heap setelah GC: 3,9 → 4,3 → 4,5 MB (siklus 2/10/20). Listener 390 → 381. Tersisa 1 iframe pratinjau tersembunyi, karena router Next.js menyimpan rute terakhir; tidak bertambah. |
| PERF-07 Editor + 4 foto | NOT RUN | Butuh akun dan data pelanggan uji; editor tidak diubah. |
| PERF-08 Undangan terbit | NOT RUN | Tidak diubah. Baseline `/ali` tercatat; foto pelanggan 1080 px tampil di 325 px (lihat Sisa pekerjaan). |
| PERF-09 Tab tersembunyi | NOT RUN | Efek hero memakai rAF, yang otomatis berhenti saat tab tersembunyi; belum diverifikasi. |
| PERF-10 Jaringan lambat / offline | NOT RUN | Slow 4G diukur; offline belum. |
| PERF-11 Alur dibantu admin | PASS | CTA `wa.me/62857…` tampil di detail. 0 permintaan Snap/Midtrans di beranda, katalog, detail, pratinjau, keranjang. |
| PERF-12 Sandbox pembayaran otomatis | BLOCKED | Mode `ADMIN_ASSISTED`; Sandbox belum diizinkan. |
| PERF-13 Invalidasi cache | NOT RUN | Cache katalog tidak diubah. |
| PERF-14 Undangan privat/kedaluwarsa | NOT RUN | Tidak ada cache baru. Rute undangan tidak diubah. |
| PERF-15 Aksesibilitas | PASS | Reduced motion: 0 animasi, semua seksi tampil penuh, hero tanpa transform. Coverflow merespons ArrowRight. Fokus dan sentuhan tidak diuji terpisah. |
| PERF-16 Regresi | PASS sebagian | 7 slide PASS; 262/262 tes admin PASS. Unggulan maks. 3: **BLOCKED**, karena admin belum memilih template unggulan sehingga seksinya tersembunyi (sesuai desain; batas 3 ada di kode). Favorit dan riwayat tidak diuji ulang. |
| ADV-01 Waterfall LCP | PASS | 390 px: hanya `mobile-wedding-couple.webp`, high priority, LCP. 1440 px: hanya `wedding-placeholder.webp`, LCP. Tidak ada hero ganda. |
| ADV-02 Tanpa chunk berat di beranda | PASS | 10 chunk JS di HTML beranda diperiksa: tidak ada kode editor (`beforeunload`), iframe pratinjau, Snap, atau supabase-js. Tamu: 0 permintaan auth/REST/Midtrans. |
| ADV-03 7 kartu tanpa 7 pratinjau hidup | PASS | Coverflow memakai gambar statis; iframe hanya di `/preview`. |
| ADV-04 Heap pratinjau ×20 | PASS | Sama dengan PERF-06. |
| ADV-05 Trace geser + ketik | NOT RUN | |
| ADV-06 Offline / save-data | NOT RUN | |
| ADV-07 Varian sesuai lebar tampil | BLOCKED | Kode dan tes siap (srcset 480w/780w). Menunggu migrasi `20261222`, deploy admin, dan backfill. Saat ini kartu masih memakai master 780 px di 243–347 px. |
| ADV-08 Invalidasi katalog | NOT RUN | |
| ADV-09 Autosave editor | NOT RUN | |
| ADV-10 Cache konten privat | NOT RUN | Tidak ada cache baru. |
| ADV-11 Kunjungan ulang dan tombol kembali | PASS | Warm dan kembali dari pratinjau ×20 berfungsi. Satu-satunya `beforeunload` ada di editor undangan (peringatan perubahan belum tersimpan), bukan analitik. |
| ADV-12 Android/iOS fisik | BLOCKED | Tidak ada perangkat fisik. |
| ADV-13 Tanpa regresi | PASS sebagian | WhatsApp, keranjang, 7 slide, reduced motion, dan keyboard PASS. Unggulan BLOCKED (lihat PERF-16). SEO tidak diubah (metadata, sitemap, robots tidak tersentuh) dan tidak diuji ulang. |

### Anggaran (PRD §2, lab)

| Anggaran | `/` | `/template` | `/template/[slug]` | `/preview` |
|---|---|---|---|---|
| LCP ≤ 2,5 s | PASS 2,38 | **FAIL 3,24** | PASS 2,10 | PASS 1,03 |
| JS awal ≤ 200 KB | PASS 192 | **FAIL 209** | **FAIL 212** | PASS 165 |
| Transfer beranda ≤ 1 MB | PASS 838 | | | |
| CLS ≤ 0,1 | PASS 0 | PASS 0 | PASS 0 | PASS 0 |

Remediasi untuk yang FAIL:
- **LCP katalog:** varian 480 px (sudah siap). Langkah berikutnya: satu pohon DOM untuk kartu ponsel dan desktop, lalu ukur ulang.
- **JS 209–212 KB:** selisihnya 9–12 KB dan berasal dari chunk framework bersama (70 KB + 46 KB). Usulan: terima sebagai pengecualian, atau audit `lucide-react` dan provider global pada putaran berikut.

## Berkas yang berubah

**Frontend** (`D:\ADATEMU\adatemu`):
- `package.json`, `package-lock.json`: hapus `motion`.
- `src/components/editorial-motion.jsx`: efek hero dan reveal tanpa library. `globals.css`: keyframe `reveal-in`.
- `src/lib/supabase.js`: `loadSupabase()` dinamis dan `currentAccessToken()` tanpa memuat SDK untuk tamu. `account.jsx`, `checkout.jsx` dan `lib/api.js` menyesuaikan.
- `src/components/media-image.jsx`: `<img>` biasa dengan `srcSet`/`sizes`/`loading`/`fetchPriority`.
- `invitation-card.jsx`, `template-catalog.jsx`, `template-detail.jsx`, `cart-page.jsx`, `mobile-featured.jsx`, `lib/templates.js`: prioritas gambar dan `previewImageSrcSet`.
- `coverflow-gallery.jsx`: penjadwalan gambar (aktif + tetangga dulu).
- `mobile-home.jsx`, `landing-sections.jsx`, `mobile.css`, `lib/demo-assets.js`: hero `<picture>` per viewport.
- `public/images/invitation-botanicals-280.webp`: ornamen 280 px.

**Admin** (`D:\ADMINADATEMU\admin`):
- `prisma/migrations/20261222000000_preview_shot_variants/`, `schema.prisma`: kolom `small_key` dan `small_width` (nullable, aditif).
- `src/lib/server/templates/preview-shots.mjs`: varian 480 px saat unggah, plus `fillVariants()` untuk backfill. `user-api/jobs.mjs` memanggilnya di langkah `previews`.
- `src/lib/server/user-api/catalog.mjs`: `previewImageSrcSet` di respons katalog.
- `src/lib/server/admin-api/catalog.mjs`: hapus permanen ikut membersihkan berkas varian.
- Tes: `tests/user/preview-shots.test.mjs`, `tests/user/catalog.test.mjs`, `tests/admin-api.test.mjs`.
- Alat ukur: `tests/e2e/web-perf.mjs`, `tests/e2e/perf-regression.mjs`.

Verifikasi:
- admin: `node --test` 262/262 PASS, `next build` OK;
- frontend: `eslint` bersih, `next build` OK.

`eslint` admin masih melaporkan 1 error lama di `src/components/admin/live/common.jsx:44` (`<a href="/login/">`). Berkas itu tidak diubah di pekerjaan ini.

## Urutan rilis (butuh izin)

1. Terapkan migrasi `20261222` ke database produksi. Migrasinya aditif: dua kolom nullable dan constraint.
2. Deploy admin. **Migrasi harus lebih dulu**, karena kueri katalog membaca `small_key`.
3. Worker `previews` mengisi varian untuk gambar lama, 5 per jalan.
4. Deploy frontend. Aman sebelum atau sesudah langkah 1–3: tanpa `previewImageSrcSet`, kartu memakai master seperti sekarang.
5. Ukur ulang di produksi dengan `web-perf.mjs --site https://temuaku.com`, lalu kumpulkan data lapangan.

## Rencana rollback

- **Frontend:** revert commit performa lalu deploy ulang. Tidak ada perubahan data.
- **Admin:** revert commit lalu deploy ulang. Kolom `small_key`/`small_width` boleh dibiarkan karena nullable dan tidak dibaca kode lama.
- **Jika migrasi harus dibatalkan:**
  1. revert kode admin dan deploy;
  2. `ALTER TABLE public.template_preview_shots DROP CONSTRAINT template_preview_shots_small_check, DROP COLUMN small_key, DROP COLUMN small_width;`
  3. hapus objek `previews/*-w480.webp` di bucket gambar (opsional; tidak dirujuk lagi).

## Sisa pekerjaan

1. Varian foto pelanggan di undangan terbit: 1080 px tampil di 325 px (`/ali`). Butuh varian saat unggah di editor, mengikuti pola pratinjau.
2. Pohon DOM ganda di beranda (desktop + ponsel, keduanya dirender, satu disembunyikan CSS). Ini menambah DOM (574 node) dan membuat gambar koleksi ganda di HTML. Dibiarkan sebagai pengecualian agar desain yang disetujui tidak berubah. Perbaikannya butuh satu pohon responsif.
3. Iframe pratinjau tetap hidup tersembunyi setelah kembali ke detail (perilaku router Next.js). Usulan: pasang `src` iframe hanya saat efek aktif, supaya animasi template berhenti saat tersembunyi.
4. RUM: data lapangan LCP/INP/CLS (sampel 10%, tanpa slug atau identitas). Belum dibuat.
5. Lighthouse, lab desktop, trace jank coverflow, offline/save-data, perangkat fisik: belum dijalankan.
6. `/template/doodle` mem-prefetch RSC `/preview` dua kali (kecil). Pertimbangkan `prefetch={false}` pada link pratinjau.
