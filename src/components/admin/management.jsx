"use client";

import { useRouter } from "next/navigation";
import { ArrowDown, ArrowUp, CircleAlert, Ellipsis, FileText, Grid2X2, LayoutTemplate, List, Mail, Package, Plus, TicketPercent } from "lucide-react";
import { useState } from "react";
import { adminHref, options } from "@/lib/admin/config";
import { byId, money, number } from "@/lib/admin/format";
import { actionNames, inventoryFor, moveCategory, performAction, publication, remainingDays, saveResource } from "@/lib/admin/service";
import { resourceSchemas } from "@/lib/admin/validation";
import { useAdminData } from "@/lib/admin/state";
import { ManagedForm } from "./forms";
import { ConfirmDialog, DataTable, Modal, Pagination, SearchInput, SelectFilter, useFeedback } from "./interactions";
import { actionOptions, columnsFor, fieldsFor, filtersFor, recordMatches, resourceConfig, shownStatus } from "./resource-config";
import { ActionLink, Artwork, Button, Empty, IconButton, PageHeader, Panel, RecordLink, StatCard, Status } from "./ui";

const kindIcons = { templates: LayoutTemplate, invitations: Mail, refunds: CircleAlert, bundles: Package, vouchers: TicketPercent };
const dateFiltered = ["invitations", "orders", "payments", "refunds", "customers", "audit-logs"];

function resourceRows(data, section) {
  const rows = inventoryFor(data, section);
  if (section === "categories") return [...rows].sort((a, b) => a.order - b.order);
  if (section === "orders") return [...rows].sort((a, b) => b.created.localeCompare(a.created));
  return rows;
}

function filteredRows(data, section, view) {
  const query = view.query.toLowerCase().trim();
  const rows = resourceRows(data, section).filter((item) => {
    if (query && !recordMatches(data, item, query)) return false;
    for (const [id, value] of Object.entries(view.filters)) {
      if (!value) continue;
      if (id === "status" && shownStatus(section, item) !== value) return false;
      if (id === "expiry" && (item.status !== "active" || remainingDays(item) > 7)) return false;
      if (id !== "status" && id !== "expiry" && item[id] !== value) return false;
    }
    const dataDate = ((view.dateField ? item[view.dateField] : item.created || item.time) || "").slice(0, 10);
    return (!view.start || (dataDate && dataDate >= view.start)) && (!view.end || (dataDate && dataDate <= view.end));
  });
  if (view.sort === "new") return rows.toSorted((a, b) => (b.created ?? b.start ?? b.time ?? "").localeCompare(a.created ?? a.start ?? a.time ?? ""));
  if (view.sort === "popularity") {
    const purchases = data.orders.filter((order) => order.type === "purchase" && ["paid", "partial"].includes(order.status));
    return rows.toSorted((a, b) => purchases.filter((item) => item.templateId === b.id).length - purchases.filter((item) => item.templateId === a.id).length);
  }
  if (view.sort === "az") return rows.toSorted((a, b) => (a.name ?? a.id).localeCompare(b.name ?? b.id, "id"));
  return rows;
}

function Summary({ section, rows }) {
  if (!["templates", "invitations", "refunds"].includes(section)) return null;
  const icon = kindIcons[section] ?? FileText;
  const labels = options(section).filter(([key]) => key !== "purged" && key !== "removed");
  const states = [[null, section === "templates" ? "Total template" : section === "invitations" ? "Total undangan" : "Total permintaan"], ...labels];
  return <div className="ta-stat-grid ta-summary-grid">{states.map(([key, label], index) => <StatCard key={label} icon={icon} label={label}
    value={number(key ? rows.filter((item) => item.status === key).length : rows.length)} tone={["teal", "sand", "green", "orange"][index % 4]} />)}</div>;
}

function TemplateCards({ rows, data, open }) {
  if (!rows.length) return <Empty><p>Coba ubah kata kunci atau filter.</p></Empty>;
  return <div className="ta-template-grid">{rows.map((item) => <article key={item.id} className="ta-template-card">
    <RecordLink resource="templates" id={item.id}><Artwork template={item} /></RecordLink>
    <div className="ta-template-info"><div><RecordLink resource="templates" id={item.id}>{item.name}</RecordLink><p>{item.category} · v{item.version}</p></div>
      <IconButton aria-label={"Aksi " + item.name} onClick={() => open(item.id)}><Ellipsis size={18} /></IconButton></div>
    <div className="ta-template-footer"><Status resource="templates" status={item.status} /><span>{data.orders.filter((row) => row.type === "purchase" && ["paid", "partial"].includes(row.status) && row.templateId === item.id).length} pembelian · {data.invitations.filter((row) => row.templateId === item.id && row.status === "active").length} aktif</span></div>
  </article>)}</div>;
}

