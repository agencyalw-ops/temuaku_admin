"use client";
import { useMemo, useState, useSyncExternalStore } from "react";
import { FileUpload } from "../forms";
import { useFeedback } from "../interactions";
import { Badge, Button } from "../ui";
import { adminRequest } from "./request";
import { uploadFile } from "./common";
import { starterTemplateFilename, starterTemplateHtml } from "../../../lib/admin/starter-template.mjs";

export const importMaxBytes=1024*1024;
const storageKey=versionId=>"template-import:"+versionId;
const sample={groom_name:"Aditya",bride_name:"Anindya",mempelai:"Aditya & Anindya",event_date:"15 Januari 2027 10.00",
  event_location:"Jakarta",venue_name:"Gedung Serbaguna",event_date_iso:"2027-01-15T03:00:00.000Z"};
const escapeHtml=value=>String(value).replace(/[&<>"']/g,character=>({"&":"&amp;","<":"&lt;",">":"&gt;","\"":"&quot;","'":"&#39;"})[character]);

function placeholderImage(slot) {
  const svg=`<svg xmlns="http://www.w3.org/2000/svg" width="640" height="420"><rect width="100%" height="100%" fill="#e8e1d4"/>`+
    `<text x="50%" y="50%" font-family="sans-serif" font-size="32" fill="#6b5f4b" text-anchor="middle" dominant-baseline="middle">Gambar slot ${slot}</text></svg>`;
  return "data:image/svg+xml,"+encodeURIComponent(svg);
}

// Quick look at the converted pieces before anything is stored. The pieces already passed the server validator;
// the frame still runs without scripts, without same-origin access, and with a CSP that only allows inline CSS.
function quickPreview(result) {
  const labels=new Map(result.fields.map(field=>[field.key,field.label]));
  const body=result.sections.map(section=>section.html).join("\n")
    .replace(/src="\{\{image_([1-3])\}\}"/g,(_,slot)=>"src=\""+placeholderImage(slot)+"\"")
    .replace(/src="\{\{[a-z][a-z0-9_]*\}\}"/g,"src=\""+placeholderImage("foto")+"\"")
    .replace(/href="\{\{maps_url\}\}"/g,"href=\"#\"")
    .replace(/\{\{\s*([a-z][a-z0-9_]*)\s*\}\}/g,(_,key)=>escapeHtml(sample[key]??labels.get(key)??key));
  const csp="default-src 'none'; style-src 'unsafe-inline'; img-src data:; base-uri 'none'; form-action 'none'";
  return `<!doctype html><html lang="id"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">`+
    `<meta http-equiv="Content-Security-Policy" content="${csp}"><style>${result.css}</style></head><body>${body}</body></html>`;
}

function subscribe(callback) {
  window.addEventListener("storage",callback);
  window.addEventListener("template-import",callback);
  return ()=>{window.removeEventListener("storage",callback);window.removeEventListener("template-import",callback);};
}

function remember(versionId,value) {
  try {
    if (value) window.localStorage.setItem(storageKey(versionId),JSON.stringify(value));
    else { window.localStorage.removeItem(storageKey(versionId)); window.sessionStorage.removeItem(storageKey(versionId)); }
  } catch { /* Private mode: the summary is only a hint for the image step. */ }
  window.dispatchEvent(new Event("template-import"));
}

// Image slots the last imported HTML points to, so the image step shows only those slots and which uploads are still
// needed. Kept in localStorage per version so reopening the draft later in this browser keeps the same view.
export function useImportedSlots(versionId) {
  const text=useSyncExternalStore(subscribe,()=>{
    // sessionStorage: imports made before the summary moved to localStorage.
    try { return window.localStorage.getItem(storageKey(versionId))??window.sessionStorage.getItem(storageKey(versionId)); } catch { return null; }
  },()=>null);
  return useMemo(()=>{
    try { return text?JSON.parse(text):null; } catch { return null; }
  },[text]);
}

export function forgetImport(versionId) {
  remember(versionId,null);
}

function mergeManifest(current,result) {
  let draft={};
  try {
    const parsed=JSON.parse(current??"{}");
    if (parsed&&typeof parsed==="object"&&!Array.isArray(parsed)) draft=parsed;
  } catch { /* The stored draft was not JSON (for example an HTML file imported as manifest); start clean. */ }
  const fields=Array.isArray(draft.fields)?draft.fields.filter(field=>field&&typeof field.key==="string"):[];
  for (const field of result.fields) if (!fields.some(item=>item.key===field.key)) fields.push(field);
  const components=[...new Set([...(Array.isArray(draft.components)?draft.components:[]),...result.components])];
  // Slot names ("Foto cover") travel in the manifest so the image step and later versions keep them.
  const images={...(draft.images&&typeof draft.images==="object"?draft.images:{}),
    slots:result.images.map(({slot,label})=>({slot,key:"image_"+slot,filename:"image-0"+slot+".webp",...(label?{label}:{})}))};
  return JSON.stringify({...draft,...(fields.length?{fields}:{}),components,images},null,2);
}

