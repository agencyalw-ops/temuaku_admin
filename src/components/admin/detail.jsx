"use client";

import { ArrowLeft, ArrowUpRight, FileText, Plus } from "lucide-react";
import { useSearchParams } from "next/navigation";
import { useState } from "react";
import { adminHref, gatewayLabels, screenTitle, userSiteUrl } from "@/lib/admin/config";
import { byId, date, dateTime, dayShift, money, number, size } from "@/lib/admin/format";
import { addVersion, getBundle, getCustomer, getTemplate, publication, publishVersion, remainingDays, sampleTransaction, saveResource, standardRefund, updateTemplate, voucherStatus } from "@/lib/admin/service";
import { manifestSchema, resourceSchemas, templateMetadata, versionSchema } from "@/lib/admin/validation";
import { useAdminData } from "@/lib/admin/state";
import { field, ManagedForm } from "./forms";
import { ConfirmDialog, CopyButton, DataTable, Modal, SelectFilter, Tabs, useFeedback } from "./interactions";
import { ActionConfirmation, RecordActions } from "./management";
import { fieldsFor, resourceConfig } from "./resource-config";
import { ManifestEditor, metadataFields, TemplatePreview } from "./template-wizard";
import { ActionLink, Artwork, Badge, Button, Empty, KeyValues, PageHeader, Panel, RecordLink, Status, Timeline } from "./ui";

const overview = ["overview", "Ringkasan"];
const detailTabs = {
  templates: [overview, ["preview", "Pratinjau"], ["versions", "Versi"], ["bundles", "Paket"], ["usage", "Penggunaan"], ["activity", "Aktivitas"], ["edit", "Edit metadata"]],
  customers: [overview, ["orders", "Pesanan"], ["invitations", "Undangan"], ["refunds", "Refund"], ["activity", "Aktivitas"]],
  bundles: [overview, ["templates", "Template"], ["orders", "Riwayat pembelian"]],
};

function Related({ resource, rows, empty }) {
  if (!rows.length) return <Empty title={empty ?? "Belum ada data terkait"} />;
  return <DataTable rows={rows} columns={[
    { key: "id", label: "Data", render: (item) => <RecordLink resource={resource} id={item.id}>{item.name ?? item.id}</RecordLink> },
    { key: "date", label: "Tanggal", render: (item) => date(item.created) },
    ...(rows.some((item) => "amount" in item) ? [{ key: "amount", label: "Jumlah", render: (item) => money(item.amount) }] : []),
    { key: "status", label: "Status", render: (item) => <Status resource={resource} status={item.status} /> },
  ]} />;
}

function activity(data, resource, id) {
  return data.audit.filter((item) => item.resource === resource && item.resourceId === id);
}

function Json({ value }) {
  return <pre className="ta-json">{JSON.stringify(value ?? {}, null, 2)}</pre>;
}

