"use client";
import { useEffect, useState } from "react";

export async function adminRequest(path,{method="GET",body,signal,html=false}={}) {
  const url=path.startsWith("/api/") ? path : "/api/admin/"+path;
  const response=await fetch(url,{
    method,signal,cache:"no-store",credentials:"same-origin",
    headers:body===undefined?{}:{"Content-Type":"application/json"},
    body:body===undefined?undefined:JSON.stringify(body),
  });
  if (response.status===204) return {};
  if (response.ok&&html) return response.text();
  const result=await response.json().catch(()=>null);
  if (!response.ok) {
    const message=result?.error?.message??"Permintaan belum berhasil.";
    throw Object.assign(new Error(message),{status:response.status,code:result?.error?.code,fields:result?.error?.fields});
  }
  return result;
}

export function useAdminResource(path) {
  const [version,reload]=useState(0);
  const [value,setValue]=useState({path:null});
  useEffect(()=>{
    if (!path) return;
    const control=new AbortController();
    adminRequest(path,{signal:control.signal}).then(
      result=>{if(!control.signal.aborted)setValue({path,version,result});},
      error=>{if(!control.signal.aborted)setValue({path,version,error});},
    );
    return ()=>control.abort();
  },[path,version]);
  const current=value.path===path&&(value.result||value.version===version)?value:{};
  return {data:current.result?.data,meta:current.result?.meta,error:current.error,updating:Boolean(path&&current.result&&current.version!==version),loading:Boolean(path&&!current.result&&!current.error),reload:()=>reload(count=>count+1)};
}