function Report({ result, sections, replace, setReplace }) {
  const extra=sections.filter(row=>!result.sections.some(item=>item.key===row.sectionKey));
  return <div className="ta-live-stack">
    {!result.valid&&<>
      <p className="ta-error-text" role="alert">File belum memenuhi standar template. Perbaiki hal berikut lalu upload ulang:</p>
      <ul className="ta-live-findings">{result.issues.map(text=><li key={text}>{text}</li>)}</ul>
    </>}
    {result.valid&&<>
      <p role="status"><Badge tone="green">Sesuai standar</Badge> {result.sections.length} section, CSS {Math.ceil(result.css.length/1024)} KB
        {result.images.length?", gambar: "+result.images.map(item=>item.label??"slot "+item.slot).join(", "):", tanpa gambar desain"}
        {result.fields.some(field=>field.type==="image")&&"; foto pembeli: "+result.fields.filter(field=>field.type==="image").map(field=>field.label).join(", ")}.</p>
      <ol className="ta-live-list">{result.sections.map(section=><li key={section.key}>
        <div className="ta-live-controls"><strong>{section.name}</strong><code>{section.key}</code><Badge>{section.type}</Badge>
          {sections.some(row=>row.sectionKey===section.key)&&<Badge tone="amber">HTML diganti</Badge>}</div>
      </li>)}</ol>
      {!!result.images.length&&<ul className="ta-live-list">{result.images.map(image=><li key={image.slot}>
        <strong>{image.label??"Slot "+image.slot}</strong> <code>{"{{image_"+image.slot+"}}"}</code>{" "}
        <span className="ta-muted">{image.uses}× dipakai{image.alt?" · "+image.alt:""}{image.source?" · asal "+image.source:""}</span>
      </li>)}</ul>}
      {(!!result.fields.length||!!result.components.length)&&<p className="ta-muted">
        {!!result.fields.length&&"Field manifest: "+result.fields.map(field=>field.key+" ("+field.type+")").join(", ")+". "}
        {!!result.components.length&&"Komponen: "+result.components.join(", ")+"."}
      </p>}
      {!!extra.length&&<label className="ta-field ta-field-check"><span>
        Hapus section lain yang tidak ada di file: {extra.map(row=>row.name).join(", ")}</span>
        <input type="checkbox" checked={replace} onChange={event=>setReplace(event.target.checked)}/></label>}
    </>}
    {!!result.changes.length&&<details open>
      <summary>Penyesuaian otomatis ({result.changes.length})</summary>
      <ul>{result.changes.map(text=><li key={text}>{text}</li>)}</ul>
    </details>}
    {result.valid&&<details>
      <summary>Pratinjau cepat</summary>
      <p className="ta-muted">Gambar tampil sebagai kotak slot dan teks memakai contoh. Pratinjau lengkap tersedia setelah validasi.</p>
      <div className="ta-preview-stage" data-device="desktop">
        <iframe title="Pratinjau cepat hasil impor" sandbox="" referrerPolicy="no-referrer" srcDoc={quickPreview(result)}/>
      </div>
    </details>}
  </div>;
}

// "Template dasar": a complete invitation (cover, mempelai, acara + Maps, galeri, amplop, musik) that follows every import
// rule. Copy or download it to edit, or import it as is.
function StarterTemplate({ disabled, onUse }) {
  const notify=useFeedback();
  async function copy() {
    try { await navigator.clipboard.writeText(starterTemplateHtml); notify("HTML template dasar disalin."); }
    catch { notify("Tidak dapat menyalin otomatis. Gunakan tombol Unduh.",false); }
  }
  function download() {
    const url=URL.createObjectURL(new Blob([starterTemplateHtml],{type:"text/html"}));
    const link=document.createElement("a");
    link.href=url; link.download=starterTemplateFilename;
    document.body.append(link); link.click(); link.remove();
    setTimeout(()=>URL.revokeObjectURL(url),1000);
  }
  return <div className="ta-live-stack">
    <p className="ta-muted">Belum punya file? Mulai dari <strong>template dasar</strong>: undangan lengkap dengan nama, foto, tanggal, hitung mundur,
      Google Maps, galeri, amplop digital, dan musik. Salin atau unduh, ubah teks, warna, dan tata letaknya, lalu upload di sini.
      Petunjuk placeholder ada di komentar bagian atas file.</p>
    <div className="ta-form-actions">
      <Button onClick={copy}>Salin HTML</Button>
      <Button onClick={download}>Unduh {starterTemplateFilename}</Button>
      <Button disabled={disabled} onClick={onUse}>Pakai langsung</Button>
    </div>
  </div>;
}

