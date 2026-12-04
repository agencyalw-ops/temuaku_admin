"use client";
import { Database, LayoutDashboard, Tags, UsersRound } from "lucide-react";
import { ActionLink, Badge, PageHeader, Panel, StatCard } from "../ui";
import { ResourceState } from "./common";
import { useAdminResource } from "./request";

const metrics=[["users","Pengguna",UsersRound,"green"],["templates","Template",LayoutDashboard,"teal"],
  ["activeCategories","Kategori aktif",Tags,"orange"],["pendingStorageJobs","Job Storage menunggu",Database,"sand"]];
const labels={orders:"Pesanan",payments:"Pembayaran",revenue:"Pendapatan",invitations:"Undangan",refunds:"Refund",reports:"Laporan bisnis"};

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
        <div className="ta-dashboard-grid">
          <Panel title="Operasional">
            <div className="ta-live-stack">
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
          <Panel title="Metrik bisnis belum tersedia"><div className="ta-live-stack">
            <div className="ta-live-controls">{data.unavailable.map(key=><Badge key={key}>{labels[key]??key}</Badge>)}</div>
          </div></Panel>
        </div>
      </>}
    </ResourceState>
  </div>;
}