function BundleCards({ rows }) {
  return <div className="ta-bundle-grid">{rows.map((item) => <Panel key={item.id} title={item.name} actions={<Status resource="bundles" status={item.status} />}>
    <div className="ta-bundle-info"><strong>{money(item.price)}</strong><p>{item.description}</p>
      <ul><li>{item.duration} hari masa aktif sejak publikasi pertama</li><li>{item.activation} hari jendela aktivasi</li><li>Hingga {item.photos} foto dan {item.music} MB musik</li><li>{item.features}</li></ul>
      <ActionLink href={adminHref("bundles", item.id)}>Detail paket</ActionLink>
    </div>
  </Panel>)}</div>;
}

export function RecordActions({ section, item, data, onEdit, onAction }) {
  const actions = actionOptions(section, item).filter((key) => key !== "approve" || !publication(data, item));
  return <div className="ta-record-actions">
    {onEdit && <Button onClick={onEdit}>Edit {section === "templates" ? "metadata" : "data"}</Button>}
    {actions.map((key) => <Button key={key} variant={["remove", "delete", "suspend", "reject"].includes(key) ? "danger" : "outline"} onClick={() => onAction(key)}>{actionNames[key]}</Button>)}
  </div>;
}

export function ActionConfirmation({ section, item, action, close, transact }) {
  const notify = useFeedback();
  const label = actionNames[action];
  const description = action === "complete" ? "Simulasi ini mengembalikan 80% pembayaran yang memenuhi syarat, lalu mencabut hak undangan terkait."
    : action === "extend" ? "Durasi mengikuti pesanan perpanjangan terbayar. Tanggal publikasi pertama tetap tercatat."
    : action === "sync" ? "Perbarui waktu pemeriksaan data gateway simulasi."
    : action === "retry" ? "Antrean dijadwalkan kembali setelah masa retensi 30 hari."
    : "Konfirmasi perubahan untuk " + (item?.name || item?.id || "data ini") + ".";
  return <ConfirmDialog open={!!action && !!item} onChange={(open) => { if (!open) close(); }} title={label || "Konfirmasi aksi"} description={description}
    action={label} danger={["remove", "delete", "suspend", "reject"].includes(action)} reasonRequired={action !== "sync"}
    onConfirm={(reason) => {
      const result = transact((current) => performAction(current, section === "storage" ? "cleanup" : section, item.id, action, reason));
      if (!result.ok) return result.message;
      notify(result.message); close();
    }} />;
}

const initialView = { query: "", filters: {}, start: "", end: "", dateField: "", sort: "", page: 1, size: 8 };

