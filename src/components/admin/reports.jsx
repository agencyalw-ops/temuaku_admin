"use client";

import { ArrowDownRight, Coins, ReceiptText, ShoppingBag } from "lucide-react";
import { useState } from "react";
import { date, money, number, shortMoney } from "@/lib/admin/format";
import { getCustomer, getTemplate, revenueSeries, summarize } from "@/lib/admin/service";
import { useAdminData } from "@/lib/admin/state";
import { TrendChart } from "./charts";
import { DataTable, DateRange, ExportButton, initialRange, resolvedRange, Tabs } from "./interactions";
import { Badge, PageHeader, Panel, RecordLink, StatCard, Status } from "./ui";

const tabs = [["revenue", "Pendapatan"], ["orders", "Pesanan"], ["customers", "Pelanggan"], ["templates", "Template"], ["refunds", "Refund"]];
const titles = { revenue: "Pendapatan per interval", orders: "Pesanan di periode ini", customers: "Pelanggan baru", templates: "Performa template", refunds: "Permintaan refund" };
const series = { revenue: ["gross", "net", "refunded"], orders: ["paid", "pending", "failed"], customers: ["customers"], templates: ["paid"], refunds: ["requests"] };

function reportTable(tab, data, summary, points) {
  if (tab === "revenue") return {
    rows: points.map((row) => ({ ...row, id: row.date })),
    definitions: [["date", "Mulai interval", (row) => date(row.date)], ["gross", "Pendapatan kotor", (row) => money(row.gross)],
      ["refunded", "Refund", (row) => money(row.refunded)], ["net", "Estimasi bersih", (row) => money(row.net)]],
  };
  if (tab === "customers") return {
    rows: summary.customers,
    definitions: [["id", "ID", (row) => <RecordLink resource="customers" id={row.id} />], ["name", "Pelanggan"], ["email", "Email"],
      ["created", "Tanggal daftar", (row) => date(row.created)], ["provider", "Metode"]],
  };
  if (tab === "templates") return {
    rows: data.templates.map((item) => {
      const sales = summary.paid.filter((row) => row.templateId === item.id && row.type === "purchase");
      return { id: item.id, name: item.name, sales: sales.length, gross: sales.reduce((total, row) => total + row.amount, 0) };
    }).filter((row) => row.sales).sort((a, b) => b.sales - a.sales || b.gross - a.gross),
    definitions: [["name", "Template", (row) => <RecordLink resource="templates" id={row.id}>{row.name}</RecordLink>], ["sales", "Pembelian"], ["gross", "Pendapatan", (row) => money(row.gross)]],
  };
  const refund = tab === "refunds";
  return {
    rows: refund ? summary.refunds : summary.orders,
    definitions: [["id", refund ? "ID Refund" : "Pesanan", (row) => <RecordLink resource={tab} id={row.id} />],
      ["created", "Tanggal", (row) => date(row.created)], ["customerId", "Pelanggan", (row) => getCustomer(data, row.customerId)],
      [refund ? "reason" : "templateId", refund ? "Alasan" : "Template", refund ? undefined : (row) => getTemplate(data, row.templateId)],
      ["amount", "Jumlah", (row) => money(row.amount)], ["status", "Status", (row) => <Status resource={tab} status={row.status} />],
    ],
  };
}

export function ReportsPage() {
  const { data } = useAdminData();
  const [tab, setTab] = useState("revenue");
  const [range, setRange] = useState(initialRange);
  const { start, end } = resolvedRange(range);
  const summary = summarize(data, start, end);
  const points = revenueSeries(data, start, end);
  const table = reportTable(tab, data, summary, points);
  const bundles = data.bundles.map((item) => ({ ...item, sales: summary.paid.filter((order) => order.bundleId === item.id && order.type === "purchase").length })).sort((a, b) => b.sales - a.sales);
  const refundOrders = new Set(summary.refunds.filter((refund) => summary.paid.some((order) => order.id === refund.orderId)).map((refund) => refund.orderId)).size;
  const ratio = summary.paid.length ? refundOrders / summary.paid.length * 100 : 0;
  const metrics = [["Pendapatan kotor", shortMoney(summary.gross), Coins, "green", "Simulasi pembayaran tercatat"],
    ["Refund selesai", shortMoney(summary.refunded), ArrowDownRight, "orange", "Simulasi pengembalian dana"],
    ["Estimasi biaya", money(summary.fees), ReceiptText, "sand", "Asumsi demo 2% dari pendapatan kotor"],
    ["Estimasi pendapatan bersih", shortMoney(summary.net), ShoppingBag, "teal", "Kotor dikurangi refund dan estimasi biaya"]];
  return <div className="ta-page">
    <PageHeader title="Laporan & Analitik" description="Bandingkan kinerja pesanan, pendapatan, dan pengembalian dana dari data simulasi.">
      <Badge tone="green">Data simulasi</Badge><DateRange value={range} onChange={setRange} />
    </PageHeader>
    <div className="ta-stat-grid">{metrics.map(([label, value, icon, tone, context]) => <StatCard key={label} {...{ label, value, icon, tone, context }} />)}</div>
    <Tabs label="Laporan" items={tabs} value={tab} onChange={setTab} />
    <div className="ta-dashboard-grid">
      <Panel title={"Tren " + tabs.find(([key]) => key === tab)[1]} description={date(start) + " – " + date(end)}><TrendChart data={points} series={series[tab]} bars={tab !== "revenue"} /></Panel>
      <Panel title="Ringkasan periode"><dl className="ta-values">
        <div><dt>Pesanan dibayar</dt><dd>{number(summary.paid.length)}</dd></div>
        <div><dt>Rata-rata pesanan</dt><dd>{money(summary.paid.length ? Math.round(summary.gross / summary.paid.length) : 0)}</dd></div>
        <div><dt>Pelanggan baru</dt><dd>{number(summary.customers.length)}</dd></div>
        <div><dt>Tingkat permintaan refund</dt><dd>{number(Math.round(ratio * 10) / 10)}%</dd></div>
        <div><dt>Paket terlaris</dt><dd>{bundles[0]?.sales ? bundles[0].name + " · " + bundles[0].sales : "—"}</dd></div>
      </dl></Panel>
    </div>
    <Panel title={titles[tab]} actions={<ExportButton filename={"temuaku-demo-" + tab + "-" + end} headings={table.definitions.map(([, label]) => label)}
      rows={table.rows.map((row) => table.definitions.map(([key]) => row[key]))} />}>
      <DataTable rows={table.rows} columns={table.definitions.map(([key, label, render]) => ({ key, label, render }))} />
    </Panel>
  </div>;
}
