# Hasil UAT End-to-End — Temuaku (PRD UAT & Launch Readiness v1.0)

| | |
|---|---|
| Tanggal | 9 Desember 2026 |
| Build admin + backend | `9c0237c` (main), skrip `tests/e2e/public-uat.mjs` |
| Build frontend | `e29657c` (main) = `user-backend` `9028f44` |
| Mode layanan produksi | `ADMIN_ASSISTED` |
| Penguji | Claude Code (otomatis), atas permintaan pemilik |

## Cara pengujian

Pengujian memakai tiga sumber bukti:

1. **Tes otomatis di database terisolasi.** Seluruh suite admin dan backend (`node --test`) dijalankan pada PostgreSQL lokal (PGlite), dengan Storage dan Midtrans tiruan: 29 file, 261 tes, 0 gagal. Kolom bukti menyebut file dan judul tes.
2. **Pengecekan produksi yang hanya membaca.** Skrip `tests/e2e/public-uat.mjs` hanya melakukan GET dan membuka halaman di Chrome lokal (puppeteer-core) terhadap https://temuaku.com dan https://temuakuadmin.vercel.app. Hasilnya 26 pengecekan: 24 PASS, 1 FAIL, 1 BLOCKED.
   - Undangan contoh yang dipakai adalah `/ali`.
   - Halaman undangan tidak difoto karena berisi foto pelanggan.
3. **Pemeriksaan kode.** Dipakai hanya bila disebut. Pemeriksaan kode saja tidak pernah dihitung sebagai PASS.

Selama pengujian tidak ada pesanan, pembayaran, pesan WhatsApp, login, atau perubahan data produksi.

**Belum ada lingkungan staging.** PRD meminta staging dengan database terpisah. Kasus yang butuh kegagalan buatan, uji beban, atau akun uji sungguhan ditandai NOT RUN atau BLOCKED.

Nilai hasil: **PASS**, **FAIL**, **BLOCKED** (butuh izin atau keputusan pemilik, akun uji, atau data), **NOT RUN**, **N/A**.

## Ringkasan

| | P0 | P1 |
|---|---|---|
| PASS | 73 | 2 |
| FAIL | 2 | 1 |
| BLOCKED | 8 | 0 |
| NOT RUN | 13 | 4 |
| Jumlah | 96 | 7 |

FAIL P0: **SEC-03** (satu database untuk admin dan pelanggan) dan **OPS-01** (migrasi tidak diuji coba di salinan database dan restore belum dilatih).
FAIL P1: **PERF-02** (pengukuran lab di atas target).
Daftar cacat ada di [launch-report.md](launch-report.md).

## §5 Etalase publik, navigasi, UI responsif

| ID | Pri | Hasil | Aktual / bukti |
|---|---|---|---|
| WEB-01 | P0 | PASS | Produksi: GET / 200, judul "… \| Temuaku", http:// → 308 https://temuaku.com/. |
| WEB-02 | P0 | PASS | Chrome, 6 halaman × lebar 320/390/768/1440: tidak ada scroll horizontal, tidak ada elemen yang melewati tepi kanan (kecuali strip yang memang bisa digeser), tidak ada error halaman. Screenshot 320px halaman detail dan katalog diperiksa manual. Ke-24 screenshot belum semuanya ditinjau manusia. |
| WEB-03 | P0 | PASS | 390px, pengunjung anonim: Beranda → /, Template → /template, Undangan/Riwayat/Profil → dialog login, tanpa kebocoran data. |
| WEB-04 | P0 | PASS | API collection 7 template unik. UI: satu galeri terlihat (varian layout lain tersembunyi) dengan 7 kartu; panah berikutnya melewati 7 slide lalu kembali ke slide 1. |
| WEB-05 | P0 | PASS | Tes: `admin-api` "Mobile PRD §5: 0–3 available templates, optimistic revision, audit, separate from The Collection" dan `catalog` "mobile featured: 0–3 admin picks…". Tidak diuji di produksi karena akan mengubah pengaturan. |
| WEB-06 | P0 | PASS | API: pencarian "doodle" → 1, teks acak → 0, kategori modern → 5, semua harga > 0. Tes `catalog` "search, category filter, bounded sort and pagination". Tampilan kosong dan tombol reset filter di UI belum diklik. |
| WEB-07 | P0 | PASS | 7 template × (API detail, API preview, halaman, /preview, /coba) semuanya 200 dengan paket berharga. Di browser semua gambar preview termuat (5–8 per template), tanpa error halaman. |
| WEB-08 | P0 | NOT RUN | Butuh simulasi API mati di staging. Katalog dirender di server, jadi tidak bisa disimulasikan dari browser. |
| WEB-09 | P0 | PASS | Template tak dikenal: API 404, preview 404. Halaman menampilkan "tidak ditemukan" + `noindex`, tetapi status HTTP 200 (soft 404, cacat D-03). Draf: tes `catalog` "drafts and unknown slugs are 404". |
| WEB-10 | P1 | PASS | Dasar otomatis di 4 halaman: `lang=id`, 0 kontrol tanpa nama, 0 gambar tanpa alt, 0 input tanpa label, zoom tidak diblokir. Kontras dan screen reader belum diuji. |
| WEB-11 | P0 | BLOCKED | /tentang, /privasi, /syarat, /faq = 200. Kontak WhatsApp dan email ada. /syarat menyebut pemesanan via WhatsApp, tetapi isi syarat (refund pembayaran manual, revisi, waktu pengerjaan) belum disetujui pemilik (PRD §16). |

