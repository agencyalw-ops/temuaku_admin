"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
import Image from "next/image";
import { Grid2X2, LayoutList, Plus } from "lucide-react";
import { z } from "zod";
import { adminHref, options } from "@/lib/admin/config";
import { ManagedForm, field } from "../forms";
import { Modal, useFeedback } from "../interactions";
import { ActionLink, Badge, Button, Empty, PageHeader, Panel, Status } from "../ui";
import { adminRequest, listDefaults, listPath, useAdminResource } from "./request";
import {
  DataTable, Pager, ReasonDialog, ResourceState, formatDate, formatMoney, inputDecimal, inputDescription, inputInteger, inputSlug, inputText,
} from "./common";

export function TemplateThumb({ row }) {
  return <div className="ta-live-thumb">
    {row.thumbnailUrl ? <Image src={row.thumbnailUrl} alt={"Sampul "+row.name} fill unoptimized sizes="(max-width: 640px) 45vw, 240px" />
      : <span className="ta-muted">Belum ada thumbnail</span>}
  </div>;
}

export function useList(path, initial={}) {
  const [filters,set]=useState(()=>listDefaults(initial));
  function filter(patch){set(previous=>({...previous,...patch,page:1}));}
  return {filters,filter,page:page=>set(previous=>({...previous,page})),resource:useAdminResource(listPath(path,filters))};
}

export function SearchBar({ onSearch, children, placeholder="Cari" }) {
  return <form className="ta-live-controls" role="search" onSubmit={event=>{
    event.preventDefault();
    onSearch(String(new FormData(event.currentTarget).get("search")??"").trim());
  }}>
    <input aria-label={placeholder} name="search" placeholder={placeholder} maxLength={160}/>
    <Button type="submit">Cari</Button>{children}
  </form>;
}

export function usePublishedCount() {
  const published=useAdminResource("templates?status=PUBLISHED&limit=1");
  return published.meta?.total;
}

export function CollectionIncomplete({ total }) {
  if (total===undefined||total>=7) return null;
  return <div className="ta-live-banner" role="status"><Badge tone="amber">Konfigurasi admin belum lengkap</Badge>
    {" "}Baru {total} dari 7 template terbit. Terbitkan template lain sebelum menyimpan The Collection; koleksi parsial tidak akan dipublikasikan.
    {" "}<ActionLink href="/admin/templates">Kelola template</ActionLink></div>;
}

// max: 7 for The Collection, 3 for the mobile "Template Unggulan" (which also hides the seven-template banner).
export function CollectionPicker({ selected, change, exclude, max=7 }) {
  const list=useList("templates",{status:"PUBLISHED",limit:12});
  const published=usePublishedCount();
  function swap(at,direction) {
    const next=[...selected];
    [next[at],next[at+direction]]=[next[at+direction],next[at]];
    change(next);
  }
  return <div className="ta-live-stack">
    <p className="ta-muted">{selected.length}/{max} template dipilih</p>
    {!!selected.length&&<ol className="ta-live-list" aria-label="Urutan koleksi">
      {selected.map((row,index)=><li key={row.id} className="ta-live-controls">
        <strong>{index+1}. {row.name}</strong>
        <Button aria-label={"Naikkan "+row.name} disabled={!index} onClick={()=>swap(index,-1)}>↑</Button>
        <Button aria-label={"Turunkan "+row.name} disabled={index===selected.length-1} onClick={()=>swap(index,1)}>↓</Button>
        <Button onClick={()=>change(selected.filter(item=>item.id!==row.id))}>Lepas</Button>
      </li>)}
    </ol>}
    <SearchBar onSearch={search=>list.filter({search})} placeholder="Cari template terbit"/>
    <ResourceState resource={list.resource} empty="Belum ada template terbit">
      {!exclude&&max===7&&<CollectionIncomplete total={published}/>}
      <div className="ta-live-option-grid">{(list.resource.data??[]).filter(row=>row.id!==exclude).map(row=>{
        const picked=selected.some(item=>item.id===row.id);
        return <label className="ta-field ta-field-check" key={row.id}><span>{row.name}</span>
          <input type="checkbox" checked={picked} disabled={!picked&&selected.length>=max}
            onChange={event=>change(event.target.checked?[...selected,row]:selected.filter(item=>item.id!==row.id))}/>
        </label>;
      })}</div>
      <Pager meta={list.resource.meta} onPage={list.page}/>
    </ResourceState>
  </div>;
}