function TemplateVersions({ template, data, transact }) {
  const notify = useFeedback();
  const list = data.versions.filter((row) => row.templateId === template.id).toReversed();
  const [mode, setMode] = useState("");
  const [selected, setSelected] = useState("");
  const [other, setOther] = useState("");
  const [publish, setPublish] = useState("");
  const [manifest, setManifest] = useState(template.manifest);
  const previous = byId(list, selected) ?? list[0];
  const compareWith = byId(list, other) ?? list[1];
  const close = () => { setMode(""); setSelected(""); setOther(""); };

  return <>
    <Panel title="Riwayat Versi" description="Undangan pelanggan menyimpan referensi versi pada saat pembelian."
      actions={<Button variant="primary" onClick={() => { setManifest(template.manifest); setMode("new"); }}><Plus size={16} /> Versi baru</Button>}>
      <DataTable rows={list} columns={[
        { key: "number", label: "Versi", render: (item) => "v" + item.number },
        { key: "notes", label: "Catatan rilis" },
        { key: "date", label: "Tanggal", render: (item) => date(item.date) },
        { key: "status", label: "Status", render: (item) => <Status resource="templates" status={item.status} /> },
        { key: "actions", label: "Aksi", render: (item) => <div className="ta-table-actions">
          <Button onClick={() => { setSelected(item.id); setMode("preview"); }}>Preview</Button>
          {list.length > 1 && <Button onClick={() => { setSelected(item.id); setOther(list.find((row) => row.id !== item.id).id); setMode("compare"); }}>Bandingkan</Button>}
          {(item.number !== template.version || template.status !== "published") && <Button onClick={() => setPublish(item.id)}>Terbitkan</Button>}
        </div> },
      ]} />
    </Panel>
    <Modal open={!!mode} onChange={(open) => { if (!open) close(); }} title={mode === "new" ? "Tambah versi" : mode === "compare" ? "Bandingkan manifest versi" : "Pratinjau versi"}>
      {mode === "new" && <div className="ta-form">
        <ManifestEditor rows={manifest} onChange={setManifest} />
        <ManagedForm schema={versionSchema} fields={[field("number", "Nomor versi"), field("notes", "Catatan rilis", "textarea", { wide: true })]}
          defaults={{ number: "", notes: "" }} submitLabel="Simpan versi draf" cancel={close} submit={(values) => {
            const parsed = manifestSchema.safeParse(manifest);
            if (!parsed.success) return parsed.error.issues[0].message;
            const result = transact((current) => addVersion(current, template.id, { ...values, manifest: parsed.data, files: template.files }));
            if (!result.ok) return result.message;
            notify(result.message); close();
          }} />
      </div>}
      {mode === "preview" && previous && <><TemplatePreview template={{ ...template, thumbnail: template.preview || template.thumbnail }} /><Json value={previous.manifest} /></>}
      {mode === "compare" && <div className="ta-split">
        {[[previous, selected, setSelected, "Versi pertama"], [compareWith, other, setOther, "Versi kedua"]].map(([version, selectedId, change, label]) =>
          <div key={label}><SelectFilter label={label} value={selectedId} onChange={change} options={list.map(({ id, number }) => [id, "v" + number])} />
            <Json value={version?.manifest} /></div>)}
      </div>}
    </Modal>
    <ConfirmDialog open={!!publish} onChange={(open) => { if (!open) setPublish(""); }} title="Terbitkan versi template"
      description="Versi baru berlaku untuk pembelian selanjutnya. Undangan yang sudah dimiliki tetap mengacu pada versi yang dibeli."
      action="Terbitkan versi" onConfirm={(reason) => {
        const result = transact((current) => publishVersion(current, template.id, publish, reason));
        if (!result.ok) return result.message;
        notify(result.message); setPublish("");
      }} />
  </>;
}

function TemplateRecord({ tab, item, data, transact }) {
  const notify = useFeedback();
  if (tab === "preview") return <Panel title="Pratinjau template"><TemplatePreview template={{ ...item, thumbnail: item.preview || item.thumbnail }} /></Panel>;
  if (tab === "versions") return <TemplateVersions template={item} data={data} transact={transact} />;
  if (tab === "bundles") return <Panel title="Paket yang tersedia"><Related resource="bundles" rows={data.bundles.filter((row) => item.bundleIds.includes(row.id))} /></Panel>;
  if (tab === "usage") return <Panel title="Penggunaan template"><Related resource="invitations" rows={data.invitations.filter((row) => row.templateId === item.id)} /></Panel>;
  if (tab === "activity") return <Panel title="Aktivitas template"><Timeline items={activity(data, "templates", item.id)} /></Panel>;
  if (tab === "edit") return <Panel title="Edit Metadata">
    <ManagedForm fields={metadataFields(data)} schema={templateMetadata} defaults={item} submit={(value) => {
      const result = transact((current) => updateTemplate(current, item.id, value));
      if (!result.ok) return result.message;
      notify(result.message);
    }} />
  </Panel>;

  return <>
    <div className="ta-split ta-detail-overview">
      <Panel title="Cover template"><div className="ta-detail-cover"><Artwork template={item} cover /></div></Panel>
      <Panel title="Metadata template" description={item.description}><KeyValues items={[
        ["Slug", item.slug], ["Kategori", byId(data.categories, item.categoryId)?.name], ["Versi saat ini", item.version],
        ["Tanggal dibuat", date(item.created)], ["Kunci objek R2 simulasi", <code key="r2-key">templates/{item.slug}/{item.version}/</code>],
        ["Pembelian", number(data.orders.filter((row) => row.type === "purchase" && ["paid", "partial"].includes(row.status) && row.templateId === item.id).length)],
        ["Undangan aktif", number(data.invitations.filter((row) => row.templateId === item.id && row.status === "active").length)],
      ]} /></Panel>
    </div>
    <Panel title="Manifest versi aktif"><Json value={item.manifest} /></Panel>
  </>;
}