## §6 Akun, favorit, keranjang, pemesanan

| ID | Pri | Hasil | Aktual / bukti |
|---|---|---|---|
| ACC-01 | P0 | PASS | Tombol "Pesan via WhatsApp" tampil untuk pengunjung anonim (produksi). Tes `manual-orders` "a guest order has no account and no dummy account". |
| ACC-02 | P1 | NOT RUN | Butuh akun email uji. Tes `profile` "verified email gate and safe redirects" lulus, tetapi alur sungguhan belum dijalankan. |
| ACC-03 | P1 | NOT RUN | Login Google butuh interaksi akun sungguhan. |
| ACC-04 | P0 | PASS | Tes `acceptance` "customer B gets 404 for every resource of customer A, and nothing changes". Tes `media` "listing returns short-lived signed URLs only to the owner". |
| CART-01 | P1 | PASS | Tes `cart` "add, no duplicates, change bundle with a revision, owner only". |
| CART-02 | P0 | PASS | Tes `cart` "cart-first (PRD v1.2)…". Tes `order-settings` "checkout enforcement" (mode assisted menolak sesi Snap baru). |
| CART-03 | P0 | BLOCKED | Halaman detail memakai WhatsApp (produksi). Halaman keranjang butuh akun uji. |
| WA-01 | P0 | PASS | Link "Pesan via WhatsApp" di 3 template: nomor internasional 62…, berisi nama template, paket, harga, durasi, jumlah foto, dan link template (tidak dibuka, tidak dikirim). Nomor di pengaturan admin **kosong**, sehingga frontend memakai nomor kontak situs (cacat D-01). |
| WA-02 | P0 | NOT RUN | Tombol "Salin pesan" tampil (screenshot 320px). Perilaku di desktop, ponsel, dan saat WhatsApp tidak tersedia belum diuji. |
| WA-03 | P0 | PASS | Tes `manual-orders` "a stale price is refused, never accepted silently" (409 PRICE_CHANGED). |
| WA-04 | P0 | PASS | Tes `order-settings` (checkout ditolak di ADMIN_ASSISTED). Produksi: POST /api/user/orders tanpa token → 401. Dengan akun sungguhan belum diuji. |
| WA-05 | P0 | NOT RUN | Perilaku saat pengaturan mode tidak bisa dibaca belum diuji. |
| WA-06 | P0 | NOT RUN | Butuh penguji berwenang yang mengirim pesan WhatsApp sungguhan. |

## §7 Pesanan manual dan verifikasi pembayaran

