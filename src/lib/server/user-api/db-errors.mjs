// Maps lifecycle errors raised by the shared PostgreSQL functions/triggers (English, internal) to customer error codes
// and Indonesian messages. Unknown database errors fall through to the shared sanitizer (never raw messages).
const rules = [
  [/Voucher code is not valid|Voucher is not valid|Voucher cannot make the order free/, "INVALID_VOUCHER", "Kode voucher tidak valid."],
  [/Voucher is not active yet/, "INVALID_VOUCHER", "Voucher belum berlaku."],
  [/Voucher has expired/, "INVALID_VOUCHER", "Voucher sudah berakhir."],
  [/Voucher does not apply/, "INVALID_VOUCHER", "Voucher tidak berlaku untuk pesanan ini."],
  [/Voucher requires a minimum purchase/, "INVALID_VOUCHER", "Pesanan belum memenuhi minimum pembelian voucher."],
  [/Voucher usage limit reached/, "INVALID_VOUCHER", "Kuota voucher sudah habis."],
  [/Voucher already used by this customer/, "INVALID_VOUCHER", "Voucher ini sudah Anda gunakan."],
  [/Bundle is not available|Template version is not on sale|Bundle is not offered for this template/, "NOT_ELIGIBLE",
    "Template atau paket ini sedang tidak tersedia untuk dibeli."],
  [/An active customer is required/, "ACCOUNT_SUSPENDED", "Akun sedang ditangguhkan."],
  [/Invitation not found|Order not found|Refund not found/, "NOT_FOUND", "Data tidak ditemukan."],
  [/Activation deadline has passed/, "INVALID_STATE", "Batas waktu aktivasi sudah lewat. Hubungi admin untuk keputusan selanjutnya."],
  [/Invitation has expired/, "INVALID_STATE", "Masa aktif undangan sudah berakhir. Perpanjang undangan untuk menerbitkannya lagi."],
  [/A refund is in progress/, "INVALID_STATE", "Refund sedang diproses untuk undangan ini."],
  [/Invitation cannot be published/, "INVALID_STATE", "Undangan ini tidak dapat diterbitkan."],
  [/Photo limit of (\d+) reached/, "LIMIT_REACHED", match => `Batas ${match[1]} foto untuk paket ini sudah tercapai.`],
  [/Music is limited/, "LIMIT_REACHED", "Musik dibatasi satu file sesuai ukuran paket."],
  [/Media can only be added to an editable invitation/, "INVALID_STATE", "Media hanya dapat diubah pada undangan yang masih dapat disunting."],
  [/Order is not eligible for a refund/, "NOT_ELIGIBLE", "Pesanan ini tidak memenuhi syarat refund."],
  [/Extension must target|Only published, non-trashed invitations can be extended|Extensions renew the original bundle/, "NOT_ELIGIBLE",
    "Undangan ini tidak memenuhi syarat perpanjangan."],
  [/Template was removed from the catalog/, "NOT_ELIGIBLE", "Template sudah dihapus dari katalog sehingga tidak dapat diperpanjang."],
  [/Bundle does not offer extensions/, "NOT_ELIGIBLE", "Paket ini tidak menyediakan perpanjangan."],
  [/Invitation slug is permanent/, "INVALID_STATE", "Alamat undangan sudah ditetapkan."],
  [/Order is (\w+) and cannot be paid/, "INVALID_STATE", "Pesanan ini sudah tidak dapat dibayar."],
];

export function translateDbError(error) {
  if (!error || !["23514", "P0002", "42501"].includes(error.code) || typeof error.message !== "string") return null;
  for (const [pattern, code, message] of rules) {
    const match = pattern.exec(error.message);
    if (match) return { code, message: typeof message === "function" ? message(match) : message };
  }
  return null;
}