export function RetireTemplate({ row, mode, close, onSuccess }) {
  const collection=useAdminResource("collection");
  const active=collection.data?.templates?.some(item=>item.id===row.id);
  const [choice,setChoice]=useState(null);
  const checked=choice??(collection.data?.templates??[]).filter(item=>item.id!==row.id);
  const archive=mode==="archive";
  const notify=useFeedback();
  return <ReasonDialog close={close} title={(archive?"Arsipkan ":"Keluarkan dari katalog ")+row.name+"?"}
    action={archive?"Arsipkan":"Keluarkan"} confirm={async reason=>{
      if(!collection.data) throw new Error("Muat status koleksi dahulu.");
      if(active&&checked.length!==7) throw new Error("Pilih tujuh template terbit sebagai koleksi pengganti.");
      await adminRequest("templates/"+row.id+"/"+mode,{method:"POST",body:{reason,...(active&&{templateIds:checked.map(item=>item.id)})}});
      notify(archive?"Template diarsipkan.":"Template dikeluarkan dari katalog.");
      onSuccess();
      close();
    }}>
    <ResourceState resource={collection}>
      {active&&<><p className="ta-muted">Template ini sedang dipakai dalam The Collection. Susun tujuh template pengganti.</p>
        <CollectionPicker selected={checked} change={setChoice} exclude={row.id}/></>}
    </ResourceState>
  </ReasonDialog>;
}

// Permanent delete for drafts that never reached customers. The server re-checks the rules (never published, no
// order, invitation, or collection use) and removes the Storage files; published templates are archived or removed.
function DeleteTemplate({ row, close, onSuccess, details }) {
  const notify=useFeedback();
  const router=useRouter();
  return <ReasonDialog close={close} title={"Hapus permanen "+row.name+"?"} action="Hapus permanen" confirm={async reason=>{
    const {data}=await adminRequest("templates/"+row.id,{method:"DELETE",body:{reason}});
    notify(data?.storageFailures?"Template dihapus. Sebagian file Storage gagal dihapus dan akan tersisa sebagai file tak terpakai.":"Template dihapus permanen.");
    close();
    if (details) router.push(adminHref("templates"));
    else onSuccess();
  }}>
    <p className="ta-muted">Template draf ini beserta semua versinya, section, gambar, dan file di Storage akan dihapus. Tindakan ini tidak dapat dibatalkan.</p>
  </ReasonDialog>;
}

export function TemplateActions({ row, onSuccess, details = false }) {
  const [mode,setMode]=useState(null);
  return <><div className="ta-record-actions">
    {!details&&<ActionLink href={adminHref("templates",row.id)}>Detail</ActionLink>}
    {!["ARCHIVED","REMOVED"].includes(row.status)&&<Button onClick={()=>setMode("archive")}>Arsipkan</Button>}
    {row.status!=="REMOVED"&&<Button variant="danger" onClick={()=>setMode("remove")}>Keluarkan</Button>}
    {row.status==="DRAFT"&&<Button variant="danger" onClick={()=>setMode("delete")}>Hapus</Button>}
  </div>
  {mode==="delete"&&<DeleteTemplate row={row} details={details} close={()=>setMode(null)} onSuccess={onSuccess}/>}
  {(mode==="archive"||mode==="remove")&&<RetireTemplate row={row} mode={mode} close={()=>setMode(null)} onSuccess={onSuccess}/>}</>;
}

