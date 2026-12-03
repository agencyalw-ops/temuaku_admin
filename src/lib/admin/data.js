import { templateArtwork as artwork } from "./template-artwork";
import { adminMedia } from "./media";
import { demoDay } from "./config";
import { dayShift, demoTimestamp, slugify } from "./format";

const categoryNames = ["Modern", "Classic", "Minimalist", "Botanical", "Traditional"];
const categories = categoryNames.map((name, index) => ({
  id: "CAT-" + (index + 1), name, slug: slugify(name), description: "Desain undangan bergaya " + name.toLowerCase() + " untuk koleksi Wedding.", order: index + 1, status: "active",
}));
const extraNames = ["Olive Garden", "Afterglow", "Dear Magnolia", "Sore di Bali", "Little Poem", "Pearl Letter", "Seruni", "Moss & Linen", "Quiet Dawn", "The Aisle", "Moon Garden", "Song of Spring", "Rosewater", "Jade Reverie", "Casa Blanca", "Senja", "Taman Puspa"];
const manifest = [
  { id: "couple", label: "Nama mempelai", type: "text", required: true, limit: 120, defaultValue: "" },
  { id: "cover", label: "Foto sampul", type: "image", required: false, limit: 1, defaultValue: "" },
  { id: "event", label: "Tanggal pernikahan", type: "date", required: true, limit: 1, defaultValue: "" },
  { id: "venue", label: "Lokasi acara", type: "location", required: true, limit: 150, defaultValue: "" },
  { id: "music", label: "Musik latar", type: "music", required: false, limit: 1, defaultValue: "" },
];

const templates = [...artwork, ...extraNames.map((name, index) => ({
  ...artwork[index % artwork.length], name, slug: slugify(name), category: categoryNames[index % 5], occasion: "Wedding",
}))].map((template, index) => ({
  ...template, id: template.slug, categoryId: categories.find((category) => category.name === template.category).id,
  status: index < 19 ? "published" : index < 23 ? "draft" : "archived",
  version: index % 3 === 0 ? "1.2.0" : "1.0.0", created: dayShift(-80 + index * 2),
  bundleIds: ["BND-BASIC", "BND-PLUS", "BND-STUDIO"],
  files: { html: "index.html", css: "style.css", manifest: "manifest.json", assets: [] },
  manifest, notes: "Versi awal untuk katalog simulasi.",
}));
const versions = templates.flatMap((template) => [template.version === "1.0.0" ? [] : [{ id: template.id + "-1.0.0", templateId: template.id, number: "1.0.0", status: "archived", date: template.created, notes: "Rilis awal.", manifest }], [{
  id: template.id + "-" + template.version, templateId: template.id, number: template.version, status: template.status === "published" ? "published" : "draft",
  date: dayShift(2, template.created), notes: template.notes, manifest: template.manifest, files: template.files,
}]].flat());

const bundles = [
  { id: "BND-BASIC", name: "Basic", description: "Undangan digital untuk perayaan yang intim.", price: 99000, duration: 7, activation: 30, photos: 4, music: 5, features: "Sampul, informasi acara, RSVP", extension: true, extensionPrice: 29000, status: "active" },
  { id: "BND-PLUS", name: "Plus", description: "Lebih banyak ruang untuk galeri dan cerita kalian.", price: 129000, duration: 30, activation: 60, photos: 12, music: 10, features: "RSVP, galeri, musik, dan peta lokasi", extension: true, extensionPrice: 39000, status: "active" },
  { id: "BND-STUDIO", name: "Studio", description: "Paket dengan durasi panjang untuk acara spesial.", price: 179000, duration: 90, activation: 90, photos: 24, music: 15, features: "Semua fitur Plus, galeri hingga 24 foto", extension: true, extensionPrice: 59000, status: "active" },
];

