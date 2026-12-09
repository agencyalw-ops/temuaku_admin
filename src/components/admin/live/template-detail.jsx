"use client";
import Image from "next/image";
import { useState } from "react";
import { z } from "zod";
import { ManagedForm, field } from "../forms";
import { Modal, useFeedback } from "../interactions";
import { ActionLink, Badge, Button, Empty, KeyValues, PageHeader, Panel } from "../ui";
import { adminRequest, useAdminResource } from "./request";
import {
  DataTable, OperationError, ResourceState, formatBytes, formatDate, formatMoney, inputDecimal, inputDescription, inputSlug, inputText, useOperation,
} from "./common";
import { TemplateActions } from "./products";
import { AuditEntries } from "./operations";
import { LivePreview } from "./preview";
import { TemplatePhotoFolder } from "./photo-folders";

export const metadataSchema=z.object({
  name:inputText,slug:inputSlug,description:inputDescription.pipe(z.string().min(1,"Isi deskripsi template.")),categoryId:z.uuid(),
});
export const wizardHref=(draft,version,step=1)=>"/admin/templates/create?"+new URLSearchParams({draft,version,step});
export const editableVersion=version=>["DRAFT","READY","FAILED"].includes(version.status);

export function MetadataForm({ row, categories, submit, cancel, submitLabel }) {
  const choices=(categories??[]).filter(item=>item.isActive||item.id===row?.categoryId).map(item=>[item.id,item.name]);
  return <ManagedForm fields={[field("name","Nama Template"),field("slug","Slug"),
    field("categoryId","Kategori","select",{choices:[["","Pilih kategori"],...choices]}),
    field("description","Deskripsi","textarea",{wide:true})]}
    schema={row?metadataSchema:metadataSchema.extend({slug:z.union([z.literal(""),inputSlug])})}
    defaults={{name:row?.name??"",slug:row?.slug??"",description:row?.description??"",categoryId:row?.categoryId??""}}
    submit={submit} cancel={cancel} submitLabel={submitLabel}/>;
}

function VersionPreview({ version }) {
  const sections=useAdminResource("template-versions/"+version.id+"/sections");
  return <ResourceState resource={sections}><LivePreview versionId={version.id} sections={sections.data}/></ResourceState>;
}

function VersionInspector({ version }) {
  const detail=useAdminResource("template-versions/"+version.id);
  const data=detail.data;
  return <ResourceState resource={detail}>{data&&<div className="ta-live-stack">
    <KeyValues items={[["Status",data.status],["Revisi",data.revision??"—"],["Checksum paket",data.checksum??"Belum tervalidasi"],
      ["CSS global",data.hasCss?"Terunggah":"Belum ada"],["Manifest",data.manifestKey?"Terunggah":"Belum ada"],
      ["Thumbnail",data.thumbnailSlot?"Slot "+data.thumbnailSlot:"Belum dipilih"],["Dibuat",formatDate(data.createdAt)],["Terbit",formatDate(data.publishedAt)]]}/>
    <h3>Section</h3>
    {data.sections.length?<DataTable rows={data.sections} columns={[
      {label:"#",render:row=>row.sortOrder},{label:"Kunci",render:row=><code>{row.sectionKey}</code>},{label:"Nama",render:row=>row.name},
      {label:"Jenis",render:row=>row.sectionType},
      {label:"Status",render:row=><Badge tone={row.isEnabled?"green":"gray"}>{row.isEnabled?"Aktif":"Nonaktif"}{row.isRequired?" · Wajib":""}</Badge>},
      {label:"HTML",render:row=>row.checksum?"Terverifikasi":"Belum ada"},
    ]}/>:<Empty title="Belum ada section"/>}
    <h3>Gambar</h3>
    {data.images.length?<div className="ta-live-cards">{data.images.map(image=><article key={image.slot} className="ta-wizard-section">
      <div className="ta-live-controls"><strong>Slot {image.slot}</strong>{data.thumbnailSlot===image.slot&&<Badge tone="teal">Thumbnail</Badge>}</div>
      <div className="ta-live-thumb">{image.url?<Image src={image.url} alt={"Gambar slot "+image.slot} fill unoptimized sizes="200px"/>:<span className="ta-muted">Tidak tersedia</span>}</div>
      <span className="ta-muted">{image.mimeType} · {formatBytes(image.fileSize)}{image.width?" · "+image.width+"×"+image.height:""}</span>
    </article>)}</div>:<Empty title="Belum ada gambar"/>}
    <h3>Aset font</h3>
    {data.assets.length?<DataTable rows={data.assets} columns={[
      {label:"Objek",render:row=><code className="ta-live-wrap">{row.objectKey}</code>},{label:"Tipe",render:row=>row.mimeType},
      {label:"Ukuran",render:row=>formatBytes(row.fileSize)},
    ]}/>:<p className="ta-muted">Tidak ada font tambahan.</p>}
    <h3>Manifest</h3>
    {data.manifest?<pre className="ta-live-json">{JSON.stringify(data.manifest,null,2)}</pre>:<p className="ta-muted">Manifest belum difinalisasi.</p>}
  </div>}</ResourceState>;
}