function InvitationRecord({ item, data }) {
  const [preview, setPreview] = useState(false);
  const template = byId(data.templates, item.templateId);
  const media = data.media.filter((row) => row.resourceId === item.id);
  const retain = item.trashedAt || (item.status === "expired" ? item.expires : "");
  const url = "https://temuaku.example/undangan/" + item.slug;
  const invitationTemplate = template ? { ...template, couple: item.name.split(" & ") } : null;
  const events = [
    { label: "Hak undangan diperoleh", date: item.created },
    ...(item.firstPublished ? [{ label: "Publikasi pertama", date: item.firstPublished }] : []),
    ...(item.expires ? [{ label: "Masa aktif berakhir", date: item.expires }] : []),
    ...(item.trashedAt ? [{ label: "Masuk sampah", date: item.trashedAt }] : []),
    ...(retain ? [{ label: "Jadwal akhir retensi", date: dayShift(30, retain) }] : []),
  ];
  return <>
    <div className="ta-split">
      <Panel title="Undangan pelanggan" actions={<Button onClick={() => setPreview(true)}>Pratinjau</Button>}>
        <div className="ta-detail-cover"><Artwork template={invitationTemplate} cover /></div>
        <KeyValues items={[["Tautan publik simulasi", <span key="public-url" className="ta-inline-group"><code>{url}</code><CopyButton value={url} /></span>], ["Hak undangan", item.entitlement ? "Tersedia" : "Dicabut"]]} />
      </Panel>
      <Panel title="Publikasi & Masa Aktif"><KeyValues items={[
        ["Pelanggan", <RecordLink key="customer" resource="customers" id={item.customerId}>{getCustomer(data, item.customerId)}</RecordLink>],
        ["Pesanan", <RecordLink key="order" resource="orders" id={item.orderId} />],
        ["Template / versi pembelian", getTemplate(data, item.templateId) + " · v" + item.templateVersion],
        ["Paket", getBundle(data, item.bundleId)], ["Batas aktivasi", date(item.activatedBy)], ["Publikasi pertama", dateTime(item.firstPublished)],
        ["Kedaluwarsa", date(item.expires)], ["Sisa masa aktif", item.expires ? remainingDays(item) + " hari" : "Menunggu publikasi"],
        ["Penghapusan terjadwal", retain ? date(dayShift(30, retain)) : "—"], ["Media", media.length + " objek · " + size(media.reduce((total, row) => total + row.size, 0))],
      ]} /></Panel>
    </div>
    <div className="ta-split"><Panel title="Siklus undangan"><Timeline items={events} /></Panel><Panel title="Riwayat audit"><Timeline items={activity(data, "invitations", item.id)} /></Panel></div>
    {item.status === "expired" && <ActionLink href={userSiteUrl}>Simulasikan tautan kedaluwarsa <ArrowUpRight size={16} /></ActionLink>}
    <Modal open={preview} onChange={setPreview} title="Pratinjau undangan simulasi"><TemplatePreview template={invitationTemplate} /></Modal>
  </>;
}

