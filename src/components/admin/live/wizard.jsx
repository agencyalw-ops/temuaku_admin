"use client";
import { useEffect, useRef, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { z } from "zod";
import { Modal, useFeedback } from "../interactions";
import { ActionLink, Badge, Button, Empty, PageHeader, Panel } from "../ui";
import { adminRequest, useAdminResource } from "./request";
import { OperationError, ResourceState, fieldLabel, formatDate, uploadFile, useOperation } from "./common";
import { MetadataForm, editableVersion, wizardHref } from "./template-detail";
import { LivePreview } from "./preview";
import { ConfigStep, ImagesStep, SectionsStep } from "./wizard-assets";

const steps=["Informasi","Section","Gambar","Konfigurasi","Pratinjau","Terbitkan"];
const findingSteps={category:1,sections:2,images:3,css:4,manifest:4,package:4,bundles:4};
const stepFor=resource=>findingSteps[resource];

function Progress({ stage, change, allowed, busy }) {
  return <ol className="ta-stepper" data-count="6" aria-label="Tahapan membuat template">
    {steps.map((name,index)=><li key={name} aria-current={stage===index+1?"step":undefined}>
      <button type="button" disabled={busy||index+1>allowed} onClick={()=>change(index+1)}><span>{index+1}</span>{name}</button>
    </li>)}
  </ol>;
}

function NewDraft({ categories, advance }) {
  const key=useRef(null);
  const notify=useFeedback();
  return <Panel title="Informasi Template">
    <p className="ta-muted">Punya satu file HTML berisi markup dan CSS? Buat draft dulu, lalu impor filenya di tahap Section.</p>
    <ResourceState resource={categories}>
      {categories.data?.some(row=>row.isActive)?<MetadataForm categories={categories.data} submitLabel="Buat Draft dan Lanjut" submit={async input=>{
        const fieldKey=JSON.stringify(input);
        if(key.current?.input!==fieldKey) key.current={input:fieldKey,id:crypto.randomUUID()};
        const {data}=await adminRequest("templates",{method:"POST",body:{
          ...input,slug:input.slug||undefined,idempotencyKey:key.current.id,
        }});
        advance(data.template.id,data.version.id); notify("Draft template dibuat.");
      }}/>:<Empty title="Belum ada kategori aktif"><ActionLink href="/admin/categories">Kelola kategori</ActionLink></Empty>}
    </ResourceState>
  </Panel>;
}

const withFolder=(own,fromFolder,key)=>[...fromFolder,...own.filter(row=>!fromFolder.some(item=>item[key]===row[key]))];

function DraftEditor({ template, version, resource, categories, requested }) {
  const router=useRouter();
  const notify=useFeedback();
  const base="template-versions/"+version.id;
  const sections=useAdminResource(base+"/sections");
  const images=useAdminResource(base+"/images");
  const samples=useAdminResource(base+"/samples");
  // Photo library: the template's folder fills design slots and sample photos (and wins over the version's own copy).
  const folder=useAdminResource(template.photoFolderId?"photo-folders/"+template.photoFolderId:null);
  const folderPhotos=folder.data?.photos??[];
  const slotImages=withFolder(images.data??[],folderPhotos.filter(photo=>/^image_[1-3]$/.test(photo.role))
    .map(photo=>({slot:Number(photo.role.slice(6)),url:photo.url,fromFolder:true})),"slot");
  const sampleRows=withFolder(samples.data??[],folderPhotos.filter(photo=>!photo.role.startsWith("image_"))
    .map(photo=>({field:photo.role,url:photo.url,fromFolder:true})),"field");
  const uploadSession=useAdminResource(base+"/upload-session");
  const bundles=useAdminResource("bundles?limit=100&sort=name");
  const editor=useAdminResource(base+"/editor-state");
  const lastValidation=useAdminResource(version.status==="FAILED"
    ? "audit-logs?"+new URLSearchParams({resourceId:version.id,action:"VALIDATE_TEMPLATE_VERSION",limit:"1"}) : null);
  const freshSession=useRef(null);
  const manifestTimer=useRef(null);
  const pendingManifest=useRef(null);
  const [thumbnailDraft,setThumbnail]=useState(undefined);
  const [manifestDraft,setManifest]=useState(null);
  const [draftStatus,setDraftStatus]=useState(null);
  const [fileProgress,setFileProgress]=useState(null);
  const [validation,setValidation]=useState(null);
  const [confirmation,setConfirmation]=useState(null);
  const op=useOperation();
  const session=uploadSession.data;
  const committed=!!version.manifest;
  const finalized=session?.status==="FINALIZING";
  const storedThumbnail=editor.data?.thumbnailSlot??version.thumbnailSlot;
  const thumbnail=version.manifest?.images?.thumbnailSlot??(thumbnailDraft===undefined?storedThumbnail:thumbnailDraft);
  const manifestText=committed?null:manifestDraft??editor.data?.manifestText??null;
  const findings=validation?.findings??lastValidation.data?.[0]?.newValues?.findings??[];

  useEffect(()=>()=>{
    // Flush a pending manifest draft when leaving the wizard so a refresh restores it.
    window.clearTimeout(manifestTimer.current);
    if (pendingManifest.current!==null) {
      adminRequest(base+"/editor-state",{method:"PUT",body:{manifestText:pendingManifest.current}}).catch(()=>{});
    }
  },[base]);

  async function saveEditor(patch) {
    setDraftStatus({saving:true});
    try {
      await adminRequest(base+"/editor-state",{method:"PUT",body:patch});
      setDraftStatus({saved:new Date().toISOString()});
    } catch (error) { setDraftStatus({error:error.message}); }
  }

  function chooseThumbnail(slot) {
    setThumbnail(slot);
    saveEditor({thumbnailSlot:slot});
  }

  function editManifest(text) {
    setManifest(text);
    window.clearTimeout(manifestTimer.current);
    if (text.length>60000) {
      pendingManifest.current=null;
      setDraftStatus({error:"Manifest melebihi 60.000 karakter sehingga draf belum disimpan ke server."});
      return;
    }
    pendingManifest.current=text;
    manifestTimer.current=window.setTimeout(()=>{
      pendingManifest.current=null;
      saveEditor({manifestText:text});
    },900);
  }
  const versionReady=validation ? validation.valid&&validation.version : version.status==="READY"&&version;
  const allow=versionReady?6:committed?5:4;
  const stage=Math.min(requested,allow);
  const editable=editableVersion(version)&&!["REMOVED","ARCHIVED"].includes(template.status);

  function reloadAssets() {
    resource.reload(); sections.reload(); images.reload(); samples.reload(); uploadSession.reload(); bundles.reload(); editor.reload();
  }

  function change(task) {
    return op.execute(async()=>{
      setValidation(null);
      try { await task(); }
      finally { reloadAssets(); }
    });
  }

  function advance(step) {
    op.clear();
    router.replace(wizardHref(template.id,version.id,step),{scroll:false});
  }

  async function ensureSession() {
    if (session?.status==="OPEN"&&!session.expired) return session.id;
    if (freshSession.current?.id && session?.id!==freshSession.current.id) return freshSession.current.id;
    const key=(!freshSession.current?.id&&freshSession.current?.key)||crypto.randomUUID();
    freshSession.current={key};
    const {data}=await adminRequest(base+"/upload-session",{method:"POST",body:{idempotencyKey:key}});
    freshSession.current={key,id:data.id};
    return data.id;
  }

  function upload(file,fileOptions,label) {
    return change(async()=>{
      setFileProgress({label,kind:fileOptions.kind,sectionKey:fileOptions.sectionKey,slot:fileOptions.slot,field:fileOptions.field,percent:0});
      try {
        await uploadFile(version.id,await ensureSession(),file,{...fileOptions,replace:true},
          percent=>setFileProgress(current=>current&&{...current,percent}));
        notify(label+" diunggah ke Storage.");
      } finally { setFileProgress(null); }
    });
  }

  const context={op,session,fileLocked:committed||finalized,waitingSession:uploadSession.loading||!!uploadSession.error,
    change,ensureSession,upload,reloadAssets,progress:fileProgress,findings,manifestText,editManifest,versionId:version.id};
  if (!editable) return <Empty title="Versi hanya dapat dibaca"><ActionLink href={"/admin/templates/"+template.id}>Lihat versi template</ActionLink></Empty>;

  return <>
    <Progress stage={stage} change={advance} allowed={allow} busy={op.busy}/>
    {fileProgress&&<p className="ta-live-banner" role="status"><progress aria-label={"Upload "+fileProgress.label} value={fileProgress.percent} max={100}/>
      {" "}Mengunggah {fileProgress.label}… {fileProgress.percent}%</p>}
    {draftStatus&&<p className={draftStatus.error?"ta-live-error":"ta-muted"} role={draftStatus.error?"alert":"status"}>
      {draftStatus.saving?"Menyimpan draf ke server…":draftStatus.error?draftStatus.error:"Draf tersimpan di server · "+formatDate(draftStatus.saved)}
    </p>}
    {stage>=2&&session&&["OPEN","FINALIZING"].includes(session.status)&&<div className="ta-live-banner ta-live-controls">
      <Badge tone={session.expired?"amber":"green"}>{session.expired?"Sesi kedaluwarsa":session.status==="FINALIZING"?"Finalisasi tertunda":"Sesi upload aktif"}</Badge>
      <span>{formatDate(session.expiresAt)}</span><Button disabled={op.busy} onClick={()=>setConfirmation("cancel")}>Batalkan sesi</Button>
    </div>}
    {stage>=2&&stage<=4&&committed&&<p className="ta-live-banner">
      Paket aset versi ini sudah difinalisasi. Buat versi kosong baru untuk mengganti aset.
    </p>}
    <Panel title={steps[stage-1]} description={template.name+" · v"+version.version}>
      {stage!==4&&<OperationError error={op.error} onReload={reloadAssets}/>}
      {stage===1&&<ResourceState resource={categories}>
        <MetadataForm key={template.updatedAt} row={template} categories={categories.data} submitLabel="Simpan dan Lanjut" submit={async body=>{
          await adminRequest("templates/"+template.id,{method:"PATCH",body});
          setValidation(null);
          resource.reload(); advance(2);
        }}/>
      </ResourceState>}
      {stage===2&&<ResourceState resource={uploadSession}><ResourceState resource={sections}>
        <SectionsStep base={base} sections={sections.data??[]} context={context} next={()=>advance(3)}/>
      </ResourceState></ResourceState>}
      {stage===3&&<ResourceState resource={uploadSession}><ResourceState resource={images}><ResourceState resource={editor}>
        <ImagesStep base={base} images={slotImages} samples={sampleRows} manifest={version.manifest} thumbnail={thumbnail} select={chooseThumbnail} context={context} next={()=>advance(4)}/>
      </ResourceState></ResourceState></ResourceState>}
      {stage===4&&<ResourceState resource={uploadSession}><ResourceState resource={sections}><ResourceState resource={images}><ResourceState resource={bundles}><ResourceState resource={editor}>
        <ConfigStep template={template} version={version} sections={sections.data??[]} images={slotImages} thumbnail={thumbnail}
          context={context} base={base} bundles={bundles.data??[]} prepared={manifestText} editManifest={editManifest} next={()=>advance(5)}/>
      </ResourceState></ResourceState></ResourceState></ResourceState></ResourceState>}
      {stage===5&&<div className="ta-live-stack">
        <div className="ta-live-controls">
          <Button disabled={op.busy} onClick={()=>op.execute(async()=>{
            const {data}=await adminRequest(base+"/validate",{method:"POST",body:{}});
            setValidation(data);
            resource.reload();
            if(data.valid) notify("Validasi paket berhasil.");
          })}>{op.busy?"Memvalidasi…":"Jalankan Validasi"}</Button>
          {versionReady&&<Badge tone="green">Siap terbit</Badge>}
          {(validation?!validation.valid:version.status==="FAILED")&&<Badge tone="red">Validasi gagal</Badge>}
        </div>
        {!!findings.length&&<ul className="ta-live-list" role="status">{findings.map(({resource,item,code,message},index)=>
          <li key={code+"-"+index}><strong>{fieldLabel(resource)}{item&&" · "+item}</strong><p>{message}</p>
            {stepFor(resource)&&<Button onClick={()=>advance(stepFor(resource))}>Perbaiki di tahap {steps[stepFor(resource)-1]}</Button>}</li>)}</ul>}
        {versionReady&&<ResourceState resource={sections}><LivePreview versionId={version.id} sections={sections.data}/></ResourceState>}
        <div className="ta-form-actions"><Button variant="primary" disabled={!versionReady||op.busy} onClick={()=>advance(6)}>Lanjut ke Publikasi</Button></div>
      </div>}
      {stage===6&&<div className="ta-live-stack">
        <p>Terbitkan versi {version.version} agar tersedia di katalog. Undangan yang sudah dibeli tetap memakai versi yang dibeli.</p>
        <div><Button variant="primary" disabled={op.busy||!versionReady} onClick={()=>setConfirmation("publish")}>Terbitkan Template</Button></div>
      </div>}
    </Panel>
    {stage>1&&<div><Button disabled={op.busy} onClick={()=>advance(stage-1)}>Kembali</Button></div>}
    {confirmation&&<Modal open onChange={open=>{if(!open&&!op.busy)setConfirmation(null);}} title={confirmation==="publish"?"Terbitkan template?":"Batalkan sesi upload?"}>
      <p>{confirmation==="publish"?"Versi yang diterbitkan akan dikunci.":"File sementara dalam sesi ini akan dibersihkan."}</p>
      <OperationError error={op.error} onReload={()=>{setValidation(null);reloadAssets();setConfirmation(null);advance(5);}}/>
      <div className="ta-form-actions">
        <Button disabled={op.busy} onClick={()=>setConfirmation(null)}>Kembali</Button>
        <Button variant={confirmation==="publish"?"primary":"danger"} disabled={op.busy} onClick={()=>op.execute(async()=>{
          if (confirmation==="cancel") {
            await adminRequest(base+"/upload-session/"+session.id,{method:"DELETE"});
            freshSession.current=null;
            setConfirmation(null);setThumbnail(undefined);setDraftStatus(null);reloadAssets();
            notify("Sesi upload dibatalkan.");
            return;
          }
          const revision=versionReady.revision;
          await adminRequest(base+"/publish",{method:"POST",body:{
            expectedRevision:revision,idempotencyKey:"publish-"+version.id+"-"+revision.replace(/[^0-9]/g,""),
          }});
          setConfirmation(null);notify("Template berhasil diterbitkan.");
          router.replace("/admin/templates/"+template.id);
        })}>{op.busy?"Memproses…":confirmation==="publish"?"Terbitkan":"Batalkan sesi"}</Button>
      </div>
    </Modal>}
  </>;
}

export function LiveTemplateWizard() {
  const router=useRouter();
  const search=useSearchParams();
  const draft=search.get("draft");
  const parsed=z.uuid().safeParse(draft);
  const chosen=search.get("version");
  const requested=Math.min(6,Math.max(1,Number.parseInt(search.get("step")??"1",10)||1));
  const categories=useAdminResource("categories?limit=100&sort=name");
  const resource=useAdminResource(parsed.success?"templates/"+draft:null);
  const template=resource.data;
  const version=chosen?template?.versions.find(item=>item.id===chosen):template?.versions.find(editableVersion);
  return <div className="ta-page">
    <PageHeader title={draft?"Lanjutkan Draft":"Tambah Template"} description="Siapkan aset, validasi, dan terbitkan dari dashboard admin.">
      <ActionLink href={parsed.success?"/admin/templates/"+draft:"/admin/templates"}>Keluar dari Wizard</ActionLink>
    </PageHeader>
    {!draft?<><Progress stage={1} allowed={1} change={()=>{}}/><NewDraft categories={categories}
      advance={(id,versionId)=>router.replace(wizardHref(id,versionId,2),{scroll:false})}/></>
      : !parsed.success?<Empty title="Draft template tidak ditemukan"/>
      : <ResourceState resource={resource}>
        {version?<DraftEditor key={version.id} template={template} version={version} resource={resource} categories={categories} requested={requested}/>
          : <Empty title="Versi draft tidak tersedia"><ActionLink href={"/admin/templates/"+draft}>Lihat versi template</ActionLink></Empty>}
      </ResourceState>}
  </div>;
}