function PublishVersion({ template, version, close, reload }) {
  const op=useOperation();
  const notify=useFeedback();
  return <Modal open onChange={open=>{if(!open&&!op.busy)close();}} title={"Terbitkan versi "+version.version+"?"}>
    <p>Versi ini akan dikunci dan menjadi versi aktif {template.name}. Undangan yang sudah dibeli tetap memakai versi yang dibeli.</p>
    <OperationError error={op.error} onReload={()=>{reload();close();}}/>
    <div className="ta-form-actions"><Button disabled={op.busy} onClick={close}>Batal</Button>
      <Button variant="primary" disabled={op.busy} onClick={()=>op.execute(async()=>{
        await adminRequest("template-versions/"+version.id+"/publish",{method:"POST",body:{
          expectedRevision:version.revision,idempotencyKey:"publish-"+version.id+"-"+version.revision.replace(/[^0-9]/g,""),
        }});
        notify("Versi "+version.version+" diterbitkan.");
        reload(); close();
      })}>{op.busy?"Menerbitkan…":"Terbitkan"}</Button></div>
  </Modal>;
}

function BundleForm({ row, close, save }) {
  const offers=useAdminResource("bundles?limit=100&sort=name");
  const active=(offers.data??[]).filter(bundle=>bundle.isActive);
  const defaults=Object.fromEntries(active.flatMap(bundle=>{
    const current=row.bundles.find(item=>item.bundleId===bundle.id&&item.isActive);
    return [[bundle.id,!!current],[bundle.id+"-price",current?.priceOverride??""]];
  }));
  return <Modal open onChange={open=>{if(!open)close();}} title="Tetapkan Paket">
    <ResourceState resource={offers}>
      {active.length ? <ManagedForm fields={active.flatMap(bundle=>[
        field(bundle.id,bundle.name+" · "+formatMoney(bundle.price),"check"),
        field(bundle.id+"-price","Harga khusus "+bundle.name,"text",{note:"Kosongkan untuk memakai harga paket."}),
      ])} schema={z.record(z.string(),z.union([z.boolean(),z.string()]))} defaults={defaults}
        cancel={close} submit={async values=>{
          const bundles=[];
          for(const bundle of active.filter(item=>values[item.id])){
            const custom=values[bundle.id+"-price"];
            const parsed=inputDecimal.safeParse(custom);
            if(custom&&!parsed.success) return "Harga khusus "+bundle.name+" harus berupa rupiah bulat yang valid.";
            bundles.push({bundleId:bundle.id,priceOverride:custom?parsed.data:null});
          }
          if(!bundles.length&&row.status==="PUBLISHED") return "Template terbit harus memiliki minimal satu paket aktif.";
          await save(bundles);
        }}/> : <Empty title="Belum ada paket aktif"><ActionLink href="/admin/bundles">Kelola paket</ActionLink></Empty>}
    </ResourceState>
  </Modal>;
}

