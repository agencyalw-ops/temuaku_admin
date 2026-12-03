"use client";

import Link from "next/link";
import { ArrowRight, CalendarClock, ChartNoAxesCombined, CircleAlert, CreditCard, LayoutTemplate, Mail, Package, Plus, ReceiptText, RotateCcw, ShoppingBag, TicketPercent, UsersRound, Wallet } from "lucide-react";
import { useState } from "react";
import { adminHref } from "@/lib/admin/config";
import { byId, date, dayShift, daysBetween, money, number, shortMoney } from "@/lib/admin/format";
import { getBundle, getCustomer, getTemplate, remainingDays, revenueSeries, summarize } from "@/lib/admin/service";
import { useAdminData } from "@/lib/admin/state";
import { DonutChart, TrendChart } from "./charts";
import { DataTable, DateRange, initialRange, resolvedRange } from "./interactions";
import { ActionLink, Artwork, Badge, Panel, PageHeader, RecordLink, StatCard, Status, ViewAll } from "./ui";

const changeLabel = (current, previous) => {
  const change = previous ? Math.round((current - previous) / previous * 100) : null;
  return change === null ? null : (change >= 0 ? "↑ +" : "↓ ") + change + "%";
};

function DashboardCards({ summary, previous, data }) {
  const rows = [
    ["Pendapatan kotor", shortMoney(summary.gross), Wallet, "orange", "vs periode sebelumnya", changeLabel(summary.gross, previous.gross)],
    ["Estimasi bersih", shortMoney(summary.net), CreditCard, "sand", "Setelah refund dan estimasi biaya", changeLabel(summary.net, previous.net)],
    ["Pesanan dibayar", number(summary.paid.length), ShoppingBag, "teal", "vs periode sebelumnya", changeLabel(summary.paid.length, previous.paid.length)],
    ["Total pelanggan", number(data.customers.length), UsersRound, "green", number(summary.customers.length) + " pelanggan baru di periode ini", changeLabel(summary.customers.length, previous.customers.length)],
    ["Undangan aktif", number(data.invitations.filter((item) => item.status === "active").length), Mail, "green", "Status saat ini"],
    ["Draf undangan", number(data.invitations.filter((item) => item.status === "draft").length), ReceiptText, "sand", "Menunggu publikasi pertama"],
    ["Template terbit", number(data.templates.filter((item) => item.status === "published").length), LayoutTemplate, "teal", number(data.templates.length) + " template di katalog admin"],
    ["Refund menunggu", number(data.refunds.filter((item) => item.status === "requested").length), RotateCcw, "orange", "Menunggu peninjauan"],
  ];
  return <div className="ta-stat-grid">{rows.map(([label, value, icon, tone, context, trend]) => <StatCard key={label} {...{ label, value, icon, tone, context, trend }} />)}</div>;
}

function RecentOrders({ data }) {
  const recent = [...data.orders].sort((a, b) => b.created.localeCompare(a.created)).slice(0, 5);
  return <Panel className="ta-recent" title="Pesanan Terbaru" actions={<ViewAll href="/admin/orders" />}>
    <DataTable rows={recent} columns={[
      { key: "id", label: "No. Pesanan", render: (item) => <RecordLink resource="orders" id={item.id} /> },
      { key: "customer", label: "Pelanggan", render: (item) => getCustomer(data, item.customerId) },
      { key: "template", label: "Template", render: (item) => getTemplate(data, item.templateId) },
      { key: "bundle", label: "Paket", render: (item) => getBundle(data, item.bundleId) },
      { key: "amount", label: "Total", render: (item) => money(item.amount) },
      { key: "created", label: "Tanggal", render: (item) => date(item.created) },
      { key: "status", label: "Status", render: (item) => <Status resource="orders" status={item.status} /> },
      { key: "link", label: "Aksi", render: (item) => <RecordLink resource="orders" id={item.id}>Detail</RecordLink> },
    ]} />
  </Panel>;
}

function TemplatePanel({ data }) {
  return <Panel title="Kelola Template" actions={<ActionLink href="/admin/templates/create" variant="primary"><Plus size={15} /> Tambah</ActionLink>}>
    <div className="ta-dashboard-art">
      {data.content.collection.slice(0, 3).map((id) => {
        const template = byId(data.templates, id);
        return <Link key={id} href={adminHref("templates", id)}><Artwork template={template} /><strong>{template.name}</strong><Status resource="templates" status={template.status} /></Link>;
      })}
    </div>
  </Panel>;
}