const firstNames = ["Rizky", "Sinta", "Fajar", "Naila", "Dewi", "Anindya", "Arga", "Dinda", "Yuda", "Nara"];
const lastNames = ["Ramadhan", "Lestari", "Pratama", "Utami", "Wibowo", "Putri", "Saputra", "Ananda", "Hidayat", "Aulia"];
const customers = Array.from({ length: 30 }, (_, index) => {
  const name = firstNames[index % 10] + " " + lastNames[(index + Math.floor(index / 10)) % 10];
  return { id: "CUS-" + String(index + 1).padStart(3, "0"), name, email: slugify(name).replaceAll("-", ".") + "@example.com",
    provider: index % 3 ? "Email" : "Google", verified: index % 7 !== 0, created: dayShift(-(index * 7 + 3)), status: index === 28 ? "suspended" : "active" };
});
function paidDate(index) {
  const snapshot = bundles[index % bundles.length];
  if (index < 40 && index % 6 === 4) return dayShift(-(snapshot.duration + (index === 34 ? 48 : index % 30 + 10)));
  if (index < 40 && index % 6 === 5) return dayShift(-(index % 35 + 12));
  return dayShift(-Math.min(snapshot.activation - 2, Math.floor(index * 2.4) + (index ? 2 : 0)));
}
const orders = Array.from({ length: 50 }, (_, index) => {
  const extension = index >= 46;
  const invitationId = "INV-" + String((extension ? index - 45 : index + 1)).padStart(4, "0");
  const bundle = bundles[(extension ? index - 46 : index) % bundles.length];
  const template = templates[(extension ? index - 46 : index) % 19];
  const paid = index < 40 || index >= 46;
  const price = extension ? bundle.extensionPrice : bundle.price;
  const discount = paid && !extension && index % 8 === 0 ? 10000 : 0;
  return { id: "TMK-" + String(1486 - index), customerId: customers[(extension ? index - 46 : index) % customers.length].id,
    templateId: template.id, templateVersion: template.version, bundleId: bundle.id, bundleSnapshot: { ...bundle }, type: extension ? "extension" : "purchase",
    original: price, discount, amount: price - discount, status: index === 20 ? "partial" : paid ? "paid" : index === 45 ? "canceled" : (index % 2 ? "pending" : "failed"),
    created: extension ? dayShift(-1) : paidDate(index), paidAt: paid ? demoTimestamp(extension ? dayShift(-1) : paidDate(index)) : "", invitationId: paid ? invitationId : "",
    ...(extension ? { applied: index >= 47 } : {}), };
});
const methods = ["QRIS", "BCA Virtual Account", "GoPay", "Kartu kredit", "Mandiri Virtual Account"];
const payments = orders.map((order, index) => ({
  id: "PAY-" + String(index + 1).padStart(4, "0"), gatewayId: "SNAP-DEMO-" + (2800 + index), orderId: order.id, customerId: order.customerId,
  method: methods[index % methods.length], amount: order.amount, status: order.status, created: order.created, synced: demoTimestamp(order.created),
  gateway: order.status === "paid" ? (index % 5 === 3 ? "capture" : "settlement") : order.status === "partial" ? "partial_refund" : order.status === "canceled" ? "cancel" : order.status === "failed" ? (index % 3 ? "deny" : "expire") : "pending",
}));
const invitations = orders.slice(0, 40).map((order, index) => {
  const template = templates.find((item) => item.id === order.templateId);
  const lifecycle = ["active", "active", "draft", "unpublished", "expired", "trashed"];
  const revoked = order.status === "partial";
  const status = revoked ? "trashed" : lifecycle[index % lifecycle.length];
  const duration = order.bundleSnapshot.duration;
  const trashedAt = revoked ? dayShift(-2) : status === "trashed" ? dayShift(-(index === 29 ? 34 : index % 35)) : "";
  const firstDay = status === "expired" ? dayShift(-(duration + (index === 34 ? 40 : index % 30 + 1))) : trashedAt ? dayShift(-4, trashedAt) : dayShift(-(index % 3));
  const expires = dayShift(duration, firstDay);
  const firstPublished = status === "draft" || revoked ? "" : demoTimestamp(firstDay);
  return { id: order.invitationId, customerId: order.customerId, templateId: order.templateId, templateVersion: order.templateVersion, bundleId: order.bundleId, orderId: order.id,
    name: template.couple.join(" & "), slug: slugify(template.couple.join("-")) + "-" + (index + 1), status, firstPublished,
    expires: firstPublished ? expires : "", activatedBy: dayShift(order.bundleSnapshot.activation, order.created),
    trashedAt, created: order.created, entitlement: !revoked, note: revoked ? "Hak dicabut setelah refund simulasi selesai." : "",
  };
});
const refunds = [2, 8, 14, 20, 26, 1, 7, 13].map((index, item) => {
  const order = orders[index];
  return { id: "RFD-" + String(item + 1).padStart(3, "0"), customerId: order.customerId, orderId: order.id, paymentId: payments[index].id,
    invitationId: order.invitationId, original: order.amount, amount: Math.round(order.amount * .8), created: dayShift(-item),
    reason: ["Jadwal pernikahan berubah", "Mengganti pilihan desain", "Pesanan ganda"][item % 3],
    status: ["requested", "approved", "processing", "completed", "rejected", "requested", "requested", "rejected"][item], notes: "" };
});
const vouchers = ["MOMEN10", "TEMU2026", "WEDDING25", "SAHABAT", "AKHIRTAHUN"].map((code, index) => ({
  id: "VCH-" + (index + 1), name: code, description: "Promosi undangan pernikahan " + code, discountType: index % 2 ? "fixed" : "percent",
  discount: index % 2 ? 15000 : 10 + index * 5, minimum: 99000, maximum: 50000, start: dayShift(index === 4 ? 4 : -27),
  end: dayShift(index === 3 ? -2 : 28), limit: 100 + index * 25, perCustomer: 1, eligibleBundles: [], eligibleTemplates: [],
  status: index === 2 ? "disabled" : "active",
}));
const redemptions = orders.filter((order) => order.discount > 0).map((order, index) => ({
  id: "RED-" + (index + 1), orderId: order.id, voucherId: vouchers[index % 2].id, customerId: order.customerId, amount: order.discount,
}));
const media = [
  ...templates.map((template, index) => ({ id: "MED-T-" + index, resourceId: template.id, name: "Aset " + template.name, type: "template", size: 2 + index * .45, key: "templates/" + template.slug + "/" + template.version + "/bundle.zip", created: template.created })),
  ...invitations.flatMap((invitation, index) => ["photo", "music"].map((type) => ({ id: "MED-I-" + index + "-" + type, resourceId: invitation.id, name: (type === "photo" ? "Galeri " : "Musik ") + invitation.name,
    type, size: type === "photo" ? 1.3 + index * .225 : 2.6 + index * .12, key: "invitations/" + invitation.slug + (type === "photo" ? "/gallery.webp" : "/music.mp3"), created: invitation.created }))),
];
const cleanup = invitations.filter((invitation) => ["expired", "trashed"].includes(invitation.status)).map((invitation, index) => {
  const retentionEnd = dayShift(30, invitation.trashedAt || invitation.expires);
  return { id: "JOB-" + String(index + 1).padStart(3, "0"), invitationId: invitation.id, key: "invitations/" + invitation.slug + "/",
    retentionEnd, scheduled: retentionEnd, status: retentionEnd > demoDay ? "retained" : invitation.status === "trashed" ? "failed" : "queued" };
});
const audit = Array.from({ length: 50 }, (_, index) => {
  const group = ["orders", "templates", "customers", "invitations", "refunds"][index % 5];
  const source = { orders, templates, customers, invitations, refunds }[group];
  return { id: "LOG-" + String(10050 - index), actor: index % 2 ? "Admin Temuaku" : "Sistem Demo", action: ["Pesanan dicatat", "Template diperbarui", "Pelanggan terdaftar", "Status undangan diperbarui", "Permintaan refund diterima"][index % 5],
    resource: group, resourceId: source[Math.floor(index / 5) % source.length].id, time: demoTimestamp(dayShift(-Math.floor(index / 3))), status: "success", reason: "Aktivitas simulasi", before: null, after: { source: "demo" } };
});

