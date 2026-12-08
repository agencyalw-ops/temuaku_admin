"use client";
import Image from "next/image";
import { useState } from "react";
import { AdminCollectionGallery } from "../collection-gallery";
import { Modal, Tabs, useFeedback } from "../interactions";
import { Badge, Button, KeyValues, PageHeader, Panel } from "../ui";
import { adminRequest, useAdminResource } from "./request";
import { DataTable, formatBytes, formatDate, OperationError, Pager, ReasonDialog, ResourceState, useOperation } from "./common";
import { CollectionIncomplete, CollectionPicker, NoCoverflowData, SearchBar, useList, usePublishedCount } from "./products";

export function Simulation({ children }) {
  return <><p className="ta-live-banner" role="note"><Badge tone="amber">Simulasi</Badge> Halaman ini menampilkan data contoh tanpa metrik nyata.
    Aksi belum terhubung ke server dan tidak menyimpan perubahan sampai modul terkait aktif.</p>{children}</>;
}

export function LiveCollection() {
  const resource=useAdminResource("collection");
  const [choice,setChoice]=useState(null);
  const selected=choice??resource.data?.templates??[];
  const op=useOperation();
  const notify=useFeedback();
  const published=usePublishedCount();

  return <ResourceState resource={resource}>
      <Panel title="Koleksi Pilihan" actions={<Badge tone={resource.data?.active?"green":"amber"}>
        {resource.data?.active?"Aktif di beranda":"Belum dikonfigurasi"}</Badge>}>
        <div className="ta-live-stack">
          <CollectionIncomplete total={published}/>
          <CollectionPicker selected={selected} change={setChoice}/>
          <OperationError error={op.error} onReload={resource.reload}/>
          <div className="ta-form-actions"><Button disabled={!choice||op.busy} onClick={()=>setChoice(null)}>Kembalikan urutan</Button>
            <Button variant="primary" disabled={!choice||selected.length!==7||op.busy} onClick={()=>op.execute(async()=>{
              await adminRequest("collection",{method:"PUT",body:{templateIds:selected.map(row=>row.id)}});
              resource.reload(); setChoice(null); notify("The Collection diperbarui.");
            })}>Simpan Koleksi</Button></div>
        </div>
      </Panel>
      <Panel title="Pratinjau Coverflow">
        {selected.length===7 ? <div className="ta-collection-preview"><AdminCollectionGallery key={selected.map(row=>row.id).join("-")} templates={selected} live/></div>
          : <NoCoverflowData count={selected.length}/>}
      </Panel>
  </ResourceState>;
}

// Mobile Page System PRD §5: 0–3 templates for the mobile homepage, separate from The Collection.
export function LiveMobileFeatured() {
  const resource=useAdminResource("mobile-featured");
  const [choice,setChoice]=useState(null);
  const saved=resource.data?.templates??[];
  const selected=choice??saved;
  const op=useOperation();
  const notify=useFeedback();
  const unavailable=saved.filter(row=>!row.available);

  return <ResourceState resource={resource}>
      <Panel title="Template Unggulan Mobile" actions={<Badge tone={saved.some(row=>row.available)?"green":"amber"}>
        {saved.some(row=>row.available)?"Tampil di beranda mobile":"Tidak tampil (kosong)"}</Badge>}>
        <div className="ta-live-stack">
          <p className="ta-muted">Maksimal 3 template terbit yang punya thumbnail dan paket aktif. Terpisah dari The Collection (7 template).
            Daftar kosong menyembunyikan bagian ini di beranda mobile.</p>
          {unavailable.length>0&&<div className="ta-live-banner" role="status"><Badge tone="amber">Perlu ditinjau</Badge>
            {" "}{unavailable.map(row=>(row.name??"Template terhapus")+" ("+row.issues.join(", ")+")").join("; ")} tidak ditampilkan ke pengunjung.
            {" "}Lepas lalu simpan untuk merapikan daftar.</div>}
          <CollectionPicker selected={selected} change={setChoice} max={3}/>
          <OperationError error={op.error} onReload={()=>{ setChoice(null); resource.reload(); }}/>
          <div className="ta-form-actions"><Button disabled={!choice||op.busy} onClick={()=>setChoice(null)}>Kembalikan</Button>
            <Button variant="primary" disabled={!choice||selected.length>3||op.busy} onClick={()=>op.execute(async()=>{
              await adminRequest("mobile-featured",{method:"PUT",body:{templateIds:selected.map(row=>row.id),expectedRevision:resource.data.revision}});
              resource.reload(); setChoice(null); notify("Template unggulan mobile disimpan.");
            })}>Simpan</Button></div>
        </div>
      </Panel>
      <Panel title="Pratinjau Mobile">
        {selected.length ? <ol className="ta-mobile-featured-preview" aria-label="Pratinjau daftar mobile">
          {selected.map(row=><li key={row.id} data-hidden={row.available===false||undefined}>
            {row.thumbnailUrl ? <Image src={row.thumbnailUrl} alt="" width={64} height={85} unoptimized/> : <span className="ta-mobile-featured-preview__empty">Tanpa gambar</span>}
            <div><strong>{row.name}</strong><span>{typeof row.category==="string"?row.category:row.category?.name??""}</span>
              <span>{row.startingPrice?"Mulai "+formatRupiah(row.startingPrice):"Harga dari paket aktif"}</span>
              {row.available===false&&<Badge tone="amber">Disembunyikan</Badge>}</div>
          </li>)}
        </ol> : <p className="ta-muted">Belum ada template dipilih. Bagian ini tidak tampil di beranda mobile.</p>}
      </Panel>
  </ResourceState>;
}

