"use client";
import { useEffect, useState } from "react";
import { Button, Empty, Loading } from "../ui";
import { adminRequest } from "./request";

export function LivePreview({ versionId, sections=[] }) {
  const [device,setDevice]=useState("mobile");
  const [section,setSection]=useState("");
  const [refresh,setRefresh]=useState(0);
  const [result,setResult]=useState(null);
  const path="template-versions/"+versionId+"/preview"+(section?"?section="+encodeURIComponent(section):"");
  useEffect(()=>{
    const control=new AbortController();
    adminRequest(path,{html:true,signal:control.signal}).then(
      html=>setResult({path,refresh,html}),
      error=>{if(!control.signal.aborted)setResult({path,refresh,error});},
    );
    return ()=>control.abort();
  },[path,refresh]);

  const current=result?.path===path&&result.refresh===refresh?result:null;
  return <div className="ta-live-stack">
    <div className="ta-live-controls">
      <Button aria-pressed={device==="mobile"} onClick={()=>setDevice("mobile")}>Mobile</Button>
      <Button aria-pressed={device==="desktop"} onClick={()=>setDevice("desktop")}>Desktop</Button>
      <select aria-label="Section untuk pratinjau" value={section} onChange={event=>setSection(event.target.value)}>
        <option value="">Semua section</option>
        {sections.filter(row=>row.isEnabled).map(row=><option key={row.id} value={row.sectionKey}>{row.name}</option>)}
      </select>
    </div>
    {!current ? <Loading/> : current.error ? <Empty title="Pratinjau belum dapat dimuat">
      <p role="alert">{current.error.message}</p><Button onClick={()=>setRefresh(value=>value+1)}>Coba lagi</Button>
    </Empty> : <div className="ta-preview-stage" data-device={device}>
      <iframe title="Pratinjau undangan" sandbox="allow-scripts allow-popups allow-popups-to-escape-sandbox" referrerPolicy="no-referrer" srcDoc={current.html}/>
    </div>}
  </div>;
}