function OrderRecord({ item, data }) {
  const [invoice, setInvoice] = useState(false);
  const bundle = item.bundleSnapshot;
  const payments = data.payments.filter((row) => row.orderId === item.id);
  const requests = data.refunds.filter((row) => row.orderId === item.id);
  const invitation = byId(data.invitations, item.invitationId);
  const customer = <RecordLink resource="customers" id={item.customerId}>{getCustomer(data, item.customerId)}</RecordLink>;
  return <>
    <div className="ta-split">
      <Panel title="Ringkasan pesanan" actions={<Button onClick={() => setInvoice(true)}><FileText size={16} /> Lihat invoice</Button>}>
        <KeyValues items={[["Pelanggan", customer], ["Jenis", item.type === "purchase" ? "Pembelian" : "Perpanjangan"],
          ["Template yang dibeli", getTemplate(data, item.templateId) + " v" + item.templateVersion],
          ["Harga awal", money(item.original)], ["Diskon", money(item.discount)], ["Jumlah dibayar", money(item.amount)],
          ["Undangan", invitation ? <RecordLink key="related-invitation" resource="invitations" id={invitation.id} /> : "—"],
          ["Kelayakan refund", !invitation ? "Tidak ada hak undangan terkait" : item.status !== "paid" ? "Periksa status pesanan" : invitation.firstPublished ? "Tinjau kebijakan setelah publikasi" : "80% sebelum publikasi pertama"],
        ]} />
        <div className="ta-record-actions"><CopyButton value={item.id}>Salin ID pesanan</CopyButton>{requests.map((row) => <ActionLink href={adminHref("refunds", row.id)} key={row.id}>Tinjau refund</ActionLink>)}</div>
      </Panel>
      <Panel title="Snapshot paket saat pembelian"><KeyValues items={[
        ["Nama paket", bundle.name], ["Harga paket", money(bundle.price)], ["Durasi", bundle.duration + " hari"], ["Jendela aktivasi", bundle.activation + " hari"],
        ["Hak foto", bundle.photos], ["Ukuran musik", size(bundle.music)], ["Fitur", bundle.features], ["Perpanjangan", bundle.extension ? money(bundle.extensionPrice) : "Tidak ditawarkan"],
      ]} /></Panel>
    </div>
    <div className="ta-split"><Panel title="Pembayaran terkait"><Related resource="payments" rows={payments} /></Panel>
      <Panel title="Riwayat pesanan"><Timeline items={[{ date: item.created, label: "Pesanan dibuat" }, ...(item.paidAt ? [{ date: item.paidAt, label: "Pembayaran dikonfirmasi dalam data demo" }] : []), ...activity(data, "orders", item.id)]} /></Panel></div>
    <Modal title="Invoice simulasi" description={item.id} open={invoice} onChange={setInvoice}><div className="ta-print-invoice">
      <KeyValues items={[["Pelanggan", getCustomer(data, item.customerId)], ["Tanggal pesanan", date(item.created)], ["Produk", getTemplate(data, item.templateId)], ["Paket", bundle.name], ["Total", money(item.amount)]]} />
    </div><div className="ta-form-actions"><Button onClick={() => window.print()}>Cetak invoice</Button></div></Modal>
  </>;
}

function PaymentRecord({ item, data }) {
  return <div className="ta-split">
    <Panel title="Detail Pembayaran Simulasi"><KeyValues items={[
      ["Pesanan", <RecordLink key="order" resource="orders" id={item.orderId} />], ["Pelanggan", getCustomer(data, item.customerId)],
      ["Referensi Midtrans", item.gatewayId], ["Metode", item.method], ["Jumlah", money(item.amount)], ["Status gateway", gatewayLabels[item.gateway]],
      ["Status aplikasi", <Status key="application-status" resource="payments" status={item.status} />], ["Sinkronisasi terakhir", dateTime(item.synced)],
    ]} /></Panel>
    <Panel title="Riwayat webhook simulasi"><Timeline items={sampleTransaction(item)} /></Panel>
  </div>;
}

