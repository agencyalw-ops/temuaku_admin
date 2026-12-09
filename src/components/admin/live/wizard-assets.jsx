"use client";
import Image from "next/image";
import { useRef, useState } from "react";
import { z } from "zod";
import { templateManifest, parseManifest } from "@/lib/server/templates/engine/manifest.mjs";
import { FileUpload, ManagedForm, field } from "../forms";
import { Modal, useFeedback } from "../interactions";
import { ActionLink, Badge, Button, Empty } from "../ui";
import { adminRequest } from "./request";
import { OperationError, inputSlug, inputText, uploadFile } from "./common";
import { ImportPanel, useImportedSlots } from "./wizard-import";

const types=["COVER","COUPLE","EVENT","COUNTDOWN","GALLERY","LOCATION","STORY","CLOSING","CUSTOM"];
const slots=[1,2,3];
const uploaded=(session,kind,predicate=()=>true)=>session?.objects?.find(item=>item.kind===kind&&item.uploaded&&predicate(item));

function Findings({ items }) {
  if (!items.length) return null;
  return <ul className="ta-live-findings" role="alert">{items.map((item,index)=><li key={item.code+"-"+index}>{item.message}</li>)}</ul>;
}

function FileProgress({ progress, label }) {
  if (!progress) return null;
  return <div className="ta-live-controls" role="status"><progress aria-label={"Upload "+label} value={progress.percent} max={100}/>
    <span className="ta-muted">{progress.percent}%</span></div>;
}

const findingsFor=(context,resources,item)=>context.findings.filter(entry=>resources.includes(entry.resource)&&(item===undefined||entry.item===item));

// Manifest being edited: the saved draft text, else the committed manifest. Unparsable drafts count as empty.
function draftManifest(text,committed) {
  if (committed) return committed;
  try { const value=JSON.parse(text??"{}"); return value&&typeof value==="object"&&!Array.isArray(value)?value:{}; } catch { return {}; }
}

function slotLabel(manifest,slot) {
  const label=Array.isArray(manifest?.images?.slots)?manifest.images.slots.find(item=>item?.slot===slot)?.label:undefined;
  return typeof label==="string"&&label.trim()?label.trim().slice(0,80):undefined;
}

export function assetImage(slotsOnServer,session,slot) {
  return slotsOnServer.find(row=>row.slot===slot)??uploaded(session,"image",item=>item.slot===slot);
}

