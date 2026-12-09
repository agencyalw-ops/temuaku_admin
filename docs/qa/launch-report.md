# Laporan Kesiapan Peluncuran — Temuaku (9 Desember 2026)

**Keputusan: NO-GO.** Belum ada gerbang G1–G6 yang lulus. Tidak ditemukan cacat yang merusak data, keuangan, atau privasi pelanggan. Yang menahan peluncuran adalah:

- satu keputusan arsitektur (SEC-03);
- bukti operasional yang belum ada: transaksi uji sungguhan, latihan restore, dan staging;
- keputusan pemilik yang masih terbuka.

Rincian per kasus ada di [UAT-results.md](UAT-results.md): 103 kasus, 75 PASS, 3 FAIL, 8 BLOCKED, 17 NOT RUN.
Build yang diuji: admin `9c0237c`, frontend `e29657c`.

## Gerbang

| Gerbang | Status | Yang kurang |
|---|---|---|
| G1 Etalase publik | Belum lulus | WEB-11 (syarat layanan belum disetujui), WA-02, WA-05, WA-06, WEB-08, CART-03. Semua pengecekan publik otomatis lainnya PASS. |
| G2 Pesanan manual | BLOCKED | PAY-10: transaksi uji sungguhan dengan izin pemilik. PAY-05 dan PAY-06 belum diuji. |
| G3 Pengiriman | Sebagian | Satu undangan terbit (`/ali`) terbuka di ponsel dan desktop tanpa akun, dan ke-7 template lolos smoke test. Yang belum: alur penuh admin edit → pratinjau → terbit → pelanggan dan tamu membuka, dengan data pelanggan uji (PUB-05, PUB-14). |
| G4 Keamanan/data | Belum lulus | SEC-03 FAIL (satu database), OPS-01 FAIL (restore belum dilatih), SEC-04 belum diperiksa. |
| G5 Operasional | BLOCKED | OPS-04 (monitoring), OPS-06 (SOP, merchant, jam WhatsApp), nomor WhatsApp di pengaturan admin. |
| G6 Rilis | Belum lulus | Bergantung pada G1–G5. |
| G7 Layanan mandiri | Di luar rilis ini | Guard server aktif (`ADMIN_ASSISTED`). Tes Midtrans memakai gateway tiruan; Sandbox dan smoke test produksi belum dijalankan. |

## Daftar cacat

| ID | Sev | Kasus | Masalah | Usulan |
|---|---|---|---|---|
| D-01 | P1 | WA-01 | Nomor WhatsApp di pengaturan admin kosong (`whatsappNumber: null`). Pesanan tetap sampai karena frontend memakai nomor kontak situs (62857…). | Pemilik mengisi nomor resmi di Admin → Pengaturan pesanan. |
| D-02 | P1 | PERF-02 | Lab ponsel lambat: LCP 2,9–5,4 s (target 2,5 s). CLS halaman detail sekali 0,161. | Kecilkan dan prioritaskan gambar hero/koleksi, tetapkan ukuran gambar di halaman detail, lalu ukur data lapangan setelah ada trafik. |
| D-03 | P2 | WEB-09 | Template yang tidak ada mengembalikan HTTP 200 (halaman "tidak ditemukan" + `noindex`), bukan 404. | Kembalikan 404 sebelum streaming dimulai. |
| D-04 | P0 | SEC-03 | Admin dan pelanggan berbagi satu database dan Supabase, sesuai keputusan pemilik "keep one DB", padahal PRD UAT meminta pemisahan. Akses dibatasi RLS deny-by-default, dan fungsi database tidak bisa dijalankan peran klien (tes `security` lulus). | Pemilik memilih: mengubah PRD (menerima satu DB dengan kontrol yang ada) atau menjadwalkan pemisahan. Status saat ini tidak dihitung PASS. |
| D-05 | P0 | OPS-01, OPS-05, PERF-03 | Tidak ada staging. Migrasi diuji di PGlite lalu langsung diterapkan ke produksi. Restore backup belum pernah dilatih. | Buat project Supabase dan Vercel staging, latih restore backup ke staging, jalankan migrasi berikutnya di staging dulu. |

## Keputusan pemilik yang masih terbuka (PRD §16)

- Rekening merchant dan QRIS aktif, serta nomor WhatsApp resmi.
- Harga dan biaya layanan, waktu pengerjaan, batas revisi, dan apakah persetujuan pelanggan wajib. Saat ini persetujuan opsional.
- Kebijakan refund pembayaran manual dan refund setelah terbit (FIN-01).
- Batas aktivasi untuk pesanan WhatsApp.

## Langkah menuju GO

1. Pemilik mengisi nomor WhatsApp dan menyetujui syarat layanan, sehingga WEB-11 dan D-01 tertutup.
2. Putuskan D-04.
3. Siapkan staging dan latih restore (D-05), lalu jalankan WEB-08, PAY-06, PERF-03, dan OPS-05 di sana.
4. Transaksi uji sungguhan dengan izin pemilik: pesanan WhatsApp → bayar → verifikasi → edit → terbit → kirim link → buka sebagai tamu (G2, G3).
5. Pasang alert error dan kuota (OPS-04), lalu ulangi `tests/e2e/public-uat.mjs` dan perbarui hasilnya.