function formatRupiah(value) {
  try { return new Intl.NumberFormat("id-ID",{style:"currency",currency:"IDR",maximumFractionDigits:0}).format(BigInt(value)); }
  catch { return value; }
}

function SessionDetail({ id }) {
  const detail=useAdminResource("storage/sessions/"+id);
  const data=detail.data;
  return <ResourceState resource={detail}>{data&&<div className="ta-live-stack">
    <KeyValues items={[["Template",data.templateName+" · v"+data.version],["Status",data.expired?data.status+" (kedaluwarsa)":data.status],
      ["Dibuat",formatDate(data.createdAt)],["Kedaluwarsa",formatDate(data.expiresAt)],["Pembaruan terakhir",formatDate(data.updatedAt)]]}/>
    <h3>Objek ({data.objects.length})</h3>
    {data.objects.length?<DataTable rows={data.objects} columns={[
      {label:"Jenis",render:row=><Badge>{row.kind}</Badge>},
      {label:"Target",render:row=>row.sectionKey?"Section "+row.sectionKey:row.slot?"Slot "+row.slot:row.name??row.kind},
      {label:"MIME",render:row=>row.mimeType},
      {label:"Ukuran",render:row=>formatBytes(row.size)},
      {label:"Key permanen",render:row=><div className="ta-live-wrap"><strong>{row.bucket}</strong><br/>{row.key}</div>},
      {label:"Staging",render:row=><div className="ta-live-wrap"><strong>{row.stagingBucket}</strong><br/>{row.stagingKey}</div>},
      {label:"Checksum",render:row=>row.checksum?<code title={row.checksum}>{row.checksum.slice(0,12)}…</code>:"Belum final"},
      {label:"Asal",render:row=>row.copiedFromVersion?"Salinan versi":"Upload"},
    ]}/>:<p className="ta-muted">Sesi tidak memuat objek.</p>}
    <h3>Job cleanup ({data.jobs.length})</h3>
    {data.jobs.length?<DataTable rows={data.jobs} columns={[
      {label:"Job",render:row=>row.jobType},{label:"Objek",render:row=><div className="ta-live-wrap">{row.objectKey}</div>},
      {label:"Status",render:row=><Badge tone={row.status==="FAILED"?"red":"gray"}>{row.status}</Badge>},
      {label:"Percobaan",render:row=>row.retryCount},{label:"Error terakhir",render:row=>row.lastError??"—"},
    ]}/>:<p className="ta-muted">Belum ada job cleanup.</p>}
  </div>}</ResourceState>;
}