export function LiveTemplates() {
  const list=useList("templates");
  const categories=useAdminResource("categories?limit=100&sort=name");
  const [view,setView]=useState("grid");
  const rows=list.resource.data??[];
  const categoryNames=new Map((categories.data??[]).map(row=>[row.id,row.name]));
  return <div className="ta-page">
    <PageHeader title="Template" description="Kelola draft, versi, dan katalog template.">
      <ActionLink variant="primary" href="/admin/templates/create"><Plus size={16}/> Tambah Template</ActionLink>
    </PageHeader>
    <Panel title="Katalog Template">
      <div className="ta-live-stack">
        <SearchBar onSearch={search=>list.filter({search})} placeholder="Cari template">
          <select aria-label="Status template" value={list.filters.status??""} onChange={event=>list.filter({status:event.target.value})}>
            <option value="">Semua status</option>{options("templates").map(([key,label])=><option key={key} value={key.toUpperCase()}>{label}</option>)}
          </select>
          <select aria-label="Kategori" value={list.filters.categoryId??""} onChange={event=>list.filter({categoryId:event.target.value})}>
            <option value="">Semua kategori</option>{(categories.data??[]).map(row=><option key={row.id} value={row.id}>{row.name}</option>)}
          </select>
          <select aria-label="Urutan template" value={list.filters.sort??"newest"} onChange={event=>list.filter({sort:event.target.value})}>
            <option value="newest">Terbaru</option><option value="oldest">Terlama</option><option value="name">Nama</option>
          </select>
          <Button aria-label="Tampilkan grid" aria-pressed={view==="grid"} onClick={()=>setView("grid")}><Grid2X2 size={16}/></Button>
          <Button aria-label="Tampilkan tabel" aria-pressed={view==="table"} onClick={()=>setView("table")}><LayoutList size={16}/></Button>
        </SearchBar>
        <ResourceState resource={list.resource} empty="Belum ada template yang cocok">
          {view==="table"?<DataTable rows={rows} columns={[
            {label:"Template",render:row=><ActionLink variant="ghost" href={adminHref("templates",row.id)}>{row.name}</ActionLink>},
            {label:"Kategori",render:row=>categoryNames.get(row.categoryId)??"—"},
            {label:"Status",render:row=><Status resource="templates" status={row.status.toLowerCase()}/>},
            {label:"Diperbarui",render:row=>formatDate(row.updatedAt)},
            {label:"Aksi",render:row=><TemplateActions row={row} onSuccess={list.resource.reload}/>},
          ]}/>:<div className="ta-live-cards">{rows.map(row=><article key={row.id} className="ta-panel ta-live-template-card">
            <ActionLink href={adminHref("templates",row.id)} variant="ghost"><TemplateThumb row={row}/></ActionLink>
            <div className="ta-live-card-meta"><strong>{row.name}</strong><Status resource="templates" status={row.status.toLowerCase()}/></div>
            <TemplateActions row={row} onSuccess={list.resource.reload}/>
          </article>)}</div>}
          <Pager meta={list.resource.meta} onPage={list.page}/>
        </ResourceState>
      </div>
    </Panel>
  </div>;
}

const baseFields=[field("name","Nama"),field("slug","Slug"),field("description","Deskripsi","textarea",{wide:true})];
const categoryForm={
  fields:[...baseFields,field("sortOrder","Urutan","number"),field("isActive","Kategori aktif","check")],
  schema:z.object({name:inputText,slug:inputSlug,description:inputDescription,sortOrder:inputInteger,isActive:z.boolean()}),
  defaults:{name:"",slug:"",description:"",sortOrder:"0",isActive:true},
};
const bundleForm={
  fields:[...baseFields,field("price","Harga (IDR)"),field("durationDays","Durasi (hari)","number"),
    field("activationWindowDays","Batas aktivasi (hari)","number"),field("maxPhotos","Maksimal foto","number"),
    field("maxMusicSize","Batas musik (byte)"),field("extensionPrice","Harga perpanjangan (IDR)"),
    field("extensionEnabled","Izinkan perpanjangan","check"),field("isActive","Paket aktif","check")],
  schema:z.object({name:inputText,slug:inputSlug,description:inputDescription,price:inputDecimal,
    durationDays:inputInteger.pipe(z.number().positive()),activationWindowDays:inputInteger,maxPhotos:inputInteger,maxMusicSize:inputDecimal,
    extensionPrice:z.union([z.literal(""),inputDecimal]).transform(value=>value||null),
    extensionEnabled:z.boolean(),isActive:z.boolean()}),
  defaults:{name:"",slug:"",description:"",price:"",durationDays:"",activationWindowDays:"",maxPhotos:"",maxMusicSize:"",
    extensionPrice:"",extensionEnabled:false,isActive:true},
};

function formDefaults(model, row) {
  if (!row) return model.defaults;
  const entries=Object.entries(model.defaults).map(([key,defaultValue])=>{
    const value=row[key]??defaultValue;
    return [key,typeof defaultValue==="string"?String(value):value];
  });
  return Object.fromEntries(entries);
}

