"use client";
import { useRef, useState } from "react";
import { z } from "zod";
import { Modal } from "../interactions";
import { Button, Empty, Loading } from "../ui";
import { adminRequest } from "./request";

export function formatMoney(value) {
  if (value === null || value === undefined) return "—";
  return new Intl.NumberFormat("id-ID",{style:"currency",currency:"IDR",maximumFractionDigits:0}).format(BigInt(value));
}

export function formatDate(value) {
  return value ? new Intl.DateTimeFormat("id-ID",{dateStyle:"medium",timeStyle:"short",timeZone:"Asia/Jakarta"}).format(new Date(value)) : "—";
}

export function formatBytes(value) {
  if (value === null || value === undefined || value === "") return "—";
  const bytes=Number(value);
  if (!Number.isFinite(bytes)) return String(value);
  const units=["B","KB","MB","GB"];
  let size=bytes, unit=0;
  while (size>=1024&&unit<units.length-1) { size/=1024; unit++; }
  return new Intl.NumberFormat("id-ID",{maximumFractionDigits:unit?1:0}).format(size)+" "+units[unit];
}

export const inputText=z.string().trim().min(1).max(80);
export const inputSlug=z.string().trim().max(80).regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/,"Gunakan huruf kecil, angka, dan tanda hubung.");
export const inputDescription=z.string().trim().max(500);
export const inputInteger=z.string().regex(/^\d+$/,"Masukkan bilangan bulat.").transform(Number).pipe(z.number().int().nonnegative().max(2147483647));
export const inputDecimal=z.string().regex(/^(?:0|[1-9]\d{0,18})$/).pipe(z.string().refine(value=>BigInt(value)<=9223372036854775807n,"Nilai terlalu besar."));

// Business times are entered and shown in WIB (UTC+7, no daylight saving) regardless of the admin's device time zone.
const wib=7*60*60*1000;
export function wibInput(value) {
  return value ? new Date(new Date(value).getTime()+wib).toISOString().slice(0,16) : "";
}
export const inputWib=z.string().regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/,"Isi tanggal dan jam.")
  .transform(value=>new Date(value+":00+07:00")).refine(date=>!Number.isNaN(date.getTime()),"Tanggal tidak valid.").transform(date=>date.toISOString());

export function ResourceState({ resource, empty, children }) {
  if(resource.loading) return <Loading />;
  if(resource.error) return <Empty title="Data belum dapat dimuat"><p role="alert">{resource.error.message}</p>
    {resource.error.status===401 ? <a className="ta-inline-link" href="/login">Masuk ulang</a> : <Button onClick={resource.reload}>Coba lagi</Button>}
  </Empty>;
  if(empty && !resource.data?.length) return <Empty title={empty}/>;
  return resource.data === undefined ? null : children;
}

export function Pager({ meta, onPage }) {
  if(!meta || meta.total<=meta.limit) return null;
  const last=Math.ceil(meta.total/meta.limit);
  return <div className="ta-live-controls" aria-label="Halaman tabel">
    <Button disabled={meta.page<=1} onClick={()=>onPage(meta.page-1)}>Sebelumnya</Button>
    <span className="ta-muted">{meta.page} / {last}</span>
    <Button disabled={meta.page>=last} onClick={()=>onPage(meta.page+1)}>Berikutnya</Button>
  </div>;
}

export function DataTable({ columns, rows }) {
  return <div className="ta-table-wrap"><table className="ta-table"><thead><tr>
    {columns.map(column=><th key={column.label} scope="col">{column.label}</th>)}
  </tr></thead><tbody>
    {rows.map((row,index)=><tr key={row.id??index}>
      {columns.map(column=><td key={column.label}>{column.render(row)}</td>)}
    </tr>)}
  </tbody></table></div>;
}

export function useOperation() {
  const running=useRef(false);
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState(null);

  async function execute(task) {
    if (running.current) return false;
    running.current=true;
    setBusy(true);
    setError(null);
    try {
      await task();
      return true;
    } catch (problem) {
      setError(problem);
      return false;
    } finally {
      running.current=false;
      setBusy(false);
    }
  }

  return {busy,error,execute,clear:()=>setError(null)};
}

const fieldNames={css:"CSS global",manifest:"Manifest",sections:"Section",images:"Gambar",package:"Paket file",category:"Kategori",bundles:"Paket harga",
  name:"Nama",slug:"Slug",description:"Deskripsi",reason:"Alasan",templateIds:"Template koleksi",input:"Data"};
export function fieldLabel(field) {
  const [head,...rest]=field.split(".");
  return (fieldNames[head]??head)+(rest.length?" · "+rest.join("."):"");
}

export function OperationError({ error, onReload }) {
  if (!error) return null;
  return <div role="alert" className="ta-live-error"><p>{error.message}</p>
    {error.status===409&&onReload&&<Button onClick={onReload}>Muat ulang data</Button>}
    {error.fields&&<ul>{Object.entries(error.fields).map(([field,message])=><li key={field}><strong>{fieldLabel(field)}</strong> · {message}</li>)}</ul>}
  </div>;
}

export function ReasonDialog({ title, action, close, confirm, children }) {
  const op=useOperation();
  return <Modal open={true} onChange={open=>{if(!open&&!op.busy)close();}} title={title}>
    <form className="ta-form" onSubmit={async event=>{
      event.preventDefault();
      const reason=String(new FormData(event.currentTarget).get("reason")??"").trim();
      if(reason) await op.execute(()=>confirm(reason));
    }}>
      {children}
      <label className="ta-field">Alasan<textarea name="reason" required maxLength={500}/></label>
      <OperationError error={op.error}/>
      <div className="ta-form-actions"><Button disabled={op.busy} onClick={close}>Batal</Button>
        <Button type="submit" disabled={op.busy} variant="danger">{op.busy?"Memproses…":action}</Button></div>
    </form>
  </Modal>;
}

function putObject(target,file,mimeType,onProgress) {
  return new Promise((resolve,reject)=>{
    const request=new XMLHttpRequest();
    request.open("PUT",target.href);
    request.withCredentials=false;
    request.setRequestHeader("Content-Type",mimeType);
    request.setRequestHeader("x-upsert","false");
    request.upload.onprogress=event=>{if(event.lengthComputable) onProgress?.(Math.round(event.loaded/event.total*100));};
    request.onload=()=>{
      const landed=request.responseURL?new URL(request.responseURL).origin:target.origin;
      if (landed!==target.origin) reject(new Error("URL upload dialihkan ke origin lain. Upload dibatalkan."));
      else if (request.status>=200&&request.status<300) { onProgress?.(100); resolve(); }
      else reject(new Error("Upload ke Storage gagal (HTTP "+request.status+"). Coba pilih file kembali."));
    };
    request.onerror=()=>reject(new Error("Koneksi upload terputus. Periksa jaringan lalu coba lagi."));
    request.onabort=()=>reject(new Error("Upload dibatalkan."));
    request.send(file);
  });
}

export async function uploadFile(version,session,file,fileOptions,onProgress) {
  const { data }=await adminRequest("template-versions/"+version+"/upload-url",{
    method:"POST",body:{sessionId:session, size:file.size,...fileOptions},
  });
  const target=new URL(data.url);
  if(target.protocol!=="https:" && !["localhost","127.0.0.1"].includes(target.hostname)) throw new Error("URL upload tidak valid.");
  await putObject(target,file,fileOptions.mimeType,onProgress);
}
