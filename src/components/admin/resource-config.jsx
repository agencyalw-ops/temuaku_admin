import { date, money, number, size } from "@/lib/admin/format";
import { getBundle, getCustomer, getTemplate, remainingDays, voucherStatus } from "@/lib/admin/service";
import { gatewayLabels, options, statusInfo } from "@/lib/admin/config";
import { Artwork, Badge, RecordLink, Status } from "./ui";
import { field } from "./forms";

export const resourceConfig = {
  templates: { title: "Manajemen Template", description: "Kelola katalog, versi template, dan status publikasi." },
  categories: { title: "Kategori", description: "Atur kategori desain dalam koleksi Wedding.", singular: "kategori",
    defaults: { name: "", slug: "", description: "", order: 1 } },
  bundles: { title: "Paket & Harga", description: "Atur harga simulasi, durasi, dan fitur yang tersedia untuk pembelian baru.", singular: "paket",
    defaults: { name: "", description: "", price: 99000, duration: 7, activation: 30, photos: 4, music: 5, features: "", extension: true, extensionPrice: 29000 } },
  invitations: { title: "Manajemen Undangan", description: "Pantau publikasi, sisa masa aktif, dan retensi undangan pelanggan." },
  orders: { title: "Pesanan", description: "Tinjau pembelian template dan perpanjangan undangan dalam simulasi." },
  payments: { title: "Pembayaran", description: "Pantau status transaksi Midtrans Snap dengan data gateway simulasi." },
  refunds: { title: "Permintaan Refund", description: "Tinjau kelayakan dan simulasikan proses pengembalian dana." },
  customers: { title: "Pelanggan", description: "Lihat akun pelanggan dan riwayat pembelian undangan." },
  vouchers: { title: "Voucher", description: "Kelola promosi, masa berlaku, dan kuota penukaran voucher.", singular: "voucher",
    defaults: { name: "", description: "", discountType: "percent", discount: 10, minimum: 99000, maximum: 50000, start: "2026-12-03", end: "2026-12-31",
      limit: 100, perCustomer: 1, eligibleBundles: [], eligibleTemplates: [] } },
  "audit-logs": { title: "Log Audit", description: "Tinjau jejak aktivitas operasional dan perubahan pada data simulasi." },
  storage: { title: "Penyimpanan", description: "Pantau aset simulasi, media undangan, dan antrean retensi 30 hari." },
};

export const resourceDetails = ["templates", "categories", "bundles", "invitations", "orders", "payments", "refunds", "customers", "vouchers", "audit-logs", "storage"];

export function fieldsFor(section, data) {
  if (section === "categories") return [field("name", "Nama kategori"), field("slug", "Slug"), field("description", "Deskripsi", "textarea", { wide: true }), field("order", "Urutan tampilan", "number")];
  if (section === "bundles") return [field("name", "Nama paket"), field("price", "Harga (Rp)", "number"), field("description", "Deskripsi", "textarea", { wide: true }),
    field("duration", "Durasi aktif (hari)", "number"), field("activation", "Jendela aktivasi (hari)", "number"), field("photos", "Maksimum foto", "number"),
    field("music", "Ukuran musik maksimum (MB)", "number"), field("features", "Fitur yang termasuk", "textarea", { wide: true }),
    field("extension", "Tawarkan perpanjangan", "check"), field("extensionPrice", "Harga perpanjangan (Rp)", "number")];
  return [field("name", "Kode voucher"), field("discountType", "Jenis diskon", "select", { choices: [["percent", "Persentase"], ["fixed", "Nominal (Rp)"]] }),
    field("description", "Deskripsi", "textarea", { wide: true }), field("discount", "Nilai diskon", "number"),
    field("minimum", "Minimum pembelian (Rp)", "number"), field("maximum", "Diskon maksimum (Rp)", "number"), field("limit", "Kuota penukaran", "number"),
    field("start", "Tanggal mulai", "date"), field("end", "Tanggal berakhir", "date"), field("perCustomer", "Kuota per pelanggan", "number"),
    field("eligibleBundles", "Paket yang berlaku", "multiple", { choices: data.bundles.map(({ id, name }) => [id, name]), note: "Kosong berarti semua paket." }),
    field("eligibleTemplates", "Template yang berlaku", "multiple", { choices: data.templates.map(({ id, name }) => [id, name]), note: "Kosong berarti semua template." }),
  ];
}

