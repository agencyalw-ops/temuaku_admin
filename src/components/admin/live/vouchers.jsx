"use client";
import { useState } from "react";
import { Plus } from "lucide-react";
import { z } from "zod";
import { adminHref } from "@/lib/admin/config";
import { ManagedForm, field } from "../forms";
import { Modal, useFeedback } from "../interactions";
import { ActionLink, Badge, Button, KeyValues, Loading, PageHeader, Panel } from "../ui";
import { adminRequest, useAdminResource } from "./request";
import {
  DataTable, OperationError, Pager, ReasonDialog, ResourceState, formatDate, formatMoney, inputDecimal, inputDescription, inputInteger, inputWib, useOperation, wibInput,
} from "./common";
import { SearchBar, useList } from "./products";

const states = {
  ACTIVE:["Aktif","green"], SCHEDULED:["Terjadwal","teal"], EXPIRED:["Kedaluwarsa","amber"], EXHAUSTED:["Kuota habis","amber"], INACTIVE:["Nonaktif","gray"],
};
const orderTypes = [["ALL","Pembelian & perpanjangan"],["PURCHASE","Pembelian saja"],["EXTENSION","Perpanjangan saja"]];
const orderLabels = { PURCHASE:"Pembelian", EXTENSION:"Perpanjangan" };

function VoucherState({ state }) {
  const [label,tone]=states[state]??[state,"gray"];
  return <Badge tone={tone}>{label}</Badge>;
}

export function discountLabel(row) {
  if (row.discountType==="PERCENT") return row.value+"%"+(row.maxDiscount?" (maks. "+formatMoney(row.maxDiscount)+")":"");
  return formatMoney(row.value);
}


const optionalDecimal=z.union([z.literal(""),inputDecimal]).transform(value=>value||null);
const positiveCount=inputInteger.pipe(z.number().positive("Minimal 1."));
const optionalCount=z.union([z.literal(""),positiveCount]).transform(value=>value===""?null:value);

const schema=z.object({
  code:z.string().trim().toUpperCase().pipe(z.string().regex(/^[A-Z0-9_-]{3,40}$/,"Gunakan 3–40 huruf kapital, angka, _ atau -.")),
  description:inputDescription, discountType:z.enum(["PERCENT","FIXED"]), value:inputDecimal, maxDiscount:optionalDecimal,
  minPurchase:inputDecimal, validFrom:inputWib, validUntil:inputWib, usageLimit:optionalCount, perUserLimit:positiveCount,
  orderTypes:z.enum(["ALL","PURCHASE","EXTENSION"]), bundleIds:z.array(z.string()), templateIds:z.array(z.string()), isActive:z.boolean(),
}).refine(value=>BigInt(value.value)>0n,{path:["value"],message:"Nilai diskon harus lebih dari 0."})
  .refine(value=>value.discountType!=="PERCENT"||BigInt(value.value)<=100n,{path:["value"],message:"Persentase maksimal 100%."})
  .refine(value=>value.validUntil>value.validFrom,{path:["validUntil"],message:"Harus setelah waktu mulai."})
  .refine(value=>value.usageLimit===null||value.perUserLimit<=value.usageLimit,{path:["perUserLimit"],message:"Tidak boleh melebihi kuota."})
  .transform(({orderTypes:kind,bundleIds,templateIds,...rest})=>({...rest,eligibility:{
    ...(kind!=="ALL"&&{orderTypes:[kind]}), ...(bundleIds.length&&{bundleIds}), ...(templateIds.length&&{templateIds}),
  }}));

function defaults(row) {
  if (!row) return {code:"",description:"",discountType:"PERCENT",value:"",maxDiscount:"",minPurchase:"0",validFrom:"",validUntil:"",
    usageLimit:"",perUserLimit:"1",orderTypes:"ALL",bundleIds:[],templateIds:[],isActive:true};
  const kinds=row.eligibility.orderTypes??[];
  return {code:row.code,description:row.description,discountType:row.discountType,value:row.value,maxDiscount:row.maxDiscount??"",
    minPurchase:row.minPurchase,validFrom:wibInput(row.validFrom),validUntil:wibInput(row.validUntil),
    usageLimit:row.usageLimit===null?"":String(row.usageLimit),perUserLimit:String(row.perUserLimit),
    orderTypes:kinds.length===1?kinds[0]:"ALL",bundleIds:row.eligibility.bundleIds??[],templateIds:row.eligibility.templateIds??[],isActive:row.isActive};
}

function useTargets() {
  const bundles=useAdminResource("bundles?limit=100&sort=name");
  const templates=useAdminResource("templates?limit=100&sort=name");
  return {bundles:bundles.data??[],templates:templates.data??[],loading:bundles.loading||templates.loading,error:bundles.error??templates.error,
    reload:()=>{bundles.reload();templates.reload();}};
}