export function SectionsStep({ base, sections, context, next }) {
  const [editing,setEditing]=useState(null);
  const [removal,setRemoval]=useState(null);
  const dragging=useRef(null);

  function order(from,to) {
    if (from===null||to<0||to>=sections.length||from===to||context.fileLocked) return;
    const ids=sections.map(section=>section.id);
    const [id]=ids.splice(from,1);
    ids.splice(to,0,id);
    context.change(()=>adminRequest(base+"/sections/reorder",{method:"PUT",body:{sectionIds:ids}}));
  }

  return <div className="ta-live-stack">
    <Findings items={context.findings.filter(entry=>entry.resource==="sections"&&!entry.item)}/>
    <ImportPanel base={base} versionId={context.versionId} sections={sections} context={context} next={next}/>
    {!context.fileLocked&&<div className="ta-live-controls"><Button onClick={()=>setEditing({})} disabled={context.op.busy}>Tambah section</Button>
      <span className="ta-muted">atau susun section satu per satu.</span></div>}
    {!sections.length&&<Empty title="Belum ada section"/>}
    <ol className="ta-live-list">
      {sections.map((row,index)=>{
        const ready=!!row.checksum||!!uploaded(context.session,"section",item=>item.sectionKey===row.sectionKey);
        const rowFindings=findingsFor(context,["sections"],row.sectionKey);
        const progress=context.progress?.kind==="section"&&context.progress.sectionKey===row.sectionKey?context.progress:null;
        return <li key={row.id} className="ta-wizard-section"
          draggable={!context.fileLocked&&!context.op.busy} onDragStart={event=>{
            dragging.current=index; event.dataTransfer.setData("text/plain",row.sectionKey);
          }} onDragEnd={()=>{dragging.current=null;}} onDragOver={event=>{if(dragging.current!==null)event.preventDefault();}}
          onDrop={event=>{event.preventDefault();order(dragging.current,index);dragging.current=null;}}>
          <div className="ta-live-controls">
            <strong>{index+1}. {row.name}</strong><Badge>{row.sectionType}</Badge>
            <Badge tone={ready?"green":row.isEnabled?"amber":"gray"}>{ready?"HTML terunggah":row.isEnabled?"HTML diperlukan":"Nonaktif"}</Badge>
            {row.isRequired&&<Badge>Wajib</Badge>}
            {!!rowFindings.length&&<Badge tone="red">Perlu perbaikan</Badge>}
          </div>
          <FileProgress progress={progress} label={row.name}/>
          <Findings items={rowFindings}/>
          {!context.fileLocked&&<>
            <div className="ta-live-controls">
              <Button disabled={context.op.busy||index===0} aria-label={"Naikkan "+row.name} onClick={()=>order(index,index-1)}>↑</Button>
              <Button disabled={context.op.busy||index===sections.length-1} aria-label={"Turunkan "+row.name} onClick={()=>order(index,index+1)}>↓</Button>
              <Button disabled={context.op.busy} onClick={()=>setEditing(row)}>Edit</Button>
              <Button disabled={context.op.busy||row.isRequired} onClick={()=>setRemoval(row)}>Hapus</Button>
            </div>
            <FileUpload label={ready?"Ganti HTML "+row.name:"Upload HTML "+row.name} accept=".html,text/html" disabled={context.op.busy||context.waitingSession}
              onChange={([file])=>context.upload(file,{kind:"section",sectionKey:row.sectionKey,mimeType:"text/html"},row.name)}/>
          </>}
        </li>;
      })}
    </ol>
    <div className="ta-form-actions"><Button variant="primary" disabled={!sections.some(row=>row.isEnabled)||context.op.busy} onClick={next}>Lanjut ke Gambar</Button></div>
    {editing&&<Modal open onChange={open=>{if(!open)setEditing(null);}} title={editing.id?"Edit Section":"Tambah Section"}>
      <ManagedForm fields={[
        ...(!editing.id?[field("sectionKey","Kunci section")]:[]),field("name","Nama"),field("type","Jenis","select",{choices:types.map(type=>[type,type])}),
        field("required","Wajib","check"),field("enabled","Aktif","check"),
      ]} schema={z.object({
        ...(!editing.id?{sectionKey:inputSlug}:{}),name:inputText,type:z.enum(types),required:z.boolean(),enabled:z.boolean(),
      }).refine(values=>!values.required||values.enabled,{path:["enabled"],message:"Aktifkan section yang wajib."})} defaults={{
        sectionKey:editing.sectionKey??"",name:editing.name??"",type:editing.sectionType??"CUSTOM",required:editing.isRequired??false,enabled:editing.isEnabled??true,
      }} cancel={()=>setEditing(null)} submit={async body=>{
        await adminRequest(base+"/sections"+(editing.id?"/"+editing.id:""),{method:editing.id?"PATCH":"POST",body});
        context.reloadAssets(); setEditing(null);
      }}/>
    </Modal>}
    {removal&&<Modal open onChange={open=>{if(!open&&!context.op.busy)setRemoval(null);}} title={"Hapus section "+removal.name+"?"}>
      <p>Section akan dihapus dari draft dan urutan template.</p>
      <OperationError error={context.op.error}/>
      <div className="ta-form-actions"><Button disabled={context.op.busy} onClick={()=>setRemoval(null)}>Batal</Button>
        <Button variant="danger" disabled={context.op.busy} onClick={()=>context.change(async()=>{
          await adminRequest(base+"/sections/"+removal.id,{method:"DELETE"}); setRemoval(null);
        })}>Hapus Section</Button></div>
    </Modal>}
  </div>;
}

function mimeFor(file) {
  const extensions={png:"image/png",webp:"image/webp",jpg:"image/jpeg",jpeg:"image/jpeg"};
  return extensions[file.name.split(".").at(-1).toLowerCase()]??file.type;
}