const pair = (rows) => rows.map(({ id, name }) => [id, name]);
export function filtersFor(section, data, rows) {
  const filters = [{ id: "status", label: "Semua status", options: options(section) }];
  if (section === "templates") filters.push({ id: "categoryId", label: "Semua kategori", options: pair(data.categories) },
    { id: "version", label: "Semua versi", options: [...new Set(rows.map((row) => row.version))].map((value) => [value, value]) });
  if (section === "orders" || section === "invitations") filters.push({ id: "bundleId", label: "Semua paket", options: pair(data.bundles) });
  if (section === "invitations") filters.push({ id: "templateId", label: "Semua template", options: pair(data.templates) },
    { id: "expiry", label: "Semua masa aktif", options: [["soon", "Segera kedaluwarsa"]] });
  if (section === "orders") filters.push({ id: "customerId", label: "Semua pelanggan", options: pair(data.customers) },
    { id: "type", label: "Semua jenis", options: [["purchase", "Pembelian"], ["extension", "Perpanjangan"]] });
  if (section === "payments") filters.push({ id: "gateway", label: "Semua status gateway", options: Object.entries(gatewayLabels) },
    { id: "method", label: "Semua metode", options: [...new Set(rows.map((row) => row.method))].map((value) => [value, value]) });
  if (section === "audit-logs") filters.push(...[["actor", "Semua admin"], ["resource", "Semua sumber data"], ["action", "Semua tindakan"]].map(([id, label]) =>
    ({ id, label, options: [...new Set(rows.map((item) => item[id]))].map((value) => [value, value]) })));
  return filters;
}

const col = (key, label, render) => ({ key, label, render });
const currency = (key, label) => col(key, label, (item) => money(item[key]));
const dated = (key, label) => col(key, label, (item) => date(item[key]));
const tally = (key, label, source, match) => col(key, label, (item) => number(source.filter((row) => match(row, item)).length));
export const shownStatus = (section, item) => section === "vouchers" ? voucherStatus(item) : item.status;

