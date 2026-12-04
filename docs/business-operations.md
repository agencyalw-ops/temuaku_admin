# Operasi bisnis (PRD 08) — skema fase awal

PRD 08 meminta relasi dirancang sekarang dan integrasi finansial dikerjakan setelah milestone template admin. Migrasi `20261206000000_business_operations` menambahkan tabel, constraint, trigger invarian, dan fungsi lifecycle. Migrasi ini **tidak** memanggil Midtrans. Halaman admin Pesanan, Pembayaran, Undangan, Refund, dan Voucher sudah memakai data nyata. Pelanggan dan Laporan masih mode simulasi.

Migrasi `20261207000000_business_policies` menerapkan keputusan kebijakan di bawah, `20261208000000_voucher_checkout` menerapkan voucher saat checkout, dan `20261209000000_admin_operations` menambahkan job terjadwal serta rate limit bersama. Terapkan semuanya dengan `npx prisma migrate deploy`. Verifikasi dengan `npm run business:test`.

## Tabel

| Tabel | Isi dan constraint utama |
| --- | --- |
| `orders` | `merchant_order_ref` unik (format order ID Midtrans, maksimal 50 karakter), `order_type` `PURCHASE`/`EXTENSION`, snapshot harga, durasi, jendela aktivasi, batas foto/musik, fitur, serta nama template dan paket. `amount_idr = price_snapshot - discount_idr`. Snapshot tidak dapat diubah dan order tidak dapat dihapus. `EXTENSION` wajib menunjuk `extends_invitation_id`. |
| `payments` | Referensi gateway unik per `(gateway, gateway_transaction_id)`. Paling banyak satu pembayaran `VERIFIED` per order, dan nominal terverifikasi wajib sama dengan order. Status gateway mentah disimpan terpisah dari status pembayaran. |
| `invitations` | `initial_order_id` unik (satu pembelian awal = satu undangan), slug unik, `personalization`/`section_preferences` JSONB, `is_published` dan `deleted_at` dicatat terpisah dari status. `first_published_at` tidak dapat diubah, `expired_at` hanya boleh maju, dan undangan tidak dapat dihapus (hanya di-purge). |
| `invitation_extensions` | Riwayat perpanjangan append-only: satu baris per order perpanjangan, waktu kedaluwarsa sebelum/sesudah, serta admin dan alasan untuk aplikasi manual. |
| `invitation_media` | Referensi objek unik di bucket `invitation-media`. Key wajib diawali `user_id/invitation_id/`. Maksimal foto mengikuti snapshot order (Basic: 4) dan dihitung lintas section. Musik maksimal satu file sesuai batas ukuran snapshot. |
| `refunds` | Satu refund terbuka per order. Nominal maksimal 80% dari pembayaran. Mesin status `REQUESTED → APPROVED/REJECTED → PROCESSING → COMPLETED/FAILED`. `COMPLETED` wajib membawa `gateway_reference` unik. |
| `vouchers`, `voucher_redemptions` | Kode unik, persentase ≤ 100, rentang waktu valid, batas pemakaian total dan per pengguna (dikunci per voucher), serta satu redemption per order. |
| `platform_settings` | Key berformat `a.b_c` dan ditolak bila mengandung `secret`, `password`, `token`, `credential`, `private`, `server_key`, `api_key`, atau `signature`. |

Identitas pengguna pada order, undangan, refund, dan redemption memakai `ON DELETE SET NULL` sehingga riwayat finansial dan label snapshot tetap ada setelah data pribadi dilepas. Semua tabel baru memakai RLS tanpa akses langsung `anon`/`authenticated`.

## Fungsi lifecycle

