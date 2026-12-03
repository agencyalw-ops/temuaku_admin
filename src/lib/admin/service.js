import { demoDay } from "./config";
import { byId, dayShift, daysBetween, demoTimestamp } from "./format";

const checked = (condition, message) => { if (!condition) throw new Error(message); };
const updateRow = (rows, id, changes) => rows.map((row) => row.id === id ? { ...row, ...changes } : row);
const nextId = (prefix) => prefix + "-" + globalThis.crypto.randomUUID().slice(0, 8).toUpperCase();
const timestamp = () => new Date().toISOString();

export function voucherStatus(voucher) {
  if (voucher.status === "disabled") return "disabled";
  if (voucher.start > demoDay) return "scheduled";
  if (voucher.end < demoDay) return "expired";
  return "active";
}

export const getCustomer = (data, id) => byId(data.customers, id)?.name ?? "—";
export const getTemplate = (data, id) => byId(data.templates, id)?.name ?? "—";
export const getBundle = (data, id) => byId(data.bundles, id)?.name ?? "—";
export const publication = (data, refund) => byId(data.invitations, refund.invitationId)?.firstPublished;
export const remainingDays = (invitation) => invitation?.expires ? Math.max(0, daysBetween(demoDay, invitation.expires)) : 0;
export const standardRefund = (amount) => Math.round(amount * .8);
export const collectionIsValid = (data, ids) => ids.length === 7 && new Set(ids).size === 7 && ids.every((id) => byId(data.templates, id)?.status === "published");

function log(next, resource, resourceId, action, reason = "", before = null, after = null) {
  return { ...next, audit: [{ id: nextId("LOG"), actor: next.settings.admin, resource, resourceId, action,
    time: timestamp(), status: "success", reason, before, after }, ...next.audit] };
}

export function saveResource(data, resource, value, id) {
  const rows = data[resource];
  const before = byId(rows, id);
  checked(!id || before, "Data tidak ditemukan.");
  if (value.slug || resource === "vouchers") {
    checked(!rows.some((row) => row.id !== id && (value.slug ? row.slug === value.slug : row.name === value.name)), "Slug atau kode sudah dipakai.");
  }
  const record = { ...before, ...value, id: id || nextId({ categories: "CAT", bundles: "BND", vouchers: "VCH" }[resource]), status: before?.status ?? "active" };
  const next = { ...data, [resource]: before ? updateRow(rows, id, record) : [...rows, record] };
  if (resource === "categories" && before?.name !== record.name) {
    next.templates = data.templates.map((item) => item.categoryId === record.id ? { ...item, category: record.name } : item);
  }
  return log(next, resource, record.id, before ? "Data diperbarui" : "Data ditambahkan", "", before, record);
}

export function createTemplate(data, value, status) {
  checked(!data.templates.some((row) => row.slug === value.slug), "Slug template sudah dipakai.");
  const category = byId(data.categories, value.categoryId);
  checked(category?.status === "active", "Pilih kategori aktif.");
  const id = value.slug;
  const template = { ...value, id, category: category.name, occasion: "Wedding", motif: "ivory",
    couple: ["Aditya", "Anindya"], date: "2026-12-20", status, created: demoDay, bundleIds: data.bundles.filter((bundle) => bundle.status === "active").map((bundle) => bundle.id) };
  const version = { id: id + "-" + value.version, templateId: id, number: value.version, status, date: demoDay, notes: value.notes, manifest: value.manifest, files: value.files };
  return log({ ...data, templates: [template, ...data.templates], versions: [...data.versions, version] }, "templates", id, "Template ditambahkan", "", null, { status, version: value.version });
}

export function updateTemplate(data, id, value) {
  const template = byId(data.templates, id);
  checked(template, "Template tidak ditemukan.");
  checked(!data.templates.some((row) => row.id !== id && row.slug === value.slug), "Slug template sudah dipakai.");
  const category = byId(data.categories, value.categoryId);
  checked(category, "Kategori tidak ditemukan.");
  const after = { ...value, category: category.name };
  const before = { name: template.name, slug: template.slug, categoryId: template.categoryId, description: template.description };
  return log({ ...data, templates: updateRow(data.templates, id, after) }, "templates", id, "Metadata diperbarui", "", before, after);
}

export function addVersion(data, templateId, value) {
  const template = byId(data.templates, templateId);
  checked(template, "Template tidak ditemukan.");
  checked(!data.versions.some((row) => row.templateId === templateId && row.number === value.number), "Nomor versi sudah dipakai.");
  const version = { ...value, id: templateId + "-" + value.number, templateId, status: "draft", date: demoDay };
  return log({ ...data, versions: [...data.versions, version] }, "templates", templateId, "Versi draf ditambahkan", "", null, { version: value.number });
}