export const adminSeed = {
  categories, bundles, templates, versions, customers, orders, payments, invitations, refunds, vouchers, redemptions, media, cleanup, audit,
  content: {
    collection: templates.slice(0, 7).map(({ id }) => id),
    hero: { title: "Rayakan momen spesialmu.", description: "Undangan digital yang menceritakan kisah kalian.", cta: "Lihat Template", href: "/template", image: adminMedia.couple },
    banner: { title: "Wedding Season", description: "Koleksi desain untuk hari bahagia kalian.", cta: "Lihat koleksi", href: "/template", image: adminMedia.stationery, active: true },
    faq: [{ id: "FAQ-1", question: "Kapan masa aktif undangan dimulai?", answer: "Masa aktif dimulai ketika undangan pertama kali diterbitkan." }, { id: "FAQ-2", question: "Berapa lama undangan kedaluwarsa disimpan?", answer: "Data disimpan selama 30 hari setelah kedaluwarsa." }],
    footer: { text: "Undangan digital untuk setiap cerita.", email: "halo@temuaku.example", copyright: "Temuaku Studio 2026" },
  },
  settings: {
    platform: "Temuaku.com", logo: "", email: "halo@temuaku.example", support: "bantuan@temuaku.example", language: "id", timezone: "Asia/Jakarta",
    paymentEnvironment: "sandbox", webhook: "/api/payments/midtrans/webhook", bucket: "temuaku-assets-demo", admin: "Admin Temuaku", adminEmail: "admin@temuaku.example",
    paymentAlerts: true, refundAlerts: true, storageAlerts: true, expiryAlerts: true,
    sessions: [{ id: "SESSION-DEMO-01", name: "Browser ini", current: true }, { id: "SESSION-DEMO-02", name: "Perangkat demo", current: false }],
  },
};