function SampleCard({ field, sample, base, context }) {
  const source=sample?.url??sample?.previewUrl;
  return <article className="ta-wizard-section">
    <div className="ta-live-controls"><strong>{field.label??field.key}</strong><Badge>Opsional</Badge>
      <Badge tone={sample?"green":"gray"}>{sample?"Terisi":"Kosong"}</Badge>{sample?.fromFolder&&<Badge tone="teal">Folder foto dasar</Badge>}</div>
    <FileProgress progress={context.progress?.kind==="sample"&&context.progress.field===field.key?context.progress:null} label={field.label??field.key}/>
    <div className="ta-live-thumb">
      {source?<Image src={source} alt={"Contoh "+(field.label??field.key)} fill unoptimized sizes="256px"/>
        :<span className="ta-muted">{sample?"Pratinjau tidak tersedia":"Belum ada foto contoh"}</span>}
    </div>
    <div className="ta-live-controls"><code>{"{{"+field.key+"}}"}</code></div>
    {sample?.fromFolder&&<p className="ta-muted">Diisi folder foto dasar template. Ganti fotonya di menu Foto Dasar.</p>}
    {!context.fileLocked&&!sample?.fromFolder&&<>
      <FileUpload label={(sample?"Ganti":"Upload")+" foto contoh"} accept="image/png,image/jpeg,image/webp"
        disabled={context.op.busy||context.waitingSession}
        onChange={([file])=>context.upload(file,{kind:"sample",field:field.key,mimeType:mimeFor(file)},field.label??field.key)}/>
      {sample&&<Button disabled={context.op.busy} onClick={()=>context.change(async()=>{
        await adminRequest(base+"/samples/"+field.key,{method:"DELETE"});
      })}>Hapus foto contoh</Button>}
    </>}
  </article>;
}

export function ImagesStep({ images, samples, manifest, thumbnail, select, base, context, next }) {
  const notify=useFeedback();
  const imported=useImportedSlots(context.versionId);
  const draft=draftManifest(context.manifestText,manifest);
  // Name of each design slot: from the last import ("Foto cover"), else from the manifest draft.
  const nameOf=slot=>imported?.slots?.find(item=>item.slot===slot)?.label??slotLabel(draft,slot)??"Gambar "+slot;
  const needed=(imported?.slots??[]).filter(item=>!assetImage(images,context.session,item.slot));
  // A template imported from one HTML file shows only the slots its markup uses ({{image_N}}), plus any slot that
  // already holds an image so nothing uploaded disappears. Without import data (manual upload) all slots stay open.
  const used=new Set((imported?.slots??[]).map(item=>item.slot));
  const visible=used.size?slots.filter(slot=>used.has(slot)||assetImage(images,context.session,slot)):slots;
  // Customer photo fields of the template ({{groom_photo}}): the buyer uploads them; here an optional sample photo
  // fills them in the admin preview, the catalog demo and the catalog card screenshot.
  const photoFields=(Array.isArray(draft.fields)?draft.fields:[]).filter(field=>field?.type==="image"&&typeof field.key==="string");
  const sampleFor=key=>samples.find(row=>row.field===key)??uploaded(context.session,"sample",item=>item.field===key);
  return <div className="ta-live-stack">
    <Findings items={findingsFor(context,["images"])}/>
    {!!imported?.slots?.length&&<p className={needed.length?"ta-live-banner":"ta-muted"} role="status">
      {needed.length?"HTML hasil impor "+imported.file+" memakai "+needed.map(item=>nameOf(item.slot)+" (slot "+item.slot+")").join(", ")+
        ". Upload gambarnya agar template dapat divalidasi dan dipratinjau."
        :"Semua gambar desain yang dipakai HTML hasil impor sudah terisi."}
    </p>}
    <fieldset className="ta-live-fieldset"><legend>Gambar desain · pilih thumbnail katalog</legend>
      <div className="ta-live-cards">
        {visible.map(slot=>{
          const image=assetImage(images,context.session,slot);
          const source=image?.url??image?.previewUrl;
          const placeholder="{{image_"+slot+"}}";
          const name=nameOf(slot);
          return <article key={slot} className="ta-wizard-section">
            <div className="ta-live-controls"><strong>{name}</strong><Badge>Slot {slot}</Badge><Badge tone={image?"green":"gray"}>{image?"Terisi":"Kosong"}</Badge>
              {imported?.slots?.some(item=>item.slot===slot)&&<Badge tone={image?"teal":"amber"}>Dipakai HTML</Badge>}
              {thumbnail===slot&&<Badge tone="teal">Thumbnail</Badge>}{image?.fromFolder&&<Badge tone="teal">Folder foto dasar</Badge>}</div>
            <FileProgress progress={context.progress?.kind==="image"&&context.progress.slot===slot?context.progress:null} label={name}/>
            <div className="ta-live-thumb">
              {source?<Image src={source} alt={name} fill unoptimized sizes="256px"/>:<span className="ta-muted">{image?"Pratinjau tidak tersedia":"Belum ada gambar"}</span>}
            </div>
            <div className="ta-live-controls"><code>{placeholder}</code><Button onClick={async()=>{
              try { await navigator.clipboard.writeText(placeholder); notify("Placeholder disalin."); }
              catch { notify("Clipboard tidak tersedia. Salin placeholder secara manual.",false); }
            }}>Salin</Button></div>
            <label className="ta-field ta-field-check"><span>Thumbnail</span><input name="thumbnail" type="radio" checked={thumbnail===slot}
              disabled={!image||context.fileLocked||context.op.busy} onChange={()=>select(slot)}/></label>
            {image?.fromFolder&&<p className="ta-muted">Diisi folder foto dasar template. Ganti fotonya di menu Foto Dasar.</p>}
            {!context.fileLocked&&!image?.fromFolder&&<>
              <FileUpload label={(image?"Ganti ":"Upload ")+name.charAt(0).toLowerCase()+name.slice(1)} accept="image/png,image/jpeg,image/webp"
                disabled={context.op.busy||context.waitingSession} onChange={([file])=>context.upload(file,{kind:"image",slot,mimeType:mimeFor(file)},name)}/>
              {image&&<Button disabled={context.op.busy} onClick={()=>context.change(async()=>{
                await adminRequest(base+"/images/"+slot,{method:"DELETE"});
                if(thumbnail===slot) select(null);
              })}>Hapus gambar</Button>}
            </>}
          </article>;
        })}
      </div>
    </fieldset>
    {!!photoFields.length&&<fieldset className="ta-live-fieldset"><legend>Foto pembeli · contoh opsional</legend>
      <p className="ta-muted">Foto ini diupload sendiri oleh pembeli undangan. Foto contoh di sini opsional dan hanya tampil di pratinjau
        admin, demo katalog, dan gambar kartu katalog. Tanpa foto contoh, tempat foto disembunyikan di pratinjau.</p>
      <div className="ta-live-cards">
        {photoFields.map(field=><SampleCard key={field.key} field={field} sample={sampleFor(field.key)} base={base} context={context}/>)}
      </div>
    </fieldset>}
    <div className="ta-form-actions"><Button variant="primary" disabled={context.op.busy||!assetImage(images,context.session,thumbnail)} onClick={next}>Lanjut ke Konfigurasi</Button></div>
  </div>;
}