// Selected IDs outside the loaded page stay selectable so saving never drops an existing rule silently.
function choicesFor(items, selected=[]) {
  const known=new Set(items.map(item=>item.id));
  return [...items.map(item=>[item.id,item.name]),...selected.filter(id=>!known.has(id)).map(id=>[id,"Tidak ada di daftar ("+id.slice(0,8)+")"])];
}

function VoucherEditor({ row, close, onSaved }) {
  const targets=useTargets();
  const notify=useFeedback();
  const fields=[
    field("code","Kode voucher",undefined,{note:"Contoh: NATAL34. Pelanggan memasukkan kode ini saat checkout."}),
    field("discountType","Jenis diskon","select",{choices:[["PERCENT","Persentase (%)"],["FIXED","Nominal (Rp)"]]}),
    field("value","Nilai diskon",undefined,{note:"Persen (1–100) atau rupiah."}),
    field("maxDiscount","Potongan maksimal (Rp)",undefined,{note:"Kosong berarti tanpa batas."}),
    field("minPurchase","Minimum pembelian (Rp)"),
    field("validFrom","Mulai berlaku (WIB)","datetime"), field("validUntil","Berakhir (WIB)","datetime"),
    field("usageLimit","Kuota total","number",{note:"Kosong berarti tanpa batas."}), field("perUserLimit","Kuota per pelanggan","number"),
    field("orderTypes","Berlaku untuk","select",{choices:orderTypes}),
    field("bundleIds","Paket yang berlaku","multiple",{choices:choicesFor(targets.bundles,row?.eligibility.bundleIds),note:"Kosong berarti semua paket."}),
    field("templateIds","Template yang berlaku","multiple",{choices:choicesFor(targets.templates,row?.eligibility.templateIds),note:"Kosong berarti semua template."}),
    field("description","Deskripsi","textarea",{wide:true}), field("isActive","Voucher aktif","check"),
  ];
  return <Modal open={true} onChange={open=>{if(!open)close();}} title={row?"Edit voucher "+row.code:"Tambah voucher"}>
    {targets.loading?<Loading/>:targets.error?<div role="alert" className="ta-live-error"><p>Daftar paket dan template belum dapat dimuat: {targets.error.message}</p>
      <Button onClick={targets.reload}>Coba lagi</Button></div>:<ManagedForm fields={fields} schema={schema} defaults={defaults(row)} cancel={close} submit={async input=>{
      const {data}=await adminRequest("vouchers"+(row?"/"+row.id:""),{method:row?"PATCH":"POST",body:input});
      notify("Voucher "+data.code+" disimpan.");
      onSaved(data);
      close();
    }}/>}
  </Modal>;
}

function Toggle({ row, onDone }) {
  const op=useOperation();
  const notify=useFeedback();
  return <><Button disabled={op.busy} onClick={()=>op.execute(async()=>{
    await adminRequest("vouchers/"+row.id,{method:"PATCH",body:{isActive:!row.isActive}});
    notify("Voucher "+row.code+(row.isActive?" dinonaktifkan.":" diaktifkan."));
    onDone();
  })}>{row.isActive?"Nonaktifkan":"Aktifkan"}</Button><OperationError error={op.error}/></>;
}

function RemoveVoucher({ row, close, onDone }) {
  const notify=useFeedback();
  return <ReasonDialog title={"Hapus voucher "+row.code+"?"} action="Hapus voucher" close={close} confirm={async reason=>{
    await adminRequest("vouchers/"+row.id,{method:"DELETE",body:{reason}});
    notify("Voucher dihapus.");
    close();
    onDone();
  }}><p>Voucher hanya dapat dihapus bila belum pernah dipakai. Voucher yang sudah dipakai cukup dinonaktifkan agar riwayat penukaran tetap terjaga.</p></ReasonDialog>;
}