function RefundRecord({ item, data }) {
  const first = publication(data, item);
  return <>
    <div className="ta-split">
      <Panel title="Kelayakan dan Perhitungan">
        {first && <div className="ta-inline-note"><Badge tone="amber">Perlu tinjauan kebijakan</Badge><p>Kebijakan setelah publikasi pertama masih perlu dikaji.</p></div>}
        <KeyValues items={[
          ["Pembayaran awal", money(item.original)], ["Perhitungan sebelum publikasi", money(item.original) + " × 80%"],
          ["Estimasi refund yang memenuhi syarat", first ? "Menunggu peninjauan" : money(standardRefund(item.original))],
          ["Jumlah diminta", money(item.amount)], ["Alasan pelanggan", item.reason], ["Catatan admin", item.notes || "—"],
        ]} />
      </Panel>
      <Panel title="Pesanan & Riwayat Publikasi"><KeyValues items={[
        ["Pesanan", <RecordLink key="order" resource="orders" id={item.orderId} />], ["Pembayaran", <RecordLink key="payment" resource="payments" id={item.paymentId} />],
        ["Status pembayaran", <Status key="payment-status" resource="payments" status={byId(data.payments, item.paymentId)?.status} />],
        ["Undangan", <RecordLink key="invitation" resource="invitations" id={item.invitationId} />], ["Publikasi pertama", date(first)],
      ]} /></Panel>
    </div>
    <Panel title="Linimasa Persetujuan"><Timeline items={[{ date: item.created, label: "Permintaan dibuat", reason: item.reason }, ...activity(data, "refunds", item.id)]} /></Panel>
  </>;
}

function CustomerRecord({ item, data, tab }) {
  if (tab === "activity") return <Panel title="Aktivitas akun"><Timeline items={activity(data, "customers", item.id)} /></Panel>;
  const orders = data.orders.filter((row) => row.customerId === item.id);
  const invitations = data.invitations.filter((row) => row.customerId === item.id);
  const refunds = data.refunds.filter((row) => row.customerId === item.id);
  if (tab !== "overview") return <Panel title={screenTitle(tab)}><Related resource={tab} rows={{ orders, invitations, refunds }[tab]} /></Panel>;
  return <Panel title="Informasi Akun"><KeyValues items={[
    ["Email", item.email], ["Pendaftaran", date(item.created)], ["Login", item.provider], ["Verifikasi email", item.verified ? "Terverifikasi" : "Menunggu"],
    ["Total pesanan", number(orders.length)], ["Undangan aktif", number(invitations.filter((row) => row.status === "active").length)],
    ["Pengeluaran", money(orders.filter((row) => ["paid", "partial"].includes(row.status)).reduce((total, row) => total + row.amount, 0) - refunds.filter((row) => row.status === "completed").reduce((total, row) => total + row.amount, 0))],
  ]} /></Panel>;
}

function BundleRecord({ tab, item, data }) {
  if (tab === "templates") return <Panel title="Template dalam paket"><Related resource="templates" rows={data.templates.filter((row) => row.bundleIds.includes(item.id))} /></Panel>;
  if (tab === "orders") return <Panel title="Riwayat pembelian"><Related resource="orders" rows={data.orders.filter((row) => row.bundleId === item.id)} /></Panel>;
  return <Panel title="Rincian paket" description={item.description}><KeyValues items={[
    ["Harga simulasi", money(item.price)], ["Masa aktif sejak publikasi pertama", item.duration + " hari"], ["Jendela aktivasi", item.activation + " hari"],
    ["Foto", item.photos], ["Musik", size(item.music)], ["Fitur", item.features], ["Harga perpanjangan", item.extension ? money(item.extensionPrice) : "Tidak ditawarkan"],
  ]} /></Panel>;
}

function AuditDetail({ item }) {
  const [open, setOpen] = useState(false);
  return <Panel title="Peristiwa audit" actions={<Button onClick={() => setOpen(true)}>Lihat perubahan</Button>}>
    <KeyValues items={[["Admin", item.actor], ["Aksi", item.action], ["Sumber", item.resource], ["ID sumber", item.resourceId], ["Waktu", dateTime(item.time)], ["Alasan", item.reason || "—"]]} />
    <Modal open={open} onChange={setOpen} title="Nilai sebelum dan sesudah" description={item.id} drawer>
      <div className="ta-split"><div><strong>Sebelum</strong><Json value={item.before} /></div><div><strong>Sesudah</strong><Json value={item.after} /></div></div>
      {resourceConfig[item.resource] && <ActionLink href={adminHref(item.resource, item.resourceId)}>Buka sumber data <ArrowUpRight size={16} /></ActionLink>}
    </Modal>
  </Panel>;
}