export function ResourcePage({ section, startCreate = false, embedded = false }) {
  const config = resourceConfig[section];
  const { data, transact } = useAdminData();
  const notify = useFeedback();
  const router = useRouter();
  const [view, setView] = useState(initialView);
  const [mode, setMode] = useState("grid");
  const [edit, setEdit] = useState("");
  const [menu, setMenu] = useState("");
  const [action, setAction] = useState("");
  const [actionItem, setActionItem] = useState("");
  const original = resourceRows(data, section);
  const filtered = filteredRows(data, section, view);
  const page = Math.min(view.page, Math.max(1, Math.ceil(filtered.length / view.size)));
  const visible = filtered.slice((page - 1) * view.size, page * view.size);
  const menuItem = byId(original, menu);
  const editedRecord = byId(original, edit);

  function change(patch) { setView((previous) => ({ ...previous, page: 1, ...patch })); }
  function closeEdit() {
    setEdit("");

  }

  function run(item, key) { setMenu(""); setActionItem(item.id); setAction(key); }
  function shiftCategory(id, delta) {
    const result = transact((current) => moveCategory(current, id, delta));
    notify(result.message, result.ok);
  }
  const columns = columnsFor(section, data, (item) => <div className="ta-table-actions">
    <RecordLink resource={section} id={item.id}>Detail</RecordLink>
    {section !== "audit-logs" && <IconButton aria-label={"Aksi " + (item.name ?? item.id)} onClick={() => setMenu(item.id)}><Ellipsis size={17} /></IconButton>}
  </div>);

  if (startCreate) {
    const back = () => router.replace(adminHref(section));
    return <div className="ta-page">
      <PageHeader title={"Tambah " + config.singular} description={config.description}>
        <ActionLink href={adminHref(section)}>Kembali ke daftar</ActionLink>
      </PageHeader>
      <Panel title={"Data " + config.singular}>
        <ManagedForm schema={resourceSchemas[section]} fields={fieldsFor(section, data)} defaults={config.defaults} cancel={back} submit={(values) => {
          const result = transact((current) => saveResource(current, section, values));
          if (!result.ok) return result.message;
          notify(result.message); back();
        }} />
      </Panel>
    </div>;
  }

  return <div className="ta-page">
    {!embedded && <PageHeader title={config.title} description={config.description}>
      {section === "templates" ? <ActionLink href="/admin/templates/create" variant="primary"><Plus size={17} /> Tambah Template</ActionLink>
        : config.singular && <Button variant="primary" onClick={() => setEdit("create")}><Plus size={17} /> Tambah {config.singular}</Button>}
    </PageHeader>}
    <Summary section={section} rows={original} />
    {section === "bundles" && <BundleCards rows={filtered} />}
    <Panel className="ta-management-panel">
      <div className="ta-table-toolbar">
        <SearchInput label={"Cari " + config.title.toLowerCase()} placeholder={"Cari " + (config.singular ?? (section === "audit-logs" ? "aktivitas" : config.title.toLowerCase().replace("manajemen ", ""))) + "…"}
          value={view.query} onChange={(query) => change({ query })} />
        {filtersFor(section, data, original).map((filter) => <SelectFilter key={filter.id} label={filter.label} value={view.filters[filter.id] ?? ""}
          options={[["", filter.label], ...filter.options]} onChange={(value) => change({ filters: { ...view.filters, [filter.id]: value } })} />)}
        <SelectFilter label="Urutkan data" value={view.sort} onChange={(sort) => change({ sort })}
          options={[["", "Urutan awal"], ["new", "Terbaru"], ["az", "Nama A–Z"], ...(section === "templates" ? [["popularity", "Terpopuler"]] : [])]} />
        {section === "templates" && <div className="ta-mode" role="group" aria-label="Tampilan template">
          <IconButton aria-label="Tampilan kartu" aria-pressed={mode === "grid"} onClick={() => setMode("grid")}><Grid2X2 size={18} /></IconButton>
          <IconButton aria-label="Tampilan tabel" aria-pressed={mode === "table"} onClick={() => setMode("table")}><List size={19} /></IconButton>
        </div>}
      </div>
      {dateFiltered.includes(section) && <div className="ta-date-toolbar">
        {section === "invitations" && <SelectFilter label="Jenis tanggal" value={view.dateField} options={[["", "Tanggal dibuat"], ["firstPublished", "Tanggal publikasi"], ["expires", "Tanggal kedaluwarsa"]]} onChange={(dateField) => change({ dateField })} />}
        <label><span>Dari</span><input aria-label="Tanggal dari" type="date" value={view.start} onChange={(event) => change({ start: event.target.value })} /></label>
        <label><span>Sampai</span><input aria-label="Tanggal sampai" type="date" value={view.end} onChange={(event) => change({ end: event.target.value })} /></label>
        {(view.query || view.start || view.end || Object.values(view.filters).some(Boolean)) && <Button variant="ghost" onClick={() => setView(initialView)}>Reset filter</Button>}
        {view.start && view.end && view.start > view.end && <p role="status" className="ta-error-text">Tanggal akhir harus setelah tanggal mulai.</p>}
      </div>}
      {section === "templates" && mode === "grid" ? <TemplateCards rows={visible} data={data} open={setMenu} /> : <DataTable columns={columns} rows={visible} />}
      <Pagination page={page} total={filtered.length} size={view.size} change={(value) => setView((previous) => ({ ...previous, page: value }))} changeSize={(size) => change({ size })} />
    </Panel>

    <Modal open={!!menuItem} onChange={(open) => { if (!open) setMenu(""); }} title={menuItem?.name || menuItem?.id || "Aksi data"} description="Pilih tindakan untuk data simulasi.">
      {menuItem && <>
        <div className="ta-record-actions"><ActionLink href={adminHref(section, menuItem.id)} onClick={() => setMenu("")}>Lihat detail</ActionLink>
          {section === "templates" && <>
            <ActionLink href={adminHref(section, menuItem.id) + "?tab=preview"} onClick={() => setMenu("")}>Pratinjau</ActionLink><ActionLink href={adminHref(section, menuItem.id) + "?tab=versions"} onClick={() => setMenu("")}>Kelola versi</ActionLink>
            <ActionLink href={adminHref(section, menuItem.id) + "?tab=edit"} onClick={() => setMenu("")}>Edit metadata</ActionLink>
          </>}
          {section === "categories" && <>
            <Button onClick={() => shiftCategory(menuItem.id, -1)} disabled={original[0]?.id === menuItem.id}><ArrowUp size={16} /> Naik</Button>
            <Button onClick={() => shiftCategory(menuItem.id, 1)} disabled={original.at(-1)?.id === menuItem.id}><ArrowDown size={16} /> Turun</Button>
          </>}
        </div>
        <RecordActions section={section} item={menuItem} data={data}
          onEdit={config.singular ? () => { setEdit(menuItem.id); setMenu(""); } : undefined} onAction={(key) => run(menuItem, key)} />
      </>}
    </Modal>
    {config.singular && <Modal open={!!edit} onChange={(open) => { if (!open) closeEdit(); }} title={(editedRecord ? "Edit " : "Tambah ") + config.singular}>
      {edit && <ManagedForm key={edit} schema={resourceSchemas[section]} fields={fieldsFor(section, data)} defaults={editedRecord ?? config.defaults}
        cancel={closeEdit} submit={(values) => {
          const result = transact((current) => saveResource(current, section, values, editedRecord?.id));
          if (!result.ok) return result.message;
          notify(result.message); closeEdit();
        }} />}
    </Modal>}
    <ActionConfirmation section={section} action={action} item={byId(original, actionItem)} close={() => setAction("")} transact={transact} />
  </div>;
}
