"use client";
import { CircleDollarSign, Database, LayoutDashboard, Mail, ShoppingBag, Tags, UsersRound } from "lucide-react";
import { ActionLink, Badge, PageHeader, Panel, StatCard } from "../ui";
import { ResourceState, formatMoney } from "./common";
import { useAdminResource } from "./request";

const metrics=[["users","Pengguna",UsersRound,"green"],["templates","Template",LayoutDashboard,"teal"],
  ["activeCategories","Kategori aktif",Tags,"orange"],["pendingStorageJobs","Job Storage menunggu",Database,"sand"]];
const labels={customers:"Pelanggan",reports:"Laporan bisnis"};

export function LiveDashboard() {
  const resource=useAdminResource("dashboard");
  const data=resource.data;
  return <div className="ta-page">
    <PageHeader title="Dashboard Admin" description="Kelola platform undangan pernikahan Temuaku.com.">
      <ActionLink variant="primary" href="/admin/templates/create">Tambah Template</ActionLink>
    </PageHeader>
    <ResourceState resource={resource}>
      {data&&<>
        <div className="ta-stat-grid">{metrics.map(([key,label,Icon,tone])=><StatCard key={key} label={label}
          value={data[key]} icon={Icon} tone={tone} context={key==="templates"?data.publishedTemplates+" terbit":undefined}/>)}</div>
        <div className="ta-stat-grid">
          <StatCard label="Pendapatan lunas" value={formatMoney(data.business.revenue)} icon={CircleDollarSign} tone="green"/>
          <StatCard label="Pesanan lunas" value={data.business.paidOrders} icon={ShoppingBag} tone="teal"
            context={data.business.pendingOrders+" menunggu bayar"}/>
          <StatCard label="Undangan aktif" value={data.business.activeInvitations} icon={Mail} tone="orange"
            context={data.business.awaitingActivation+" menunggu aktivasi"}/>
        </div>
        <div className="ta-dashboard-grid">
          <Panel title="Operasional">
            <div className="ta-live-stack">
              <div className="ta-live-controls"><span>Refund</span><Badge tone={data.business.pendingRefunds?"amber":"green"}>
              {data.business.pendingRefunds?data.business.pendingRefunds+" menunggu tinjauan":"Tidak ada antrean"}</Badge><ActionLink href="/admin/refunds">Buka Refund</ActionLink></div>
              {data.business.manualOrders&&<div className="ta-live-controls"><span>Pesanan WhatsApp</span>
                <Badge tone={data.business.manualOrders.unpaid?"amber":"green"}>{data.business.manualOrders.unpaid+" menunggu bayar"}</Badge>
                <Badge tone={data.business.manualOrders.inProduction?"teal":"green"}>{data.business.manualOrders.inProduction+" dikerjakan"}</Badge>
                <Badge tone={data.business.manualOrders.inReview?"amber":"green"}>{data.business.manualOrders.inReview+" ditinjau pelanggan"}</Badge>
                <ActionLink href="/admin/manual-orders">Buka Pesanan WhatsApp</ActionLink></div>}
              {!!data.business.pendingExtensions&&<div className="ta-live-controls"><span>Perpanjangan</span><Badge tone="amber">
                {data.business.pendingExtensions+" lunas belum diterapkan"}</Badge><ActionLink href="/admin/orders">Buka Pesanan</ActionLink></div>}
              <div className="ta-live-controls"><span>Cleanup Storage</span><Badge tone={data.failedStorageJobs?"amber":"green"}>
                {data.failedStorageJobs?data.failedStorageJobs+" gagal":"Tidak ada job gagal"}</Badge><ActionLink href="/admin/storage">Buka Storage</ActionLink></div>
              <div className="ta-live-controls"><span>The Collection</span><Badge tone={data.collectionActive?"green":"amber"}>
                {data.collectionActive?"Aktif":data.publishedTemplates<data.collectionRequired
                  ?"Konfigurasi belum lengkap · "+data.publishedTemplates+"/"+data.collectionRequired+" terbit":"Belum dikonfigurasi"}</Badge>
                <ActionLink href="/admin/content">Kelola koleksi</ActionLink></div>
              <div className="ta-live-controls"><span>Validasi template</span><Badge tone={data.failedVersions?"red":"green"}>
                {data.failedVersions?data.failedVersions+" versi gagal validasi":"Tidak ada versi gagal"}</Badge><ActionLink href="/admin/templates">Buka Template</ActionLink></div>
              <div className="ta-live-controls"><span>Sesi upload</span><Badge tone={data.expiredUploadSessions?"amber":"green"}>
                {data.expiredUploadSessions?data.expiredUploadSessions+" sesi kedaluwarsa menunggu cleanup":"Tidak ada sesi kedaluwarsa"}</Badge><ActionLink href="/admin/storage">Buka Storage</ActionLink></div>
            </div>
          </Panel>
          <Panel title="Modul belum tersambung"><div className="ta-live-stack">
            <div className="ta-live-controls">{data.unavailable.map(key=><Badge key={key}>{labels[key]??key}</Badge>)}</div>
          </div></Panel>
        </div>
      </>}
    </ResourceState>
  </div>;
}