function SimpleRecord({ section, item, data }) {
  if (section === "audit-logs") return <AuditDetail item={item} />;
  if (section === "storage") return <Panel title="Metadata penyimpanan simulasi"><KeyValues items={[
    ["Kunci objek", <code key="object-key">{item.key}</code>], ["Sumber", item.invitationId ? <RecordLink key="invitation-resource" resource="invitations" id={item.invitationId} /> :
      <RecordLink key="media-resource" resource={item.type === "template" ? "templates" : "invitations"} id={item.resourceId} />],
    ...(item.size ? [["Ukuran", size(item.size)], ["Dibuat", date(item.created)]] : [["Masa retensi", date(item.retentionEnd)], ["Jadwal pembersihan", date(item.scheduled)]]),
  ]} /></Panel>;
  if (section === "categories") return <Panel title="Kategori Wedding" description={item.description}>
    <KeyValues items={[["Slug", item.slug], ["Urutan tampilan", item.order]]} />
    <Related resource="templates" rows={data.templates.filter((row) => row.categoryId === item.id)} />
  </Panel>;
  const used = data.redemptions.filter((row) => row.voucherId === item.id).length;
  return <Panel title="Ketentuan voucher" description={item.description}><KeyValues items={[
    ["Diskon", item.discountType === "percent" ? item.discount + "%" : money(item.discount)], ["Minimum pembelian", money(item.minimum)], ["Potongan maksimal", money(item.maximum)],
    ["Masa berlaku", date(item.start) + " – " + date(item.end)], ["Terpakai", used + " penukaran"], ["Sisa kuota", Math.max(0, item.limit - used)], ["Per pelanggan", item.perCustomer],
    ["Paket yang berlaku", item.eligibleBundles.map((id) => getBundle(data, id)).join(", ") || "Semua paket"],
    ["Template yang berlaku", item.eligibleTemplates.map((id) => getTemplate(data, id)).join(", ") || "Semua template"],
  ]} /></Panel>;
}

const renderers = { templates: TemplateRecord, invitations: InvitationRecord, orders: OrderRecord, payments: PaymentRecord, refunds: RefundRecord, customers: CustomerRecord, bundles: BundleRecord };
export function RecordDetail({ section, id }) {
  const { data, transact } = useAdminData();
  const notify = useFeedback();
  const configuredTab = useSearchParams().get("tab");
  const tabs = detailTabs[section];
  const [tab, setTab] = useState(tabs?.some(([key]) => key === configuredTab) ? configuredTab : "overview");
  const [action, setAction] = useState("");
  const [edit, setEdit] = useState(false);
  const list = section === "audit-logs" ? data.audit : section === "storage" ? [...data.cleanup, ...data.media] : data[section];
  const item = byId(list, id);
  const Renderer = renderers[section] ?? SimpleRecord;

  if (!item) return <Empty title="Data simulasi tidak ditemukan"><ActionLink href={adminHref(section)}>Kembali ke daftar</ActionLink></Empty>;
  const canEdit = !!resourceSchemas[section];
  const status = section === "vouchers" ? voucherStatus(item) : item.status;
  return <div className="ta-page">
    <ActionLink href={adminHref(section)} variant="ghost"><ArrowLeft size={17} /> {screenTitle(section)}</ActionLink>
    <PageHeader title={item.name ?? item.id} description={(resourceConfig[section]?.title ?? "Detail data") + " · " + item.id}>
      {status && <Status resource={section} status={status} />}
    </PageHeader>
    {(item.status || canEdit) && <RecordActions section={section} item={item} data={data} onEdit={canEdit ? () => setEdit(true) : undefined} onAction={setAction} />}
    {tabs && <Tabs label="Bagian detail" items={tabs} value={tab} onChange={setTab} />}
    <Renderer {...{ section, tab, item, data, transact }} />
    {canEdit && <Modal open={edit} onChange={setEdit} title={"Edit " + resourceConfig[section].singular}>
      <ManagedForm schema={resourceSchemas[section]} fields={fieldsFor(section, data)} defaults={item} cancel={() => setEdit(false)} submit={(values) => {
        const result = transact((current) => saveResource(current, section, values, item.id));
        if (!result.ok) return result.message;
        notify(result.message); setEdit(false);
      }} />
    </Modal>}
    <ActionConfirmation {...{ section, item, action, transact }} close={() => setAction("")} />
  </div>;
}
