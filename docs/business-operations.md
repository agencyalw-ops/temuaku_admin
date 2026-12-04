# Operasi bisnis (PRD 08) — skema fase awal

PRD 08 meminta relasi dirancang sekarang dan integrasi finansial dikerjakan setelah milestone template admin. Migrasi `20261206000000_business_operations` menambahkan tabel, constraint, trigger invarian, dan fungsi lifecycle. Migrasi ini **tidak** memanggil Midtrans, dan UI pesanan, pembayaran, undangan, refund, voucher, serta laporan tetap berjalan dalam mode simulasi.

Terapkan dengan `npx prisma migrate deploy`. Verifikasi dengan `npm run business:test`.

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
| `create_order(customer, kind, reference, version, bundle, invitation?)` | Membuat order `PENDING` dan menyalin snapshot dari katalog saat itu. Pembelian hanya untuk versi terbit yang aktif dan paket yang ditawarkan. Perpanjangan hanya untuk undangan milik pelanggan yang sudah terbit, tidak di Trash, template-nya belum dikeluarkan dari katalog, dan paketnya menawarkan perpanjangan. |
| `confirm_order_payment(order, transaction, method, gateway_status, amount, at?)` | Dipanggil **setelah** server memverifikasi signature, status, order ID, dan nominal ke gateway. Idempoten: webhook duplikat mengembalikan entitlement yang sama dengan `replayed = true`. Pembelian membuat undangan `DRAFT` dengan `activation_deadline = paid_at + jendela aktivasi`. Perpanjangan langsung diterapkan. Jika undangan tidak lagi memenuhi syarat, pembayaran tetap tercatat dan perpanjangan menunggu aplikasi manual. |
| `publish_invitation(invitation, owner, at?)` / `unpublish_invitation` | Publikasi pertama mengisi `first_published_at` dan `expired_at = at + durasi snapshot` secara atomik. Unpublish/republish tidak pernah mereset timer. Publikasi ditolak saat kedaluwarsa, di Trash, atau sedang ada refund. |
| `apply_invitation_extension(order, actor?, reason?, at?)` | `expired_at = max(now, expired_at) + durasi snapshot`, sekali per order. Admin hanya dapat menerapkan order perpanjangan yang sudah dibayar, wajib dengan alasan, dan tercatat di audit. Tidak ada pemberian hari gratis. |
| `expire_invitations(at?)` | Job terjadwal: `ACTIVE` yang lewat `expired_at` menjadi `EXPIRED`, disembunyikan (tautan dialihkan ke beranda), dan diberi `purge_at` 30 hari. |
| `purge_invitation(invitation, at?)` | Memeriksa ulang status di bawah row lock, sehingga perpanjangan sah yang terjadi bersamaan selalu menang. Menghapus personalisasi, melepas baris media, dan mengantrekan job `DELETE_INVITATION_MEDIA`. |
| `review_refund(actor, refund, approve, amount, reason)` | Admin wajib memberi alasan dan aksi tercatat di audit. Mengunci undangan sebelum refund (urutan kunci sama dengan publikasi) untuk mencegah race publish/refund. Refund setelah publikasi tidak pernah disetujui otomatis. |
| `complete_refund(refund, gateway_reference, at?)` | Hanya dari hasil gateway terverifikasi dan idempoten per referensi. Order dan pembayaran menjadi `REFUNDED`, dan undangan dicabut (`REVOKED`). |

## Keputusan yang masih TBD di PRD

Hal berikut sengaja belum diputuskan. Skema memilih perilaku paling aman sampai ada keputusan:

- **Konsekuensi lewat activation deadline**: deadline disimpan tetapi belum ditegakkan.
- **Pembulatan refund 80%**: database hanya menjamin nominal ≤ 80%. Belum ada fungsi yang menghitung nominal bulat.
- **Refund setelah publikasi**: persetujuan diblokir di `review_refund`. Admin hanya dapat menolak.
- **Refund order perpanjangan**: permintaan ditolak sampai kebijakannya dikonfirmasi.
- **Prioritas retensi Trash vs kedaluwarsa**: purge menunggu sampai **semua** jendela 30 hari yang berlaku terlewati.
- **Retensi undangan yang dicabut karena refund**: undangan `REVOKED` belum di-purge.
- **Durasi perpanjangan**: memakai `duration_days` paket karena belum ada kolom durasi perpanjangan terpisah.
- **Penerapan voucher ke order**: tabel dan batas pemakaian sudah ada. Perhitungan diskon (termasuk pembulatan persentase dan aturan `eligibility`) dikerjakan bersama integrasi checkout.

## Belum termasuk fase ini

Endpoint webhook Midtrans Snap dan verifikasi signature, rekonsiliasi webhook yang hilang, panggilan refund ke gateway, worker untuk job `DELETE_INVITATION_MEDIA`, API pelanggan untuk Trash dan personalisasi, serta penggantian UI simulasi admin dengan data nyata.