| ID | Pri | Hasil | Aktual / bukti |
|---|---|---|---|
| ORD-01 | P0 | PASS | Tes `manual-orders`: satu record, tanpa akun bayangan, snapshot pembelian. |
| ORD-02 | P0 | PASS | Tes yang sama: kunci idempotensi yang sama → id yang sama, `count(manual_orders)=1`. |
| ORD-03 | P0 | NOT RUN | Harga salah ditolak (PRICE_CHANGED). Paket tidak tersedia dan template yang dihapus belum diuji untuk pesanan manual. |
| ORD-04 | P0 | PASS | Tes `manual-orders` "lists filter by payment and production state and search contacts". |
| PAY-01 | P0 | PASS | Tes: "production cannot start before the payment is verified". Terbit tanpa bayar → 409. |
| PAY-02 | P0 | PASS | Tes: jumlah salah 422 AMOUNT_MISMATCH, waktu terima di masa depan 422. Kebenaran rekening penerima tidak bisa diperiksa mesin; admin wajib mencocokkan mutasi. |
| PAY-03 | P0 | PASS | Tes: "creates exactly one draft", event PAYMENT_VERIFIED. |
| PAY-04 | P0 | PASS | Tes: struk yang sama untuk pesanan lain → 409 RECEIPT_ALREADY_USED. |
| PAY-05 | P0 | NOT RUN | Retry (replay) menghasilkan state yang sama (tes). Verifikasi paralel sungguhan belum diuji. |
| PAY-06 | P0 | NOT RUN | Belum ada uji injeksi kegagalan di tengah transaksi verifikasi. |
| PAY-07 | P0 | PASS | Tes: pelanggan memanggil API admin → FORBIDDEN. Produksi: API admin tanpa sesi → 401. Peran "admin terbatas" tidak ada di sistem; semua admin setara. |
| PAY-08 | P0 | PASS | Tes: "unpaid orders are cancelled by an admin…". |
| PAY-09 | P0 | PASS | API pesanan manual dibangun tanpa layanan pembayaran dalam tes, jadi tidak ada panggilan Midtrans. |
| PAY-10 | P0 | BLOCKED | Butuh izin pemilik untuk transaksi uji sungguhan. |

## §8 Editor admin, media, template, preview

| ID | Pri | Hasil | Aktual / bukti |
|---|---|---|---|
| EDT-01 | P0 | PASS | Tes `editor` "schema comes from the pinned manifest with bundle limits". Tes `manual-orders-editor` "admin saves validated content". |
| EDT-02 | P0 | PASS | Tes: "stale revisions are rejected without losing the newer save", STALE_REVISION di editor admin. |
| EDT-03 | P0 | PASS | Tes: bagian wajib yang disembunyikan ditolak. Terbit dengan konten tidak lengkap → 422 INCOMPLETE_CONTENT. |
| EDT-04 | P0 | PASS | Tes `business` "four customer photos are enforced across sections". Tes `schema` "…including concurrent ones". Tes `media` "the fifth photo is refused". |
| EDT-05 | P0 | PASS | Tes `media` "malicious, mismatched or oversized files are rejected and their staging object queued for deletion". |
| EDT-06 | P0 | PASS | Tes `public` "media that do not belong to the invitation fail closed". Tes `manual-orders-editor` "guest media … never an account". |
| EDT-07 | P0 | PASS | Tes `editor` "unknown fields, markup, URLs … rejected". Tes `security` "template safety rejects executable or external content". |
| EDT-08 | P0 | PASS | Tes "the optional review link works until the invitation is published". Produksi: token palsu lewat temuaku.com → "Pratinjau tidak tersedia". |
| EDT-09 | P0 | PASS | Tes "the admin preview uses the production renderer with the saved draft". |
| EDT-10 | P0 | PASS | Tes `manual-orders` "production steps are guarded; … edits after approval clear it". |
| EDT-11 | P0 | PASS | Tes `admin-api` "keeps the previous version pinned". Tes `template-engine` "public uses the pinned immutable version". |
| EDT-12 | P0 | PASS | Tes `admin-api` "creates a single draft…", "validates and publishes…". Tes `storage` "rejects slot 4". Tes `template-import` "unsafe … removed". |
| EDT-13 | P0 | PASS | Tes `storage` "recovers a copied object after database rollback", "retries a storage failure". |

## §9 Penerbitan dan pengalaman tamu