export function LiveProducts({ kind, startCreate=false }) {
  const categories=kind==="categories";
  const title=categories?"Kategori":"Paket & Harga";
  const singular=categories?"Kategori":"Paket";
  const model=categories?categoryForm:bundleForm;
  const list=useList(kind,categories?{sort:"name"}:{});
  const [editing,setEditing]=useState(startCreate?{}:null);
  const [removing,setRemoving]=useState(null);
  const notify=useFeedback();
  const columns=[
    {label:"Nama",render:row=><strong>{row.name}</strong>},
    {label:"Slug",render:row=>row.slug},
    {label:categories?"Urutan":"Harga",render:row=>categories?row.sortOrder:formatMoney(row.price)},
    {label:"Status",render:row=><Badge tone={row.isActive?"green":"gray"}>{row.isActive?"Aktif":"Nonaktif"}</Badge>},
    {label:"Aksi",render:row=><div className="ta-record-actions">
      <Button aria-label={"Edit "+row.name} onClick={()=>setEditing(row)}>Edit</Button>
      <Button variant="danger" aria-label={"Hapus "+row.name} onClick={()=>setRemoving(row)}>Hapus</Button>
    </div>},
  ];
  const sorts=categories?[["name","Urutan tampilan"],["newest","Terbaru"],["oldest","Terlama"]]:[["newest","Terbaru"],["oldest","Terlama"],["name","Nama"]];
  return <div className="ta-page">
    <PageHeader title={title}><Button variant="primary" onClick={()=>setEditing({})}><Plus size={16}/>Tambah {singular}</Button></PageHeader>
    <Panel title={"Daftar "+singular}>
      <div className="ta-live-stack">
        <SearchBar onSearch={search=>list.filter({search})} placeholder={"Cari "+singular.toLowerCase()}>
          {categories&&<select aria-label="Status kategori" value={list.filters.active??""} onChange={event=>list.filter({active:event.target.value})}>
            <option value="">Semua status</option><option value="true">Aktif</option><option value="false">Nonaktif</option>
          </select>}
          <select aria-label={"Urutan "+singular.toLowerCase()} value={list.filters.sort??"newest"} onChange={event=>list.filter({sort:event.target.value})}>
            {sorts.map(([value,label])=><option key={value} value={value}>{label}</option>)}
          </select>
        </SearchBar>
        <ResourceState resource={list.resource} empty={"Belum ada "+singular.toLowerCase()}>
          <DataTable columns={columns} rows={list.resource.data??[]}/>
          <Pager meta={list.resource.meta} onPage={list.page}/>
        </ResourceState>
      </div>
    </Panel>
    {!!editing&&<Modal open={true} onChange={open=>{if(!open)setEditing(null);}} title={(editing.id?"Edit ":"Tambah ")+singular}>
      <ManagedForm fields={model.fields} schema={model.schema} defaults={formDefaults(model,editing.id?editing:null)}
        cancel={()=>setEditing(null)} submit={async input=>{
          await adminRequest(kind+(editing.id?"/"+editing.id:""),{method:editing.id?"PATCH":"POST",body:input});
          notify(singular+" disimpan.");
          list.resource.reload();
          setEditing(null);
        }}/>
    </Modal>}
    {removing&&<ReasonDialog title={"Hapus "+singular.toLowerCase()+" "+removing.name+"?"} action={"Hapus "+singular} close={()=>setRemoving(null)}
      confirm={async reason=>{
        await adminRequest(kind+"/"+removing.id,{method:"DELETE",body:{reason}});
        notify(singular+" dihapus.");
        setRemoving(null);
        list.resource.reload();
      }}>
      <p>{categories
        ? "Kategori hanya dapat dihapus bila tidak dipakai template mana pun. Jika masih dipakai, pindahkan template atau nonaktifkan kategori."
        : "Paket hanya dapat dihapus bila belum pernah dipasang pada template. Paket yang sudah dipakai cukup dinonaktifkan agar harga dan riwayatnya tetap terjaga."}</p>
    </ReasonDialog>}
  </div>;
}

export function NoCoverflowData({ count=0 }) {
  return <Empty title="Pratinjau coverflow menunggu 7 template"><p>Terpilih {count}/7. Coverflow selalu menampilkan tepat tujuh slide; koleksi publik tidak berubah sampai tujuh template terbit disimpan.</p></Empty>;
}