export function publishVersion(data, templateId, versionId, reason) {
  const version = byId(data.versions, versionId);
  const template = byId(data.templates, templateId);
  checked(template && version?.templateId === templateId, "Versi tidak ditemukan.");
  checked(byId(data.categories, template.categoryId)?.status === "active", "Aktifkan kategori sebelum menerbitkan.");
  const versions = data.versions.map((row) => row.id === versionId ? { ...row, status: "published" }
    : row.templateId === templateId && row.status === "published" ? { ...row, status: "archived" } : row);
  const after = { version: version.number, manifest: version.manifest, files: version.files ?? {}, status: "published" };
  return log({ ...data, templates: updateRow(data.templates, templateId, after), versions }, "templates", templateId, "Versi diterbitkan", reason, { version: template.version }, { version: version.number });
}

export function saveCollection(data, ids) {
  checked(collectionIsValid(data, ids), "Pilih tepat tujuh template terbit yang berbeda.");
  return log({ ...data, content: { ...data.content, collection: ids } }, "content", "collection", "Koleksi pilihan diperbarui", "", data.content.collection, ids);
}

export function saveContent(data, key, value) {
  return log({ ...data, content: { ...data.content, [key]: value } }, "content", key, "Konten diperbarui", "", data.content[key], value);
}

export function saveSettings(data, changes, reason) {
  return log({ ...data, settings: { ...data.settings, ...changes } }, "settings", "platform", "Pengaturan diperbarui", reason);
}

export function logPasswordSimulation(data) {
  return log(data, "settings", "security", "Perubahan kata sandi disimulasikan");
}

export function moveCategory(data, id, delta) {
  const list = [...data.categories].sort((a, b) => a.order - b.order);
  const index = list.findIndex((row) => row.id === id);
  const to = index + delta;
  checked(index >= 0 && to >= 0 && to < list.length, "Kategori sudah berada di ujung daftar.");
  [list[index], list[to]] = [list[to], list[index]];
  return log({ ...data, categories: list.map((row, position) => ({ ...row, order: position + 1 })) }, "categories", id, "Urutan kategori diubah");
}

function extendInvitation(data, invitation) {
  const order = data.orders.find((item) => item.invitationId === invitation.id && item.type === "extension" && item.status === "paid" && !item.applied);
  const template = byId(data.templates, invitation.templateId);
  checked(invitation.entitlement && ["active", "unpublished"].includes(invitation.status) && invitation.expires >= demoDay, "Masa aktif undangan sudah berakhir atau hak undangan tidak tersedia.");
  checked(template?.status === "published", "Perpanjangan tersedia untuk template yang masih terbit di katalog demo.");
  checked(order?.bundleSnapshot.extension, "Belum ada pesanan perpanjangan terbayar yang dapat diterapkan.");
  return { ...data, orders: updateRow(data.orders, order.id, { applied: true }),
    invitations: updateRow(data.invitations, invitation.id, { expires: dayShift(order.bundleSnapshot.duration, invitation.expires) }) };
}

function refundTransition(data, refund, action, reason) {
  const invitation = byId(data.invitations, refund.invitationId);
  const order = byId(data.orders, refund.orderId);
  const nextStatus = { approve: "approved", reject: "rejected", process: "processing", complete: "completed" }[action];
  const expected = { approve: "requested", reject: "requested", process: "approved", complete: "processing" }[action];
  checked(nextStatus && refund.status === expected, "Status refund telah berubah. Muat ulang pilihan.");
  if (action !== "reject") {
    checked(invitation && !invitation.firstPublished, "Ajukan peninjauan kebijakan untuk undangan yang sudah pernah terbit.");
    checked(order?.status === "paid", "Pesanan belum memenuhi syarat refund.");
  }
  const refunds = updateRow(data.refunds, refund.id, { status: nextStatus, notes: reason });
  if (action !== "complete") return { ...data, refunds };
  const trashedAt = demoDay;
  const retentionEnd = dayShift(30, trashedAt);
  return { ...data, refunds,
    orders: updateRow(data.orders, order.id, { status: "partial" }),
    payments: updateRow(data.payments, refund.paymentId, { status: "partial", gateway: "partial_refund", synced: timestamp() }),
    invitations: updateRow(data.invitations, invitation.id, { status: "trashed", entitlement: false, trashedAt, note: reason }),
    cleanup: [...data.cleanup, { id: nextId("JOB"), invitationId: invitation.id, key: "invitations/" + invitation.slug + "/", retentionEnd, scheduled: retentionEnd, status: "retained" }],
  };
}