| ID | Pri | Hasil | Aktual / bukti |
|---|---|---|---|
| PUB-01 | P0 | PASS | Tes: belum bayar 409, tidak lengkap 422. Tes `refunds` "an open request freezes publication". |
| PUB-02 | P0 | PASS | Tes "publication checks content, starts the timer once and returns the public link". Slug memakai kode acak. |
| PUB-03 | P0 | PASS | Tes `acceptance` "concurrent first publishes…: one publication, one timestamp, one slug". |
| PUB-04 | P0 | PASS | Produksi, konteks browser baru tanpa akun: /ali di 390 dan 1440 px → 200, 4/4 gambar termuat, tanpa prompt login, 0 error. |
| PUB-05 | P0 | BLOCKED | Struktur terverifikasi: 7 bagian, 1 link peta, teks hitung mundur. Kebenaran isi butuh data pelanggan. Undangan contoh tidak memakai musik. |
| PUB-06 | P0 | PASS | Produksi: link publik https://temuaku.com/ali, tanpa host admin atau token preview di halaman. Kode admin `9c0237c` menyalin link penuh temuaku.com. Tampilan admin belum diperiksa karena butuh login. |
| PUB-07 | P0 | PASS | Tes `publication` "unpublish hides the link without pausing the timer; republish keeps slug and expiry". |
| PUB-08 | P0 | PASS | Tes `public` "expired links redirect home even before the expiry job runs". Produksi: halaman undangan `Cache-Control: private, no-store`. |
| PUB-09 | P0 | PASS | Tes `business` "first publish starts the clock once…". Tes `history` "derived state follows the server clock". |
| PUB-10 | P0 | PASS | Tes `acceptance` "activation deadline passed: publish blocked with a reason, entitlement not forfeited". |
| PUB-11 | P0 | PASS | Tes `publication` "trash revokes access; restore keeps the expiry", "purged 30 days after trashing". Tes `acceptance` "after purge: restore is refused". |
| PUB-12 | P0 | PASS | Tes `template-engine` "renderer fails safely for missing, tampered, and unsafe objects". Alert ke pemilik belum ada (lihat OPS-04). |
| PUB-13 | P0 | PASS | Produksi: `X-Robots-Tag: noindex, nofollow, noimageindex`, tidak ada di sitemap, tanpa nomor telepon di teks. |
| PUB-14 | P0 | BLOCKED | Bukti pengiriman ke pelanggan dicatat manual oleh operator. |

## §10 Refund, perpanjangan, riwayat

| ID | Pri | Hasil | Aktual / bukti |
|---|---|---|---|
| FIN-01 | P0 | BLOCKED | Pesanan gateway: tes `refunds` "80% … floored, before first publication only" lulus. Kebijakan refund pembayaran manual belum diputuskan pemilik. |
| FIN-02 | P0 | PASS | Tes `acceptance` "publish and refund racing … one consistent state". |
| FIN-03 | P0 | PASS | Tes `refunds`: refund otomatis hanya sebelum terbit pertama. |
| FIN-04 | P0 | PASS | Tes `business` "refunds are … single, race-safe". |
| FIN-05 | P0 | PASS | Tes `business` "removed templates block extension orders". Tes `acceptance`. |
| FIN-06 | P0 | PASS | Tes `cart` "history shows paid orders". Tes `history` "customers only see their own orders". |
| FIN-07 | P0 | PASS | Tes `acceptance` "after purge: … financial history stays". |
| FIN-08 | P0 | PASS | Pesanan tamu tidak pernah dicocokkan lewat nomor telepon; akun hanya ditautkan lewat email akun terverifikasi yang diisi admin (tes `manual-orders` "an order can name a verified customer account"). |

## §11 Midtrans / layanan mandiri (gerbang G7)

Semua tes di bagian ini memakai gateway tiruan, bukan Sandbox Midtrans sungguhan.

| ID | Pri | Hasil | Aktual / bukti |
|---|---|---|---|
| MID-01 | P0 | PASS | Tes `checkout` "quote is computed on the server", "orders … are idempotent". |
| MID-02 | P0 | PASS | Tes "browser success without a verified gateway result grants nothing". |
| MID-03 | P0 | PASS | Tes "forged or mismatched notifications grant nothing", "replays and stale events change nothing". |
| MID-04 | P0 | PASS | Tes "customers can cancel an unpaid order…", "changing the payment method…". Tes `cart` "failures come back unpaid". |
| MID-05 | P0 | PASS | Tes "ambiguous Snap timeouts are reconciled before a new attempt", "missing webhooks are reconciled". |
| MID-06 | P0 | PASS | Tes "a payment wins" (cancel vs settlement). Tes `business` "duplicate webhook creates exactly one entitlement". |
| MID-07 | P0 | PASS | Tes `jobs` "failures retry with backoff…; expired leases are reclaimed". |
| MID-08 | P0 | PASS | Tes `acceptance` §19 lintas modul. |
| MID-09 | P0 | NOT RUN | Perpindahan mode dengan pesanan lama yang masih pending belum diuji khusus. |
| MID-10 | P0 | NOT RUN | Prosedur aktivasi produksi belum ada. |
| MID-11 | P0 | BLOCKED | Butuh persetujuan merchant dan izin pemilik. |