function Operations({ data }) {
  const rows = [
    ["Refund menunggu", data.refunds.filter((item) => item.status === "requested").length, "/admin/refunds", RotateCcw],
    ["Pembayaran gagal", data.payments.filter((item) => item.status === "failed").length, "/admin/payments", CircleAlert],
    ["Undangan segera kedaluwarsa", data.invitations.filter((item) => item.status === "active" && remainingDays(item) <= 7).length, "/admin/invitations", CalendarClock],
    ["Data menunggu penghapusan", data.cleanup.filter((item) => item.status !== "deleted").length, "/admin/storage", Mail],
    ["Paket aset perlu validasi", data.templates.filter((item) => !item.files?.html || !item.files?.css || !item.manifest?.length).length, "/admin/templates", LayoutTemplate],
  ];
  return <Panel title="Perhatian Operasional"><ul className="ta-operations">
    {rows.map(([label, count, href, Icon]) => <li key={label}><Link href={href}><Icon size={17} /><span>{label}</span><Badge tone={count ? "amber" : "gray"}>{number(count)}</Badge></Link></li>)}
  </ul></Panel>;
}

export function Dashboard() {
  const { data } = useAdminData();
  const [range, setRange] = useState(initialRange);
  const { start, end } = resolvedRange(range);
  const size = daysBetween(start, end) + 1;
  const summary = summarize(data, start, end);
  const previous = summarize(data, dayShift(-size, start), dayShift(-1, start));
  const graph = revenueSeries(data, start, end);
  const distribution = data.categories.map((category) => ({ name: category.name, value: data.templates.filter((item) => item.categoryId === category.id).length }));
  const lifecycle = ["draft", "active", "unpublished", "expired", "trashed"].map((status, index) => ({
    name: ["Draf", "Aktif", "Nonaktif", "Kedaluwarsa", "Sampah"][index], value: data.invitations.filter((item) => item.status === status).length,
  }));
  const performance = data.templates.map((item) => {
    const matches = summary.paid.filter((order) => order.templateId === item.id && order.type === "purchase");
    return { id: item.id, purchases: matches.length, revenue: matches.reduce((total, order) => total + order.amount, 0), name: item.name };
  }).sort((a, b) => b.purchases - a.purchases).slice(0, 5);

  return <div className="ta-page">
    <PageHeader title="Dashboard Admin" description="Kelola platform undangan pernikahan Temuaku.com.">
      <Badge tone="green">Data simulasi</Badge><DateRange value={range} onChange={setRange} />
    </PageHeader>
    <DashboardCards summary={summary} previous={previous} data={data} />
    <div className="ta-dashboard-grid">
      <Panel title="Ringkasan Pendapatan" description="Pendapatan kotor, refund, dan estimasi pendapatan bersih." actions={<ViewAll href="/admin/reports">Laporan</ViewAll>}>
        <TrendChart data={graph} series={["gross", "net", "refunded"]} />
      </Panel>
      <Panel title="Distribusi Template" description="Rincian berdasarkan kategori."><DonutChart items={distribution} noun="Template" /></Panel>
      <RecentOrders data={data} />
      <TemplatePanel data={data} />
      <Panel title="Aktivitas Terbaru" actions={<ViewAll href="/admin/audit-logs" />}>
        <ul className="ta-activity">{data.audit.slice(0, 4).map((item) => <li key={item.id}><span className="ta-activity-icon"><ChartNoAxesCombined size={15} /></span><div><strong>{item.action}</strong><small>{item.actor} · {item.resourceId}</small></div><time>{date(item.time)}</time></li>)}</ul>
      </Panel>
      <Operations data={data} />
      <Panel title="Statistik Pesanan"><TrendChart data={graph} series={["paid", "pending", "failed"]} compact bars /></Panel>
      <Panel title="Siklus Undangan"><DonutChart items={lifecycle} noun="Undangan" /></Panel>
      <Panel title="Performa Template" description="Berdasarkan pembelian di periode terpilih."><DataTable rows={performance} columns={[
        { key: "name", label: "Template", render: (item) => <RecordLink resource="templates" id={item.id}>{item.name}</RecordLink> },
        { key: "purchases", label: "Pembelian" }, { key: "revenue", label: "Pendapatan", render: (item) => money(item.revenue) },
      ]} /></Panel>
      <Panel title="Aksi Cepat"><div className="ta-quick-actions">
        <ActionLink href="/admin/templates/create"><Plus size={17} /> Tambah template</ActionLink>
        <ActionLink href="/admin/bundles/create"><Package size={17} /> Buat paket</ActionLink>
        <ActionLink href="/admin/vouchers/create"><TicketPercent size={17} /> Buat voucher</ActionLink>
        <ActionLink href="/admin/refunds"><RotateCcw size={17} /> Tinjau refund</ActionLink>
        <ActionLink href="/admin/reports"><ArrowRight size={17} /> Lihat laporan</ActionLink>
      </div></Panel>
    </div>
  </div>;
}