export function performAction(data, resource, id, action, reason) {
  const rows = data[resource];
  const item = byId(rows, id);
  checked(item, "Data tidak ditemukan.");
  let next = data;
  let changes;

  switch (resource) {
    case "templates": {
      if (action === "publish") {
        const version = data.versions.find((row) => row.templateId === id && row.number === item.version);
        return publishVersion(data, id, version?.id, reason);
      }
      checked(!data.content.collection.includes(id), "Ganti template ini dari tujuh pilihan sebelum mengarsipkan atau menghapusnya dari katalog.");
      checked(item.status !== "removed", "Template sudah dihapus dari katalog.");
      changes = { status: action === "archive" ? "archived" : "removed" };
      break;
    }
    case "categories": {
      if (action === "delete") {
        checked(!data.templates.some((row) => row.categoryId === id), "Kategori ini masih dipakai oleh template.");
        return log({ ...data, categories: rows.filter((row) => row.id !== id) }, resource, id, "Kategori dihapus", reason, item);
      }
      changes = { status: action === "enable" ? "active" : "inactive" };
      break;
    }
    case "bundles":
      changes = { status: action === "enable" ? "active" : "inactive" };
      break;
    case "customers":
      changes = { status: action === "enable" ? "active" : "suspended" };
      break;
    case "vouchers":
      changes = { status: action === "enable" ? "active" : "disabled" };
      break;
    case "invitations":
      if (action === "extend") next = extendInvitation(data, item);
      else if (action === "disable") {
        checked(item.status === "active", "Hanya undangan aktif yang dapat dinonaktifkan.");
        changes = { status: "unpublished", note: reason };
      } else {
        checked(item.status === "unpublished" && item.firstPublished && item.expires >= demoDay && item.entitlement, "Undangan belum dapat ditayangkan kembali.");
        changes = { status: "active", note: reason };
      }
      break;
    case "payments":
      changes = { synced: timestamp() };
      break;
    case "refunds":
      next = refundTransition(data, item, action, reason);
      break;
    case "cleanup": {
      const invitation = byId(data.invitations, item.invitationId);
      checked(item.status === "failed" && item.retentionEnd <= demoDay && ["expired", "trashed"].includes(invitation?.status), "Pekerjaan masih dalam masa retensi, sudah dijadwalkan, atau undangan masih aktif.");
      changes = { status: "queued", scheduled: demoDay };
      break;
    }
    default:
      throw new Error("Aksi ini tidak tersedia.");
  }
  if (changes) next = { ...data, [resource]: updateRow(rows, id, changes) };
  return log(next, resource === "cleanup" ? "storage" : resource, id, actionNames[action], reason, { status: item.status }, { status: byId(next[resource], id)?.status });
}

export const actionNames = {
  publish: "Terbitkan", archive: "Arsipkan", remove: "Hapus dari katalog", enable: "Aktifkan", disable: "Nonaktifkan", delete: "Hapus kategori",
  extend: "Terapkan perpanjangan", suspend: "Tangguhkan akun", sync: "Periksa status transaksi", approve: "Setujui refund",
  reject: "Tolak permintaan", process: "Simulasikan proses refund", complete: "Tandai simulasi selesai", retry: "Jadwalkan ulang",
};

export function summarize(data, start = dayShift(-29), end = demoDay) {
  const orders = data.orders.filter((item) => item.created >= start && item.created <= end);
  const paid = orders.filter((item) => ["paid", "partial", "refunded"].includes(item.status));
  const refunds = data.refunds.filter((item) => item.created >= start && item.created <= end);
  const gross = paid.reduce((total, item) => total + item.amount, 0);
  const refunded = refunds.filter((item) => item.status === "completed").reduce((total, item) => total + item.amount, 0);
  const fees = Math.round(gross * .02);
  const customers = data.customers.filter((item) => item.created >= start && item.created <= end);
  return { orders, paid, refunds, gross, refunded, fees, net: gross - refunded - fees, customers };
}

export function revenueSeries(data, start, end) {
  const length = Math.max(1, daysBetween(start, end) + 1);
  const width = Math.max(1, Math.ceil(length / 8));
  return Array.from({ length: Math.ceil(length / width) }, (_, index) => {
    const from = dayShift(index * width, start);
    const to = dayShift(Math.min((index + 1) * width, length) - 1, start);
    const result = summarize(data, from, to);
    return { date: from, gross: result.gross, net: result.net, refunded: result.refunded, paid: result.paid.length,
      pending: result.orders.filter((item) => item.status === "pending").length, failed: result.orders.filter((item) => item.status === "failed").length,
      customers: result.customers.length, requests: result.refunds.length };
  });
}

export function inventoryFor(data, section) {
  if (section === "audit-logs") return data.audit;
  if (section === "storage") return data.cleanup;
  return data[section] ?? [];
}

export const entityTitle = (item) => item?.name || item?.id || "—";
export const sampleTransaction = (payment) => [{ date: demoTimestamp(payment.created), label: "Simulasi transaksi dibuat" }, { date: payment.synced, label: "Status gateway · " + payment.gateway }];