function StorageQueue({ mode }) {
  const jobs=mode==="jobs";
  const list=useList("storage/"+mode);
  const [retry,setRetry]=useState(null);
  const [inspect,setInspect]=useState(null);
  const notify=useFeedback();
  const columns=jobs ? [
    {label:"Job",render:row=>row.jobType},
    {label:"Objek",render:row=><div className="ta-live-wrap"><strong>{row.bucket}</strong><br/>{row.objectKey}</div>},
    {label:"Status",render:row=><Badge tone={row.status==="FAILED"?"red":"gray"}>{row.status}</Badge>},
    {label:"Percobaan",render:row=>row.retryCount},
    {label:"Jadwal",render:row=>formatDate(row.nextAttemptAt)},
    {label:"Aksi",render:row=>row.status==="FAILED"&&row.uploadSessionId&&["DELETE_STAGE","DELETE_ORPHAN"].includes(row.jobType)
      ? <Button onClick={()=>setRetry(row)}>Ulangi job</Button>: "—"},
  ] : [
    {label:"Template",render:row=>row.templateName??"—"},
    {label:"Sesi",render:row=><code>{row.id}</code>},
    {label:"Status",render:row=><Badge>{row.status}</Badge>},
    {label:"Objek",render:row=>row.objectCount},
    {label:"Kedaluwarsa",render:row=>formatDate(row.expiresAt)},
    {label:"Aksi",render:row=><Button onClick={()=>setInspect(row.id)}>Detail objek</Button>},
  ];

  return <div className="ta-live-stack">
    <SearchBar onSearch={search=>list.filter({search})} placeholder={jobs?"Cari job Storage":"Cari ID atau status sesi"}>
      {jobs&&<select aria-label="Status job" value={list.filters.status??""} onChange={event=>list.filter({status:event.target.value})}>
        <option value="">Semua status</option>
        {["PENDING","RUNNING","COMPLETED","FAILED"].map(status=><option key={status}>{status}</option>)}
      </select>}
    </SearchBar>
    <ResourceState resource={list.resource} empty={jobs?"Belum ada job":"Belum ada sesi upload"}>
      <DataTable rows={list.resource.data??[]} columns={columns}/>
      <Pager meta={list.resource.meta} onPage={list.page}/>
    </ResourceState>
    {retry&&<ReasonDialog title="Jadwalkan ulang job cleanup?" action="Jadwalkan ulang" close={()=>setRetry(null)} confirm={async reason=>{
      await adminRequest("storage/jobs/"+retry.id+"/retry",{method:"POST",body:{reason}});
      setRetry(null); list.resource.reload(); notify("Job berhasil dimasukkan ke antrean.");
    }}><p>Job akan diproses oleh worker Storage.</p></ReasonDialog>}
    {inspect&&<Modal open drawer onChange={open=>{if(!open)setInspect(null);}} title="Detail Sesi Upload"><SessionDetail id={inspect}/></Modal>}
  </div>;
}

export function LiveStorage() {
  const [mode,setMode]=useState("sessions");
  return <div className="ta-page">
    <PageHeader title="Penyimpanan" description="Pantau sesi upload, metadata objek, dan antrean pembersihan Storage."/>
    <Tabs items={[["sessions","Sesi Upload"],["jobs","Job Storage"]]} value={mode} onChange={setMode}/>
    <Panel title={mode==="jobs"?"Job Storage":"Sesi Upload"}><StorageQueue key={mode} mode={mode}/></Panel>
  </div>;
}

export function AuditEntries({ resourceId }) {
  const list=useList("audit-logs",{resourceId});
  const [detail,setDetail]=useState(null);
  return <div className="ta-live-stack">
    <SearchBar placeholder="Cari aktivitas audit" onSearch={search=>list.filter({search})}>
      <select aria-label="Jenis resource" value={list.filters.resourceType??""} onChange={event=>list.filter({resourceType:event.target.value})}>
        <option value="">Semua resource</option>
        {["template","template_version","category","bundle","upload_session","storage_job","featured_collection","mobile_featured"].map(type=><option key={type}>{type}</option>)}
      </select>
    </SearchBar>
    <ResourceState resource={list.resource} empty="Belum ada aktivitas yang cocok">
      <DataTable rows={list.resource.data??[]} columns={[
        {label:"Waktu",render:row=>formatDate(row.createdAt)},
        {label:"Aktivitas",render:row=><strong>{row.action}</strong>},
        {label:"Resource",render:row=>row.resourceType},
        {label:"Aktor",render:row=>row.actorId??"Sistem"},
        {label:"Aksi",render:row=><Button onClick={()=>setDetail(row)}>Detail</Button>},
      ]}/>
      <Pager meta={list.resource.meta} onPage={list.page}/>
    </ResourceState>
    {detail&&<Modal open onChange={open=>{if(!open)setDetail(null);}} title="Detail Audit">
      <KeyValues items={[["Aktivitas",detail.action],["Resource",detail.resourceId??"—"],["Waktu",formatDate(detail.createdAt)],["Alasan",detail.reason??"—"]]}/>
      <h3>Perubahan</h3><pre className="ta-live-json">{JSON.stringify({sebelum:detail.oldValues,sesudah:detail.newValues},null,2)}</pre>
    </Modal>}
  </div>;
}

export function LiveAudit() {
  return <div className="ta-page"><PageHeader title="Log Audit" description="Telusuri aktivitas yang tercatat di database."/>
    <Panel title="Aktivitas Admin"><AuditEntries/></Panel></div>;
}