export function LiveVouchers({ startCreate=false }) {
  const list=useList("vouchers");
  const [editing,setEditing]=useState(startCreate?{}:null);
  const [removing,setRemoving]=useState(null);
  const columns=[
    {label:"Kode",render:row=><ActionLink variant="ghost" href={adminHref("vouchers",row.id)}>{row.code}</ActionLink>},
    {label:"Diskon",render:discountLabel},
    {label:"Minimum",render:row=>formatMoney(row.minPurchase)},
    {label:"Berlaku",render:row=>formatDate(row.validFrom)+" – "+formatDate(row.validUntil)},
    {label:"Terpakai / kuota",render:row=>row.used+" / "+(row.usageLimit??"∞")},
    {label:"Status",render:row=><VoucherState state={row.state}/>},
    {label:"Aksi",render:row=><div className="ta-record-actions">
      <Button aria-label={"Edit "+row.code} onClick={()=>setEditing(row)}>Edit</Button>
      <Toggle row={row} onDone={list.resource.reload}/>
      <Button variant="danger" aria-label={"Hapus "+row.code} onClick={()=>setRemoving(row)}>Hapus</Button>
    </div>},
  ];
  return <div className="ta-page">
    <PageHeader title="Voucher" description="Atur promo seperti diskon Natal 34%. Diskon dihitung server saat checkout dan tercatat pada pesanan.">
      <Button variant="primary" onClick={()=>setEditing({})}><Plus size={16}/>Tambah Voucher</Button>
    </PageHeader>
    <Panel title="Daftar voucher">
      <div className="ta-live-stack">
        <SearchBar onSearch={search=>list.filter({search})} placeholder="Cari kode atau deskripsi">
          <select aria-label="Status voucher" value={list.filters.state??""} onChange={event=>list.filter({state:event.target.value})}>
            <option value="">Semua status</option>{Object.entries(states).map(([key,[label]])=><option key={key} value={key}>{label}</option>)}
          </select>
          <select aria-label="Urutan voucher" value={list.filters.sort??"newest"} onChange={event=>list.filter({sort:event.target.value})}>
            <option value="newest">Terbaru</option><option value="oldest">Terlama</option><option value="name">Kode</option>
          </select>
        </SearchBar>
        <ResourceState resource={list.resource} empty="Belum ada voucher">
          <DataTable columns={columns} rows={list.resource.data??[]}/>
          <Pager meta={list.resource.meta} onPage={list.page}/>
        </ResourceState>
      </div>
    </Panel>
    {editing&&<VoucherEditor row={editing.id?editing:null} close={()=>setEditing(null)} onSaved={list.resource.reload}/>}
    {removing&&<RemoveVoucher row={removing} close={()=>setRemoving(null)} onDone={list.resource.reload}/>}
  </div>;
}

export function LiveVoucherDetail({ id }) {
  const resource=useAdminResource("vouchers/"+encodeURIComponent(id));
  const targets=useTargets();
  const [editing,setEditing]=useState(false);
  const row=resource.data;
  const names=(ids,items,all)=>ids?.length?ids.map(item=>items.find(entry=>entry.id===item)?.name??item).join(", "):all;
  return <div className="ta-page">
    <PageHeader title={row?"Voucher "+row.code:"Voucher"} description={row?.description||undefined}>
      <ActionLink href="/admin/vouchers">Kembali</ActionLink>
      {row&&<Button variant="primary" onClick={()=>setEditing(true)}>Edit</Button>}
      {row&&<Toggle row={row} onDone={resource.reload}/>}
    </PageHeader>
    <ResourceState resource={resource}>
      {row&&<>
        <Panel title="Ketentuan voucher" actions={<VoucherState state={row.state}/>}><KeyValues items={[
          ["Diskon",discountLabel(row)],["Minimum pembelian",formatMoney(row.minPurchase)],
          ["Masa berlaku",formatDate(row.validFrom)+" – "+formatDate(row.validUntil)],
          ["Terpakai",row.used+" penukaran"],["Sisa kuota",row.usageLimit===null?"Tanpa batas":Math.max(0,row.usageLimit-row.used)],
          ["Per pelanggan",row.perUserLimit+"×"],
          ["Berlaku untuk",row.eligibility.orderTypes?.map(kind=>orderLabels[kind]).join(", ")??"Pembelian & perpanjangan"],
          ["Paket",names(row.eligibility.bundleIds,targets.bundles,"Semua paket")],
          ["Template",names(row.eligibility.templateIds,targets.templates,"Semua template")],
        ]}/></Panel>
        <Panel title="Riwayat penukaran" description="50 penukaran terbaru. Pesanan gagal, kedaluwarsa, atau dibatalkan tidak menghabiskan kuota.">
          {row.redemptions.length?<DataTable rows={row.redemptions} columns={[
            {label:"Pesanan",render:item=>item.orderRef},{label:"Pelanggan",render:item=>item.customerEmail??"—"},
            {label:"Jenis",render:item=>orderLabels[item.orderType]},{label:"Harga",render:item=>formatMoney(item.price)},
            {label:"Diskon",render:item=>formatMoney(item.discount)},{label:"Dibayar",render:item=>formatMoney(item.paidAmount)},
            {label:"Status",render:item=>item.orderStatus},{label:"Waktu",render:item=>formatDate(item.createdAt)},
          ]}/>:<p className="ta-muted">Belum ada penukaran.</p>}
        </Panel>
      </>}
    </ResourceState>
    {editing&&row&&<VoucherEditor row={row} close={()=>setEditing(false)} onSaved={resource.reload}/>}
  </div>;
}