export function ImportPanel({ base, versionId, sections, context, next }) {
  const notify=useFeedback();
  const [file,setFile]=useState(null);
  const [result,setResult]=useState(null);
  const [replace,setReplace]=useState(true);
  const [step,setStep]=useState(null);
  const [problem,setProblem]=useState("");
  const busy=context.op.busy;

  function analyze([chosen]) {
    setProblem(""); setResult(null);
    if (!/\.html?$/i.test(chosen.name)) { setProblem("Pilih file .html yang berisi HTML dan CSS (<style>)."); return; }
    if (chosen.size>importMaxBytes) { setProblem("File HTML melewati batas 1 MB."); return; }
    context.op.execute(async()=>{
      const html=await chosen.text();
      const {data}=await adminRequest(base+"/import-html",{method:"POST",body:{html}});
      setFile(chosen.name); setResult(data); setReplace(true);
    });
  }

  function apply() {
    const plan=result;
    context.change(async()=>{
      try {
        const extra=sections.filter(row=>!plan.sections.some(item=>item.key===row.sectionKey));
        if (replace) {
          for (const row of extra) {
            setStep("Menghapus section "+row.name);
            if (row.isRequired) await adminRequest(base+"/sections/"+row.id,{method:"PATCH",body:{required:false}});
            await adminRequest(base+"/sections/"+row.id,{method:"DELETE"});
          }
        }
        for (const section of plan.sections) {
          if (sections.some(row=>row.sectionKey===section.key)) continue;
          setStep("Membuat section "+section.name);
          await adminRequest(base+"/sections",{method:"POST",body:{
            sectionKey:section.key,name:section.name,type:section.type,required:section.required,enabled:section.enabled,
          }});
        }
        const sessionId=await context.ensureSession();
        const files=[...plan.sections.map(section=>({label:section.name,blob:new Blob([section.html],{type:"text/html"}),
          options:{kind:"section",sectionKey:section.key,mimeType:"text/html"}})),
          {label:"CSS global",blob:new Blob([plan.css],{type:"text/css"}),options:{kind:"css",mimeType:"text/css"}}];
        for (const [index,item] of files.entries()) {
          const prefix="Mengunggah "+(index+1)+"/"+files.length+": "+item.label;
          setStep(prefix);
          await uploadFile(versionId,sessionId,item.blob,{...item.options,replace:true},percent=>setStep(prefix+" · "+percent+"%"));
        }
        setStep("Menyusun urutan section");
        const {data:current}=await adminRequest(base+"/sections");
        const rank=key=>{const index=plan.sections.findIndex(item=>item.key===key);return index<0?plan.sections.length:index;};
        const ordered=[...current].sort((a,b)=>rank(a.sectionKey)-rank(b.sectionKey)||a.sortOrder-b.sortOrder);
        if (ordered.some((row,index)=>row.id!==current[index].id)) {
          await adminRequest(base+"/sections/reorder",{method:"PUT",body:{sectionIds:ordered.map(row=>row.id)}});
        }
        context.editManifest(mergeManifest(context.manifestText,plan));
        remember(versionId,{file,slots:plan.images});
        setResult(null); setFile(null);
        notify("File "+file+" diimpor. Lanjutkan dengan upload gambar.");
        next();
      } finally { setStep(null); }
    });
  }

  if (context.fileLocked) return null;
  return <section className="ta-wizard-section ta-live-stack" aria-label="Impor satu file HTML">
    <div className="ta-live-controls"><strong>Impor dari 1 file HTML</strong><Badge tone="teal">Cepat</Badge></div>
    <p className="ta-muted">Upload satu file .html berisi markup dan CSS di dalam &lt;style&gt;. Setiap &lt;section&gt; atau elemen dengan
      data-section menjadi section. Gambar tanpa URL diarahkan ke slot 1–3 dan diisi di tahap Gambar. Maksimal 1 MB.</p>
    <StarterTemplate disabled={busy||context.waitingSession} onUse={()=>analyze([new File([starterTemplateHtml],starterTemplateFilename,{type:"text/html"})])}/>
    <FileUpload label={result?"Pilih file lain":"Upload file HTML"} accept=".html,.htm,text/html" files={file?[file]:[]}
      disabled={busy||context.waitingSession} onChange={analyze}/>
    {problem&&<p className="ta-error-text" role="alert">{problem}</p>}
    {step&&<p className="ta-live-banner" role="status">{step}…</p>}
    {result&&<>
      <Report result={result} sections={sections} replace={replace} setReplace={setReplace}/>
      <div className="ta-form-actions">
        <Button disabled={busy} onClick={()=>{setResult(null);setFile(null);}}>Batal</Button>
        {result.valid&&<Button variant="primary" disabled={busy||context.waitingSession} onClick={apply}>
          {busy?"Menerapkan…":"Terapkan dan lanjut ke Gambar"}</Button>}
      </div>
    </>}
  </section>;
}