// Assisted Order PRD v1.4 §3: how customers order. The backend enforces the mode; this form only edits it.
const serviceModes=[
  ["ADMIN_ASSISTED","Dibantu admin (WhatsApp)","Pelanggan memesan lewat WhatsApp. Checkout Midtrans baru ditutup di server; pesanan yang sudah berjalan tetap bisa dibayar."],
  ["HYBRID","Hybrid","Pelanggan boleh memilih: pesan via WhatsApp atau checkout sendiri di website."],
  ["SELF_SERVICE","Mandiri (website)","Hanya checkout di website. Aktifkan setelah merchant Midtrans production disetujui dan diuji."],
];

function OrderSettings() {
  const resource=useAdminResource("order-settings");
  const notify=useFeedback();
  const [form,setForm]=useState(null);
  const [confirming,setConfirming]=useState(false);
  const saved=resource.data;
  const value=form??(saved?{serviceMode:saved.serviceMode,whatsappNumber:saved.whatsappNumber??""}:null);
  const changed=Boolean(form&&saved&&(form.serviceMode!==saved.serviceMode||form.whatsappNumber.trim()!==(saved.whatsappNumber??"")));
  return <Panel title="Pemesanan" actions={saved&&<Badge tone={saved.serviceMode==="SELF_SERVICE"?"teal":"green"}>
    {serviceModes.find(([mode])=>mode===saved.serviceMode)?.[1]}</Badge>}>
    <ResourceState resource={resource}>{value&&<form className="ta-form" onSubmit={event=>{event.preventDefault(); if(changed) setConfirming(true);}}>
      <fieldset className="ta-mode-options"><legend>Mode layanan</legend>
        {serviceModes.map(([mode,label,hint])=><label key={mode} className="ta-mode-option">
          <input type="radio" name="serviceMode" value={mode} checked={value.serviceMode===mode} onChange={()=>setForm({...value,serviceMode:mode})}/>
          <span><strong>{label}</strong><br/><span className="ta-muted">{hint}</span></span>
        </label>)}
      </fieldset>
      <label className="ta-field">Nomor WhatsApp bisnis
        <input type="tel" inputMode="tel" maxLength={32} placeholder="Contoh 0812-3456-7890" value={value.whatsappNumber}
          onChange={event=>setForm({...value,whatsappNumber:event.target.value})}/>
        <span className="ta-muted">Dipakai tombol &quot;Pesan via WhatsApp&quot;. Kosong = tombol diganti pesan &quot;hubungi admin&quot;.</span>
      </label>
      {value.serviceMode!=="SELF_SERVICE"&&!value.whatsappNumber.trim()&&<p className="ta-muted" role="note">
        <Badge tone="amber">Perhatian</Badge> Tanpa nomor WhatsApp, pelanggan tidak punya cara memesan saat checkout website ditutup.</p>}
      <div className="ta-form-actions"><Button disabled={!changed} onClick={()=>setForm(null)}>Batalkan</Button>
        <Button type="submit" variant="primary" disabled={!changed}>Simpan pengaturan</Button></div>
    </form>}</ResourceState>
    {confirming&&<ReasonDialog title="Simpan pengaturan pemesanan?" action="Simpan" close={()=>setConfirming(false)} confirm={async reason=>{
      await adminRequest("order-settings",{method:"PATCH",body:{serviceMode:value.serviceMode,whatsappNumber:value.whatsappNumber.trim(),revision:saved.revision,reason}});
      setConfirming(false); setForm(null); resource.reload(); notify("Pengaturan pemesanan disimpan.");
    }}><p>Perubahan mode berlaku untuk pesanan baru. Pesanan dan pembayaran yang sudah berjalan tidak diubah.</p></ReasonDialog>}
  </Panel>;
}

export function LiveSettings({ profile }) {
  const settings=useAdminResource("settings");
  return <div className="ta-page"><PageHeader title="Pengaturan" description="Pemesanan, status konfigurasi dan profil yang sedang masuk."/>
    <OrderSettings/>
    <Panel title="Profil Admin"><KeyValues items={[["Nama",profile.name??"—"],["Email",profile.email],["Peran","Super Admin"]]}/></Panel>
    <Panel title="Konfigurasi Server"><ResourceState resource={settings}>
      {settings.data&&<KeyValues items={[["PostgreSQL",settings.data.database],
        ["Supabase Storage",settings.data.storage],["Supabase Auth",settings.data.auth]].map(([label,configured])=>[
        label,<Badge key={label} tone={configured?"green":"amber"}>{configured?"Terkonfigurasi":"Belum dikonfigurasi"}</Badge>,
      ])}/>}
    </ResourceState></Panel>
  </div>;
}
