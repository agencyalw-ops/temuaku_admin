export const adminGroups = [
  { title: "Ikhtisar", items: [["", "Dashboard", "LayoutDashboard"]] },
  { title: "Produk", items: [["templates", "Template", "PanelsTopLeft"], ["photo-folders", "Foto Dasar", "Images"], ["categories", "Kategori", "Tags"], ["bundles", "Paket & Harga", "Package"]] },
  { title: "Bisnis", items: [["invitations", "Undangan", "Mail"], ["orders", "Pesanan", "ShoppingBag"], ["manual-orders", "Pesanan WhatsApp", "MessageCircle"], ["payments", "Pembayaran", "CreditCard"], ["refunds", "Refund", "RotateCcw"], ["customers", "Pelanggan", "UsersRound"]] },
  { title: "Pemasaran", items: [["vouchers", "Voucher", "TicketPercent"], ["content", "Banner & Konten", "Image"]] },
  { title: "Sistem", items: [["reports", "Laporan", "ChartNoAxesCombined"], ["storage", "Penyimpanan", "Database"], ["audit-logs", "Log Audit", "ListChecks"], ["settings", "Pengaturan", "Settings"]] },
];

export const adminNav = adminGroups.flatMap(({ items }) => items);
export const screenTitle = (section) => adminNav.find(([slug]) => slug === section)?.[1];
export const adminHref = (section = "", id) => ["/admin", section, id && encodeURIComponent(id)].filter(Boolean).join("/");
export const demoDay = "2026-12-03";
export const userSiteUrl = process.env.NEXT_PUBLIC_TEMUAKU_SITE_URL || "http://localhost:3000";

export const statuses = {
  templates: { draft: ["Draf", "gray"], published: ["Terbit", "green"], archived: ["Arsip", "amber"], removed: ["Dihapus dari katalog", "red"] },
  invitations: { draft: ["Draf", "gray"], active: ["Aktif", "green"], unpublished: ["Nonaktif", "teal"], expired: ["Kedaluwarsa", "amber"], trashed: ["Sampah", "red"], purged: ["Data dihapus", "gray"] },
  orders: { pending: ["Menunggu", "amber"], paid: ["Dibayar", "green"], failed: ["Gagal", "red"], canceled: ["Dibatalkan", "gray"], refunded: ["Dikembalikan", "teal"], partial: ["Refund sebagian", "teal"] },
  refunds: { requested: ["Diminta", "amber"], approved: ["Disetujui", "teal"], processing: ["Diproses", "teal"], completed: ["Selesai", "green"], rejected: ["Ditolak", "red"] },
  vouchers: { active: ["Aktif", "green"], scheduled: ["Terjadwal", "teal"], disabled: ["Nonaktif", "gray"], expired: ["Kedaluwarsa", "amber"] },
  storage: { queued: ["Terjadwal", "amber"], failed: ["Gagal", "red"], deleted: ["Selesai", "green"], retained: ["Masa retensi", "gray"] },
  general: { active: ["Aktif", "green"], inactive: ["Nonaktif", "gray"], suspended: ["Ditangguhkan", "red"], success: ["Berhasil", "green"], failed: ["Gagal", "red"] },
};
statuses.payments = statuses.orders;
export const statusInfo = (section, status) => (statuses[section] ?? statuses.general)[status] ?? [status || "—", "gray"];
export const options = (section) => Object.entries(statuses[section] ?? statuses.general).map(([id, [label]]) => [id, label]);
export const gatewayLabels = { pending: "Pending", settlement: "Settlement", capture: "Capture", deny: "Deny", cancel: "Cancel", expire: "Expire", refund: "Refund", partial_refund: "Partial refund" };