export function columnsFor(section, data, actions) {
  const id = col("id", "ID", (item) => <RecordLink resource={section} id={item.id} />);
  const name = col("name", "Nama", (item) => <RecordLink resource={section} id={item.id}>{item.name}</RecordLink>);
  const customer = col("customer", "Pelanggan", (item) => <RecordLink resource="customers" id={item.customerId}>{getCustomer(data, item.customerId)}</RecordLink>);
  const template = col("template", "Template", (item) => getTemplate(data, item.templateId));
  const bundle = col("bundle", "Paket", (item) => getBundle(data, item.bundleId));
  const order = col("order", "Pesanan", (item) => <RecordLink resource="orders" id={item.orderId} />);
  const distinct = {
    templates: [col("name", "Template", (item) => <div className="ta-table-art"><Artwork template={item} /><RecordLink resource="templates" id={item.id}>{item.name}</RecordLink></div>),
      col("category", "Kategori"), col("version", "Versi"), tally("sales", "Pembelian", data.orders, (row, item) => row.templateId === item.id && row.type === "purchase" && ["paid", "partial"].includes(row.status)),
      tally("active", "Undangan aktif", data.invitations, (row, item) => row.templateId === item.id && row.status === "active")],
    categories: [name, col("slug", "Slug"), col("description", "Deskripsi"), tally("templates", "Template", data.templates, (row, item) => row.categoryId === item.id), col("order", "Urutan")],
    bundles: [name, currency("price", "Harga"), col("duration", "Durasi", (item) => item.duration + " hari"), col("activation", "Jendela aktivasi", (item) => item.activation + " hari"),
      col("photos", "Foto"), col("music", "Musik", (item) => size(item.music)), currency("extensionPrice", "Perpanjangan")],
    invitations: [id, col("name", "Pasangan", (item) => <RecordLink resource="invitations" id={item.id}>{item.name}</RecordLink>), customer, template, bundle,
      col("slug", "Slug publik"), dated("firstPublished", "Publikasi pertama"), dated("expires", "Kedaluwarsa"), col("left", "Sisa waktu", (item) => item.expires ? remainingDays(item) + " hari" : "—")],
    orders: [id, customer, template, bundle, col("type", "Jenis", (item) => item.type === "purchase" ? "Pembelian" : "Perpanjangan"),
      currency("amount", "Jumlah"), dated("created", "Dibuat"), dated("paidAt", "Dibayar")],
    payments: [id, col("gatewayId", "ID Midtrans"), order, customer, col("method", "Metode"), currency("amount", "Jumlah"), col("gateway", "Status gateway", (item) => gatewayLabels[item.gateway]), dated("created", "Tanggal transaksi")],
    refunds: [id, order, customer, currency("original", "Pembayaran awal"), currency("amount", "Permintaan refund"), col("publication", "Publikasi", (item) => {
      const invite = data.invitations.find(({ id }) => id === item.invitationId);
      return <Badge tone={invite?.firstPublished ? "amber" : "green"}>{invite?.firstPublished ? "Perlu tinjauan" : "Belum terbit"}</Badge>;
    }), col("reason", "Alasan"), dated("created", "Diminta")],
    customers: [id, name, col("email", "Email"), col("provider", "Metode"), col("verified", "Verifikasi", (item) => item.verified ? "Terverifikasi" : "Menunggu"),
      tally("orders", "Pesanan", data.orders, (row, item) => row.customerId === item.id), tally("active", "Undangan aktif", data.invitations, (row, item) => row.customerId === item.id && row.status === "active"), dated("created", "Terdaftar")],
    vouchers: [name, col("discount", "Diskon", (item) => item.discountType === "percent" ? item.discount + "%" : money(item.discount)), currency("minimum", "Minimum"),
      dated("start", "Mulai"), dated("end", "Berakhir"), col("quota", "Terpakai / kuota", (item) => data.redemptions.filter((row) => row.voucherId === item.id).length + " / " + item.limit)],
    "audit-logs": [id, col("actor", "Admin"), col("action", "Aksi"), col("resource", "Sumber data"), col("resourceId", "ID sumber"), dated("time", "Waktu"), col("reason", "Alasan")],
    storage: [id, col("invitation", "Undangan", (item) => <RecordLink resource="invitations" id={item.invitationId} />), col("type", "Tipe", () => "Media undangan"), col("key", "Kunci objek"), col("size", "Ukuran", (item) => size(data.media.filter((row) => row.resourceId === item.invitationId).reduce((total, row) => total + row.size, 0))), dated("retentionEnd", "Retensi berakhir"), dated("scheduled", "Jadwal pembersihan")],
  };
  return [...(distinct[section] ?? []),
    col("status", "Status", (item) => <Status resource={section} status={shownStatus(section, item)} />),
    ...(actions ? [col("actions", "Aksi", actions)] : []),
  ];
}

export function actionOptions(section, item) {
  switch (section) {
    case "templates": return item.status === "removed" ? [] : [...(item.status !== "published" ? ["publish"] : []), ...(item.status !== "archived" ? ["archive"] : []), "remove"];
    case "categories": return [item.status === "active" ? "disable" : "enable", "delete"];
    case "bundles":
    case "vouchers": return [item.status === "active" ? "disable" : "enable"];
    case "customers": return [item.status === "active" ? "suspend" : "enable"];
    case "invitations": return item.status === "active" ? ["disable", "extend"] : item.status === "unpublished" ? ["enable", "extend"] : [];
    case "refunds": return ({ requested: ["approve", "reject"], approved: ["process"], processing: ["complete"] })[item.status] ?? [];
    case "payments": return ["sync"];
    case "storage": return item.status === "failed" ? ["retry"] : [];
    default: return [];
  }
}

export const recordMatches = (data, row, query) => [row.id, row.name, row.email, row.slug, row.reason, row.gatewayId, row.orderId, row.key,
  row.actor, row.action, row.resourceId, getTemplate(data, row.templateId), getCustomer(data, row.customerId), getBundle(data, row.bundleId)]
  .some((value) => value && String(value).toLowerCase().includes(query));

export const csvStatus = (section, item) => statusInfo(section, shownStatus(section, item))[0];