const htmlInManifest="Isi manifest berupa HTML, bukan JSON. Untuk file HTML+CSS, pakai \"Impor dari 1 file HTML\" di tahap Section; manifest akan dibuat otomatis.";

function makeManifest(custom,{template,version,sections,images,thumbnail,session}) {
  return {
    ...custom,schemaVersion:2,name:template.name,version:String(version.version),stylesheet:"style.css",
    fields:custom.fields??[
      {key:"groom_name",type:"text",label:"Nama mempelai pria",required:true},
      {key:"bride_name",type:"text",label:"Nama mempelai wanita",required:true},
      {key:"event_date",type:"datetime",label:"Tanggal acara",required:true},
    ],
    components:custom.components??[],
    sections:sections.map(row=>({key:row.sectionKey,file:"sections/"+row.sectionKey+".html",order:row.sortOrder,required:row.isRequired,enabled:row.isEnabled})),
    images:{maxSlots:3,thumbnailSlot:thumbnail,slots:slots.filter(slot=>assetImage(images,session,slot)).map(slot=>{
      const label=slotLabel(custom,slot);
      return {slot,key:"image_"+slot,filename:"image-0"+slot+".webp",...(label?{label}:{})};
    })},
  };
}

export function ConfigStep({ template, version, sections, images, thumbnail, context, base, bundles, next, prepared, editManifest }) {
  const [selected,setSelected]=useState(null);
  const selectedIds=selected??template.bundles.filter(item=>item.isActive&&item.bundleActive).map(item=>item.bundleId);
  const [manifestIssue,setManifestIssue]=useState("");
  const [fontName,setFontName]=useState("");
  const fontKey=inputSlug.safeParse(fontName);
  const saved=version.manifest;
  const cssReady=version.hasCss||!!uploaded(context.session,"css");
  const pending=context.op.busy||context.waitingSession;
  const packed=makeManifest({}, {template,version,sections,images,thumbnail,session:context.session});
  const text=prepared??JSON.stringify(saved??packed,null,2);
  const missing=sections.filter(row=>row.isEnabled&&!row.checksum&&!uploaded(context.session,"section",item=>item.sectionKey===row.sectionKey));

  function save() {
    const manifest=(()=>{
      if(saved||context.session?.status==="FINALIZING") return null;
      try {
        if (text.trimStart().startsWith("<")) throw new Error(htmlInManifest);
        const custom=JSON.parse(text);
        if (!custom||typeof custom!=="object"||Array.isArray(custom)) throw new Error("Manifest harus berupa objek JSON.");
        const merged=makeManifest(custom,{template,version,sections,images,thumbnail,session:context.session});
        const parsed=templateManifest.safeParse(merged);
        if (!parsed.success) throw new Error(parsed.error.issues.map(issue=>issue.path.join(".")+" · "+issue.message).join("\n"));
        const canonical=parseManifest(parsed.data);
        setManifestIssue("");
        return canonical;
      } catch(error) {setManifestIssue(error.message); return undefined;}
    })();
    if (manifest===undefined) return;

    context.change(async()=>{
      let sessionId=context.session?.status==="FINALIZING"?context.session.id:undefined;
      if (manifest) {
        sessionId=await context.ensureSession();
        await uploadFile(version.id,sessionId,new Blob([JSON.stringify(manifest)],{type:"application/json"}),
          {kind:"manifest",mimeType:"application/json",replace:true});
      }
      await adminRequest(base+"/config",{method:"PUT",body:{sessionId,thumbnailSlot:saved?.images?.thumbnailSlot??thumbnail,bundleIds:selectedIds}});
      next();
    });
  }

  return <div className="ta-live-stack">
    <Findings items={findingsFor(context,["css","manifest","package","bundles","category"])}/>
    {!context.fileLocked&&<>
      <FileProgress progress={["css","font"].includes(context.progress?.kind)?context.progress:null} label={context.progress?.label}/>
      <FileUpload label={cssReady?"Ganti CSS Global":"Upload CSS Global"} accept=".css,text/css" disabled={pending}
        onChange={([file])=>context.upload(file,{kind:"css",mimeType:"text/css"},"CSS global")}/>
      <div className="ta-live-controls"><label className="ta-field"><span>Nama font opsional</span><input value={fontName} onChange={event=>setFontName(event.target.value)} placeholder="mis. wedding-script"/></label>
        <FileUpload label="Upload Font WOFF2" accept=".woff2,font/woff2" disabled={pending||!fontKey.success}
          onChange={([file])=>context.upload(file,{kind:"font",name:fontKey.data,mimeType:"font/woff2"},"Font "+fontKey.data)}/></div>
      <FileUpload label="Impor manifest v2" accept=".json,application/json" disabled={pending}
        onChange={([file])=>file.text().then(content=>{
          if (/.html?$/i.test(file.name)||content.trimStart().startsWith("<")) { setManifestIssue(htmlInManifest); return; }
          setManifestIssue(""); editManifest(content);
        },()=>setManifestIssue("File manifest tidak dapat dibaca."))}/>
    </>}
    <label className="ta-field"><span>Manifest JSON v2</span>
      <textarea className="ta-live-json" rows={12} value={text} readOnly={context.fileLocked} onChange={event=>editManifest(event.target.value)}/>
      <small>Nama, urutan section, dan slot gambar disinkronkan saat penyimpanan. Edit fields dan components sesuai HTML. Draf manifest tersimpan otomatis di server.</small>
    </label>
    {manifestIssue&&<p className="ta-error-text ta-live-wrap" role="alert">{manifestIssue}</p>}
    <fieldset className="ta-live-fieldset"><legend>Paket aktif</legend>
      <div className="ta-live-option-grid">
        {bundles.filter(row=>row.isActive).map(row=><label className="ta-field ta-field-check" key={row.id}>
          <span>{row.name}</span><input type="checkbox" checked={selectedIds.includes(row.id)} disabled={pending}
            onChange={event=>setSelected(event.target.checked?[...selectedIds,row.id]:selectedIds.filter(id=>id!==row.id))}/>
        </label>)}
      </div>
      {!bundles.some(row=>row.isActive)&&<ActionLink href="/admin/bundles">Siapkan paket aktif</ActionLink>}
    </fieldset>
    {(!cssReady||missing.length>0)&&<p className="ta-muted">
      {!cssReady&&"Upload CSS global. "}{missing.length>0&&"Upload HTML untuk "+missing.map(row=>row.name).join(", ")+"."}
    </p>}
    {!thumbnail&&<p className="ta-muted">Pilih thumbnail di tahap Gambar.</p>}
    <OperationError error={context.op.error} onReload={context.reloadAssets}/>
    <div className="ta-form-actions"><Button variant="primary" disabled={pending||!cssReady||missing.length>0||!thumbnail||!selectedIds.length} onClick={save}>
      Simpan dan Lanjut
    </Button></div>
  </div>;
}
