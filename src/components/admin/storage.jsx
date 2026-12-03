"use client";

import { AlertCircle, Database, Images, LayoutTemplate, Music, Timer } from "lucide-react";
import { useState } from "react";
import { size, date } from "@/lib/admin/format";
import { useAdminData } from "@/lib/admin/state";
import { DonutChart } from "./charts";
import { DataTable, Pagination, SearchInput, Tabs } from "./interactions";
import { ResourcePage } from "./management";
import { Badge, PageHeader, Panel, RecordLink, StatCard } from "./ui";

const tabs = [["templates", "Aset template"], ["media", "Media pelanggan"], ["queue", "Antrean pembersihan"], ["usage", "Penggunaan"]];
const sum = (media) => media.reduce((total, item) => total + item.size, 0);
const typeNames = { template: "Aset template", photo: "Foto", music: "Musik" };
const breakdown = [["template", "Aset template", LayoutTemplate, "green"], ["photo", "Foto pelanggan", Images, "sand"], ["music", "Musik pelanggan", Music, "teal"]];

function MediaTable({ rows }) {
  const [query, setQuery] = useState("");
  const [page, setPage] = useState(1);
  const limit = 8;
  const filtered = rows.filter((item) => (item.name + " " + item.id + " " + item.key).toLowerCase().includes(query.toLowerCase().trim()));
  return <Panel>
    <div className="ta-table-toolbar"><SearchInput label="Cari objek penyimpanan" placeholder="Cari nama atau kunci objek…" value={query} onChange={(value) => { setQuery(value); setPage(1); }} /></div>
    <DataTable rows={filtered.slice((page - 1) * limit, page * limit)} columns={[
      { key: "name", label: "Objek", render: (item) => <RecordLink resource="storage" id={item.id}>{item.name}</RecordLink> },
      { key: "type", label: "Tipe", render: (item) => typeNames[item.type] },
      { key: "key", label: "Kunci objek" },
      { key: "size", label: "Ukuran", render: (item) => size(item.size) },
      { key: "created", label: "Dibuat", render: (item) => date(item.created) },
    ]} />
    <Pagination page={page} total={filtered.length} size={limit} change={setPage} />
  </Panel>;
}

export function StoragePage() {
  const { data } = useAdminData();
  const [tab, setTab] = useState("templates");
  const objects = breakdown.map(([type, label, icon, tone]) => [label, size(sum(data.media.filter((item) => item.type === type))), icon, tone]);
  const queued = data.cleanup.filter((item) => item.status !== "deleted").length;
  const failed = data.cleanup.filter((item) => item.status === "failed").length;
  const summary = [["Total penyimpanan", size(sum(data.media)), Database, "teal"], ...objects, ["Menunggu pembersihan", queued, Timer, "sand"], ["Pembersihan gagal", failed, AlertCircle, "orange"]];
  return <div className="ta-page">
    <PageHeader title="Penyimpanan" description="Pantau aset dan metadata Cloudflare R2 dalam mode simulasi."><Badge tone="green">Data simulasi</Badge></PageHeader>
    <div className="ta-stat-grid">{summary.map(([label, value, icon, tone]) => <StatCard key={label} {...{ label, value, icon, tone }} />)}</div>
    <Tabs label="Bagian penyimpanan" items={tabs} value={tab} onChange={setTab} />
    {tab === "queue" ? <><p className="ta-inline-note">Data undangan baru memenuhi syarat penghapusan setelah 30 hari sejak kedaluwarsa atau masuk sampah.</p><ResourcePage section="storage" embedded /></>
      : tab === "usage" ? <Panel title="Distribusi Objek" description={"Total ukuran simulasi " + size(sum(data.media))}>
        <DonutChart items={breakdown.map(([type, label]) => ({ name: label, value: data.media.filter((item) => item.type === type).length }))} noun="Objek" />
      </Panel>
        : <MediaTable key={tab} rows={data.media.filter((item) => tab === "templates" ? item.type === "template" : item.type !== "template")} />}
  </div>;
}