| Fungsi | Perilaku |
| --- | --- |
| `create_order(customer, kind, reference, version, bundle, invitation?, voucher_code?)` | Membuat order `PENDING` dan menyalin snapshot dari katalog saat itu. Bila `voucher_code` diisi, diskon dihitung dan redemption dicatat dalam transaksi yang sama; voucher yang tidak berlaku membatalkan seluruh order. Pembelian hanya untuk versi terbit yang aktif dan paket yang ditawarkan. Perpanjangan hanya untuk undangan milik pelanggan yang sudah terbit, tidak di Trash, template-nya belum dikeluarkan dari katalog, dan paketnya menawarkan perpanjangan. |
| `confirm_order_payment(order, transaction, method, gateway_status, amount, at?)` | Dipanggil **setelah** server memverifikasi signature, status, order ID, dan nominal ke gateway. Idempoten: webhook duplikat mengembalikan entitlement yang sama dengan `replayed = true`. Pembelian membuat undangan `DRAFT` dengan `activation_deadline = paid_at + jendela aktivasi`. Perpanjangan langsung diterapkan. Jika undangan tidak lagi memenuhi syarat, pembayaran tetap tercatat dan perpanjangan menunggu aplikasi manual. |
| `publish_invitation(invitation, owner, at?)` / `unpublish_invitation` | Publikasi pertama mengisi `first_published_at` dan `expired_at = at + durasi snapshot` secara atomik. Unpublish/republish tidak pernah mereset timer. Publikasi ditolak saat kedaluwarsa, di Trash, atau sedang ada refund. |
| `apply_invitation_extension(order, actor?, reason?, at?)` | `expired_at = max(now, expired_at) + durasi snapshot`, sekali per order. Admin hanya dapat menerapkan order perpanjangan yang sudah dibayar, wajib dengan alasan, dan tercatat di audit. Tidak ada pemberian hari gratis. |
| `expire_invitations(at?)` | Job terjadwal: `ACTIVE` yang lewat `expired_at` menjadi `EXPIRED`, disembunyikan (tautan dialihkan ke beranda), dan diberi `purge_at` 30 hari. |
| `purge_invitation(invitation, at?)` | Memeriksa ulang status di bawah row lock, sehingga perpanjangan sah yang terjadi bersamaan selalu menang. Menghapus personalisasi, melepas baris media, dan mengantrekan job `DELETE_INVITATION_MEDIA`. |
| `refund_eligible_amount(order)` / `request_refund(order, customer, reason)` | Menghitung nominal refund `floor(amount × 80% / unit) × unit` (unit default Rp1.000, bisa Rp100 lewat `refund.rounding_unit`). Hasilnya 0 untuk order perpanjangan, order yang belum dibayar, dan undangan yang sudah pernah terbit. `request_refund` memverifikasi kepemilikan, wajib dengan alasan, dan menyimpan nominal hasil hitungan, bukan input pelanggan. |
| `expire_activation_deadlines(at?)` | Cron harian: undangan `DRAFT` yang belum pernah terbit dan lewat `activation_deadline` menjadi `EXPIRED`, diberi `activation_expired_at`, dan `purge_at` 30 hari. Order tetap `PAID`. |
| `extend_activation_deadline(admin, invitation, deadline, reason, at?)` | Admin memperpanjang batas aktivasi untuk pelanggan yang mengajukan kendala. Hanya untuk undangan yang belum pernah terbit dengan order `PAID`. Deadline baru wajib lebih lambat dari sekarang dan dari deadline lama. Undangan kembali ke `DRAFT`, `purge_at` dikosongkan, dan aksi tercatat di audit (`EXTEND_ACTIVATION_DEADLINE`). |
| `review_refund(actor, refund, approve, amount, reason)` | Admin wajib memberi alasan dan aksi tercatat di audit. Mengunci undangan sebelum refund (urutan kunci sama dengan publikasi) untuk mencegah race publish/refund. Refund setelah publikasi tidak pernah disetujui otomatis. |
| `complete_refund(refund, gateway_reference, at?)` | Hanya dari hasil gateway terverifikasi dan idempoten per referensi. Order dan pembayaran menjadi `REFUNDED`, dan undangan dicabut (`REVOKED`). |

## Keputusan kebijakan PRD 08

Keputusan berikut diterapkan di migrasi `20261207000000_business_policies` dan diuji di `tests/business.test.mjs`.

1. **Pembulatan refund 80%: dibulatkan ke bawah.** `refund_eligible_amount` menghitung `floor(amount × 4/5 / unit) × unit`, sehingga hasilnya tidak pernah melebihi 80%. Unit default Rp1.000 dan dapat diubah ke Rp100 lewat `platform_settings` key `refund.rounding_unit`. Nilai lain ditolak (`22023`). Contoh: Rp99.000 menjadi Rp79.000 (unit Rp1.000) atau Rp79.200 (unit Rp100). Trigger tetap menjaga batas 80% sebagai pengaman terakhir.
2. **Refund setelah publikasi dan refund order perpanjangan: diblokir.** Trigger `guard_refund` mengunci undangan, lalu menolak permintaan refund untuk undangan yang pernah terbit ("Refunds are not available after the invitation is published") dan untuk order perpanjangan ("Extension orders are non-refundable"). `review_refund` tetap menolak persetujuan bila undangan terbit setelah permintaan dibuat.
3. **Retensi: jendela terpanjang menang, ditambah masa tenggang sengketa.** `purge_invitation` baru menghapus data setelah **semua** jendela terlewati:
   - kedaluwarsa (`expired_at` atau `activation_expired_at`) + 30 hari;
   - Trash (`deleted_at`) + 30 hari;
   - dicabut karena refund (`revoked_at`) + masa tenggang.

   Masa tenggang default 14 hari dan dapat diatur 7–14 hari lewat `invitation.revoked_grace_days`. Selama masa tenggang, data tetap ada sebagai bukti audit bila terjadi sengketa pembayaran.
4. **Activation deadline lewat: undangan menjadi `EXPIRED` lewat cron harian.** `expire_activation_deadlines` menandai **undangan** sebagai `EXPIRED`, bukan order. Order tetap `PAID` karena pembayarannya sah, dan mengubahnya akan menghapus jejak rekonsiliasi dan kelayakan refund. Publikasi setelah deadline ditolak. Admin dapat membuka kembali undangan lewat `extend_activation_deadline`, wajib dengan alasan dan tercatat di audit. Deadline hanya boleh maju dan hanya sebelum publikasi pertama.
5. **Durasi perpanjangan: sama dengan paket awal.** Order perpanjangan wajib memakai paket yang sama dengan order pembelian ("Extensions renew the original bundle"). Durasi diambil dari snapshot order awal sehingga tidak berubah meskipun katalog paket diubah kemudian. Harga memakai `extension_price` paket.