## §12 SEO dan performa

| ID | Pri | Hasil | Aktual / bukti |
|---|---|---|---|
| SEO-01 | P0 | PASS | /, /template, /template/doodle, /faq: 200, canonical https://temuaku.com…, meta description, h1. HTML awal /template memuat 7/7 nama template. |
| SEO-02 | P0 | PASS | robots.txt merujuk sitemap; GPTBot diblokir sesuai keputusan SEO. Sitemap 11 URL, semua template ada, tanpa URL privat. |
| SEO-03 | P0 | PASS | /dashboard, /checkout, /masuk, /daftar, /editor/… → `noindex`. |
| SEO-04 | P0 | PASS | JSON-LD terbaca di 3 halaman. Offer 75000 IDR = harga API. Tanpa rating atau ulasan karangan. og:title dan og:image ada. |
| SEO-05 | P1 | NOT RUN | Search Console dan Bing di akun pemilik. |
| SEO-06 | P1 | NOT RUN | Observasi manual. |
| PERF-01 | P0 | PASS | Lab, 390px, 1,6 Mbps / 150 ms / CPU ×4: tanpa error halaman, CTA terlihat, layout tidak bertumpuk (WEB-02). |
| PERF-02 | P1 | FAIL | Hanya lab (belum ada data lapangan). LCP 5,4 s (/), 4,2 s (/template), 2,9 s (detail) di atas target 2,5 s. CLS detail 0,161 di satu run dan 0,000 di run lain. Cacat D-02. |
| PERF-03 | P0 | NOT RUN | Belum ada staging; uji beban tidak dijalankan ke produksi. |

## §13 Keamanan, infrastruktur, operasional

| ID | Pri | Hasil | Aktual / bukti |
|---|---|---|---|
| SEC-01 | P0 | PASS | 17 skrip klien dipindai: tanpa server key, secret, URL database, private key, atau JWT `service_role`. Repo hanya berisi `.env.example`. Log Vercel tidak diperiksa (akses tidak tersedia). |
| SEC-02 | P0 | PASS | Produksi: API pelanggan tanpa token 401, API admin tanpa sesi 401, job internal 401, Origin asing tanpa header CORS, error tanpa stack atau SQL. Tes `http` rate limit, tes `security` RLS deny-by-default. |
| SEC-03 | P0 | FAIL | Admin dan pelanggan memakai **satu** database dan Supabase yang sama (keputusan pemilik "keep one DB" di PRD Payment). PRD UAT menuntut pemisahan. Cacat D-04. |
| SEC-04 | P0 | NOT RUN | Audit tercatat untuk aksi admin (mis. PUBLISH_MANUAL_ORDER), tetapi kelengkapan (alasan, request ID) belum diperiksa per aksi. |
| OPS-01 | P0 | FAIL | Migrasi dijalankan di PGlite lalu langsung ke produksi (20261221 pada 9 Des), tanpa uji coba di salinan database produksi. Backup ada di luar repo, tetapi restore belum pernah dilatih. Cacat D-05. |
| OPS-02 | P0 | PASS | Tes `jobs` (retry, backoff, lease kedaluwarsa). Kedaluwarsa dicek saat request (PUB-08). |
| OPS-03 | P0 | PASS | HTTPS + HSTS 2 tahun, www → apex 308, mode ADMIN_ASSISTED. Callback OAuth Google di produksi belum diverifikasi (ACC-03). |
| OPS-04 | P0 | NOT RUN | Alert error dan kuota belum dikonfigurasi atau diperiksa. |
| OPS-05 | P0 | NOT RUN | Latihan rollback butuh staging. |
| OPS-06 | P0 | BLOCKED | SOP, rekening merchant, QRIS, dan jam layanan WhatsApp butuh keputusan pemilik. |

## Menjalankan ulang

```
node tests/e2e/public-uat.mjs --site https://temuaku.com --api https://temuakuadmin.vercel.app --invitation <slug> --out <folder di luar repo>
for f in tests/*.test.mjs tests/user/*.test.mjs; do node --test "$f"; done
```