function TemplateRecord({ row, reload }) {
  const [dialog,setDialog]=useState(null);
  const [preview,setPreview]=useState(null);
  const [inspect,setInspect]=useState(null);
  const [publishing,setPublishing]=useState(null);
  const [auditId,setAuditId]=useState(row.id);
  const categories=useAdminResource("categories?limit=100&sort=name");
  const notify=useFeedback();
  const category=categories.data?.find(item=>item.id===row.categoryId);
  const editable=!["ARCHIVED","REMOVED"].includes(row.status);
  const nextVersion=(row.versions[0]?.version??0)+1;

  function saved(message) {setDialog(null); reload(); notify(message);}

  return <>
    <PageHeader title={row.name} description={row.description}><ActionLink href="/admin/templates">Kembali ke Template</ActionLink></PageHeader>
    <Panel title="Informasi Template" actions={editable&&<Button onClick={()=>setDialog("info")}>Edit informasi</Button>}>
      <KeyValues items={[["Slug",row.slug],["Kategori",category?.name??"—"],["Status",row.status],["Diperbarui",formatDate(row.updatedAt)]]}/>
      <TemplateActions row={row} onSuccess={reload} details/>
    </Panel>
    <Panel title="Versi" actions={editable&&<Button variant="primary" onClick={()=>setDialog("version")}>Buat versi baru</Button>}>
      {row.versions.length ? <DataTable rows={row.versions} columns={[
        {label:"Versi",render:version=>"v"+version.version},
        {label:"Status",render:version=><Badge tone={version.status==="PUBLISHED"?"green":"gray"}>{version.status}</Badge>},
        {label:"Catatan",render:version=>version.releaseNotes??"—"},
        {label:"Terbit",render:version=>formatDate(version.publishedAt)},
        {label:"Aksi",render:version=><div className="ta-live-controls">
          {editable&&editableVersion(version)&&<ActionLink href={wizardHref(row.id,version.id)}>Lanjutkan draft</ActionLink>}
          <Button onClick={()=>setInspect(version)}>Inspeksi</Button>
          {["READY","PUBLISHED","RETIRED"].includes(version.status)&&<Button onClick={()=>setPreview(version)}>Pratinjau</Button>}
          {editable&&version.status==="READY"&&<Button variant="primary" onClick={()=>setPublishing(version)}>Terbitkan</Button>}
        </div>},
      ]}/> : <Empty title="Belum ada versi"/>}
    </Panel>
    <TemplatePhotoFolder template={row} reload={reload}/>
    <Panel title="Paket" actions={editable&&<Button onClick={()=>setDialog("bundles")}>Tetapkan paket</Button>}>
      {row.bundles.some(item=>item.isActive) ? <DataTable rows={row.bundles.filter(item=>item.isActive)} columns={[
        {label:"Paket",render:item=>item.name},
        {label:"Harga",render:item=>formatMoney(item.priceOverride??item.price)},
        {label:"Status",render:item=>item.bundleActive?"Aktif":"Nonaktif"},
      ]}/> : <Empty title="Belum ada paket terpasang"/>}
    </Panel>
    <Panel title="Penggunaan"><p className="ta-muted">Statistik pembelian dan undangan akan tersedia setelah modul transaksi terhubung.</p></Panel>
    <Panel title="Log Audit" actions={<label className="ta-field"><span>Resource</span><select value={auditId} onChange={event=>setAuditId(event.target.value)}>
      <option value={row.id}>Template</option>
      {row.versions.map(version=><option key={version.id} value={version.id}>Versi {version.version}</option>)}
    </select></label>}><AuditEntries key={auditId} resourceId={auditId}/></Panel>

    {dialog==="info"&&<Modal open onChange={open=>{if(!open)setDialog(null);}} title="Edit Informasi">
      <ResourceState resource={categories}><MetadataForm row={row} categories={categories.data} cancel={()=>setDialog(null)} submit={async body=>{
        await adminRequest("templates/"+row.id,{method:"PATCH",body}); saved("Informasi template disimpan.");
      }}/></ResourceState>
    </Modal>}
    {dialog==="version"&&<Modal open onChange={open=>{if(!open)setDialog(null);}} title={"Buat Draft Versi "+nextVersion}>
      <ManagedForm fields={[
        field("base","Salin aset dari","select",{choices:[["","Mulai dengan paket kosong"],...row.versions.filter(version=>["READY","PUBLISHED","RETIRED"].includes(version.status)).map(version=>[version.id,"Versi "+version.version])]}),
        field("notes","Catatan rilis","textarea",{wide:true}),
      ]} schema={z.object({base:z.union([z.literal(""),z.uuid()]),notes:inputDescription})} defaults={{base:"",notes:""}}
        cancel={()=>setDialog(null)} submit={async values=>{
          const {data}=await adminRequest("templates/"+row.id+"/versions",{method:"POST",body:{
            version:nextVersion,baseVersionId:values.base||undefined,releaseNotes:values.notes||undefined,
          }});
          notify("Draft versi dibuat.");
          window.location.assign(wizardHref(row.id,data.id));
        }}/>
      <p className="ta-muted">Pilih paket kosong untuk mengunggah aset dan manifest baru.</p>
    </Modal>}
    {dialog==="bundles"&&<BundleForm row={row} close={()=>setDialog(null)} save={async bundles=>{
      await adminRequest("templates/"+row.id+"/bundles",{method:"PUT",body:{bundles}}); saved("Paket template disimpan.");
    }}/>}
    {preview&&<Modal open onChange={open=>{if(!open)setPreview(null);}} title={"Pratinjau Versi "+preview.version}><VersionPreview version={preview}/></Modal>}
    {inspect&&<Modal open drawer onChange={open=>{if(!open)setInspect(null);}} title={"Inspeksi Versi "+inspect.version}><VersionInspector version={inspect}/></Modal>}
    {publishing&&<PublishVersion template={row} version={publishing} close={()=>setPublishing(null)} reload={reload}/>}
  </>;
}

export function LiveTemplateDetail({ id }) {
  const valid=z.uuid().safeParse(id).success;
  const resource=useAdminResource(valid?"templates/"+id:null);
  return <div className="ta-page">{valid ? <ResourceState resource={resource}>
    {resource.data&&<TemplateRecord row={resource.data} reload={resource.reload}/>}
  </ResourceState> : <Empty title="Template tidak ditemukan"><ActionLink href="/admin/templates">Kembali ke Template</ActionLink></Empty>}</div>;
}