## Voucher

Admin mengatur voucher dari halaman **Pemasaran → Voucher** (`/admin/vouchers`), misalnya kode `NATAL34` dengan diskon 34% selama periode Natal. Setiap perubahan tercatat di audit (`CREATE_VOUCHER`, `UPDATE_VOUCHER`, `DELETE_VOUCHER`).

| Ketentuan | Aturan |
| --- | --- |
| Kode | 3–40 karakter `A-Z0-9_-`, unik, tidak peka huruf besar/kecil saat checkout. Tidak dapat diganti setelah dipakai. |
| Nilai | `PERCENT`: `floor(harga × persen / 100)`, dibatasi `max_discount_idr` bila diisi. `FIXED`: nominal rupiah. Diskon tidak pernah melebihi harga. |
| Order gratis | Ditolak ("Voucher cannot make the order free") karena gateway tidak dapat menagih Rp0. |
| Masa berlaku | `valid_from` ≤ waktu checkout < `valid_until`. Status `INACTIVE` mematikan voucher kapan saja. |
| Minimum pembelian | Dibandingkan dengan harga sebelum diskon. |
| Kelayakan | `eligibility.bundleIds`, `templateIds`, `orderTypes` (`PURCHASE`/`EXTENSION`). Kosong berarti semua. |
| Kuota | `usage_limit` (total, kosong = tanpa batas) dan `per_user_limit`. Dihitung di bawah row lock voucher dari pesanan `PENDING`, `PAID`, dan `REFUNDED`. Pesanan gagal, kedaluwarsa, atau dibatalkan mengembalikan kuota. |
| Hapus | Hanya voucher yang belum pernah dipakai. Voucher yang sudah dipakai cukup dinonaktifkan. |

Contoh: paket Rp99.000 dengan `NATAL34` menghasilkan diskon Rp33.660 dan tagihan Rp65.340. Refund 80% dihitung dari nominal yang dibayar, yaitu Rp52.000 setelah dibulatkan ke bawah ke kelipatan Rp1.000.

Pesan error saat checkout: "Voucher code is not valid", "Voucher is not active yet", "Voucher has expired", "Voucher does not apply to this order", "Voucher requires a minimum purchase of …", "Voucher usage limit reached", dan "Voucher already used by this customer". API pelanggan menerjemahkannya saat checkout dibangun.

## Job terjadwal

Semua langkah idempoten dan aman dijalankan berulang. Jalankan **tiap jam** dengan `npm run jobs:run` (cron server, scheduler CI, atau platform hosting). Skrip ini memanggil `run_business_jobs()` lalu menghapus file media undangan yang sudah di-purge dari Storage.

| Langkah | Fungsi | Perilaku |
| --- | --- | --- |
| Pesanan belum dibayar | `expire_pending_orders()` | Pesanan `PENDING` yang lebih lama dari `order.pending_ttl_minutes` (default 1440 menit, rentang 15–10080) ditambah toleransi 60 menit menjadi `EXPIRED`, beserta pembayaran `PENDING`-nya. Kuota voucher kembali. Atur masa berlaku Midtrans Snap sama dengan nilai ini atau lebih pendek. Toleransi menutup jeda antara pembuatan pesanan dan token Snap, karena pembayaran untuk pesanan yang sudah kedaluwarsa ditolak. |
| Masa aktif | `expire_invitations()` | Undangan aktif yang lewat `expired_at` menjadi `EXPIRED`. |
| Batas aktivasi | `expire_activation_deadlines()` | Undangan yang belum pernah terbit dan lewat batas aktivasi menjadi `EXPIRED`. |
| Purge | `purge_due_invitations()` | Maksimal 200 undangan per jalan dengan `purge_at <= now()`. Setiap undangan diperiksa ulang oleh `purge_invitation`. |
| Media | worker `cleanupInvitationMedia` | Memproses job `DELETE_INVITATION_MEDIA` di bucket `invitation-media`. Job gagal dicoba ulang dengan backoff dan dapat diulang dari halaman Penyimpanan. |

Bagian SQL juga dapat dijadwalkan langsung di Supabase dengan pg_cron, misalnya `select cron.schedule('business-jobs', '5 * * * *', 'select public.run_business_jobs()')`. Penghapusan file media tetap memerlukan `npm run jobs:run` karena memanggil Storage API.

## Belum termasuk fase ini

Endpoint webhook Midtrans Snap dan verifikasi signature, rekonsiliasi webhook yang hilang, panggilan refund ke gateway (status `APPROVED → PROCESSING → COMPLETED`), checkout dan API pelanggan (termasuk Trash dan personalisasi), serta halaman admin Pelanggan dan Laporan.
