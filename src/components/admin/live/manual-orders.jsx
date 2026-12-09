"use client";
// Assisted Order PRD v1.4 stage 2a: WhatsApp orders taken and produced by an admin. Every rule (offer price, exact
// manual payment, one-use receipt, recorded customer approval, publication) is enforced by the database; this page
// only collects input and shows the next allowed steps.
import { useState } from "react";
import { useRouter } from "next/navigation";
import { adminHref } from "@/lib/admin/config";
import { Modal, useFeedback } from "../interactions";
import { ActionLink, Badge, Button, KeyValues, Panel } from "../ui";
import { adminRequest, useAdminResource } from "./request";
import { DataTable, OperationError, formatDate, formatMoney, inputWib, useOperation } from "./common";
import { useList } from "./products";
import { DetailPage, ListPage, State } from "./business";
import { ManualOrderEditor, ReviewLink } from "./manual-order-editor";

const paymentStates = { UNPAID:["Belum bayar","amber"], PAID:["Lunas","green"], CANCELED:["Dibatalkan","gray"], REFUNDED:["Dikembalikan","teal"] };
const productionStates = { NEW:["Baru","gray"], IN_PROGRESS:["Dikerjakan","teal"], READY_FOR_REVIEW:["Ditinjau pelanggan","amber"],
  REVISION:["Revisi","amber"], READY_TO_PUBLISH:["Siap terbit","teal"], PUBLISHED:["Terbit","green"], CANCELLED:["Dibatalkan","gray"],
  EXPIRED:["Kedaluwarsa","gray"] };
const eventLabels = { CREATED:"Pesanan dibuat", PAYMENT_VERIFIED:"Pembayaran diverifikasi", ASSIGNED:"Penugasan", STATUS_CHANGED:"Status produksi",
  APPROVED:"Persetujuan pelanggan dicatat", REVISION_REQUESTED:"Revisi diminta", PUBLISHED:"Diterbitkan", CANCELLED:"Dibatalkan" };
const providers = { BANK_TRANSFER:"Transfer bank", QRIS:"QRIS" };

// Next production steps per state (the database refuses anything else). needsNote: the note is the recorded approval.
const steps = {
  NEW: [["IN_PROGRESS","Mulai kerjakan"]],
  IN_PROGRESS: [["READY_FOR_REVIEW","Kirim ke pelanggan untuk ditinjau"]],
  READY_FOR_REVIEW: [["READY_TO_PUBLISH","Catat persetujuan pelanggan",true],["REVISION","Pelanggan minta revisi"]],
  REVISION: [["IN_PROGRESS","Kerjakan revisi"],["READY_FOR_REVIEW","Kirim ulang untuk ditinjau"]],
  READY_TO_PUBLISH: [["IN_PROGRESS","Buka kembali (hapus persetujuan)"]],
};

const digits = number => String(number??"").replace(/\D/g,"");
// Receipt time when the payment is recorded together with the order (a minute back absorbs device clock drift).
const aMinuteAgo = () => new Date(Date.now()-60_000).toISOString();
const text = (form, name) => String(form.get(name)??"").trim();
const newKey = () => "mo-"+(globalThis.crypto?.randomUUID?.() ?? Date.now().toString(36)+Math.random().toString(36).slice(2));

function Dialog({ title, description, submitLabel, tone="primary", close, submit, children }) {
  const op=useOperation();
  return <Modal open={true} onChange={open=>{if(!open&&!op.busy)close();}} title={title} description={description}>
    <form className="ta-form" noValidate onSubmit={async event=>{
      event.preventDefault();
      const form=new FormData(event.currentTarget);
      await op.execute(()=>submit(form));
    }}>
      {children}
      <OperationError error={op.error}/>
      <div className="ta-form-actions"><Button disabled={op.busy} onClick={close}>Batal</Button>
        <Button type="submit" disabled={op.busy} variant={tone}>{op.busy?"Memproses…":submitLabel}</Button></div>
    </form>
  </Modal>;
}

function invalid(message, fields) {
  return Object.assign(new Error(message),{fields});
}

function CreateOrder({ close, onCreated }) {
  const templates=useAdminResource("templates?status=PUBLISHED&limit=100");
  const [templateId,setTemplateId]=useState("");
  const [paidNow,setPaidNow]=useState(true);
  const [key]=useState(newKey);
  const detail=useAdminResource(templateId?"templates/"+encodeURIComponent(templateId):null);
  const offers=(detail.data?.bundles??[]).filter(item=>item.isActive&&item.bundleActive)
    .map(item=>({id:item.bundleId,name:item.name,price:item.priceOverride??item.price}));
  return <Dialog title="Pesanan WhatsApp baru" submitLabel={paidNow?"Buat & catat lunas":"Buat pesanan"} close={close}
    description="Catat pesanan dari WhatsApp. Harga diambil dari katalog. Bila dana sudah masuk, centang lunas: editor undangan langsung siap dipakai."
    submit={async form=>{
      const offer=offers.find(item=>item.id===text(form,"bundleId"));
      const displayName=text(form,"displayName"), whatsappNumber=text(form,"whatsappNumber"), linkEmail=text(form,"linkEmail");
      if(!templateId||!offer) throw invalid("Pilih template dan paket.");
      if(!displayName||!whatsappNumber) throw invalid("Isi nama dan nomor WhatsApp pelanggan.");
      const payment={provider:text(form,"provider"),merchantAccountId:text(form,"merchantAccountId"),merchantTransactionRef:text(form,"merchantTransactionRef")};
      if(paidNow&&(!payment.merchantAccountId||!payment.merchantTransactionRef)) throw invalid("Isi rekening penerima dan nomor referensi transaksi.");
      const { data }=await adminRequest("manual-orders",{method:"POST",body:{templateId,bundleId:offer.id,expectedAmount:offer.price,
        contact:{displayName,whatsappNumber},...(linkEmail&&{linkEmail}),idempotencyKey:key}});
      if(!paidNow) { onCreated(data); return; }
      // The confirmed amount is the order total; one transaction reference pays one order only.
      try {
        await adminRequest("manual-orders/"+data.id+"/verify-payment",{method:"POST",body:{...payment,amount:offer.price,
          receivedAt:aMinuteAgo(),reason:"Dana "+formatMoney(offer.price)+" diterima, dicatat saat pesanan dibuat"}});
        onCreated(data);
      } catch(error) {
        onCreated(data,"Pesanan dibuat, tetapi pembayaran belum tercatat: "+error.message);
      }
    }}>
    <div className="ta-form-grid">
      <label className="ta-field ta-field-wide"><span>Template</span>
        <select name="templateId" value={templateId} onChange={event=>setTemplateId(event.target.value)} required>
          <option value="">{templates.loading?"Memuat…":"Pilih template terbit"}</option>
          {(templates.data??[]).map(item=><option key={item.id} value={item.id}>{item.name}</option>)}
        </select></label>
      <label className="ta-field ta-field-wide"><span>Paket & harga</span>
        <select name="bundleId" key={templateId} required disabled={!templateId||detail.loading}>
          <option value="">{!templateId?"Pilih template dulu":detail.loading?"Memuat…":offers.length?"Pilih paket":"Tidak ada paket aktif"}</option>
          {offers.map(item=><option key={item.id} value={item.id}>{item.name} · {formatMoney(item.price)}</option>)}
        </select></label>
      <label className="ta-field"><span>Nama pelanggan</span><input name="displayName" maxLength={120} required/></label>
      <label className="ta-field"><span>Nomor WhatsApp</span><input name="whatsappNumber" inputMode="tel" placeholder="08…" maxLength={32} required/></label>
      <label className="ta-field ta-field-wide"><span>Email akun pelanggan (opsional)</span>
        <input name="linkEmail" type="email" maxLength={254} placeholder="Kosongkan untuk tamu"/>
        <small className="ta-muted">Bila diisi, undangan juga masuk ke dasbor akun tersebut dan pelanggan bisa mengisinya sendiri.</small></label>
      <label className="ta-field ta-field-wide ta-field-check"><input type="checkbox" checked={paidNow} onChange={event=>setPaidNow(event.target.checked)}/>
        <span>Dana sudah masuk sesuai total paket (sudah dicek di mutasi rekening / QRIS)</span></label>
      {paidNow&&<>
        <label className="ta-field"><span>Metode</span><select name="provider">
          {Object.entries(providers).map(([value,label])=><option key={value} value={value}>{label}</option>)}</select></label>
        <label className="ta-field"><span>Rekening / merchant penerima</span><input name="merchantAccountId" maxLength={80} placeholder="mis. BCA 123…" required/></label>
        <label className="ta-field ta-field-wide"><span>Nomor referensi transaksi</span><input name="merchantTransactionRef" maxLength={120} required/>
          <small className="ta-muted">Satu nomor referensi hanya bisa dipakai untuk satu pesanan.</small></label>
      </>}
    </div>
  </Dialog>;
}

export function LiveManualOrders({ profile }) {
  const list=useList("manual-orders");
  const [creating,setCreating]=useState(false);
  const router=useRouter();
  const notify=useFeedback();
  const mine=list.filters.assignedAdminId===profile?.id;
  return <>
    <ListPage title="Pesanan WhatsApp" description="Pesanan yang dibantu admin: dibuat dari percakapan WhatsApp, dibayar manual, dikerjakan admin, dan terbit setelah pelanggan menyetujui."
      list={list} placeholder="Cari nomor pesanan, nama, nomor WA, template, atau email" empty="Belum ada pesanan WhatsApp" columns={[
        {label:"Pesanan",render:row=><ActionLink variant="ghost" href={adminHref("manual-orders",row.id)}>{row.reference}</ActionLink>},
        {label:"Pelanggan",render:row=><span>{row.contactName}<br/><small className="ta-muted">{row.contactWhatsapp}{row.linkedEmail?" · "+row.linkedEmail:""}</small></span>},
        {label:"Template · paket",render:row=>row.templateName+" · "+row.bundleName},
        {label:"Total",render:row=>formatMoney(row.amount)},
        {label:"Bayar",render:row=><State states={paymentStates} value={row.paymentStatus}/>},
        {label:"Produksi",render:row=><State states={productionStates} value={row.productionStatus}/>},
        {label:"Admin",render:row=>row.assignedAdminName??"—"},
        {label:"Diperbarui",render:row=>formatDate(row.updatedAt)},
      ]}>
      <select aria-label="Status bayar" value={list.filters.paymentStatus??""} onChange={event=>list.filter({paymentStatus:event.target.value})}>
        <option value="">Semua pembayaran</option>{Object.entries(paymentStates).map(([key,[label]])=><option key={key} value={key}>{label}</option>)}
      </select>
      <select aria-label="Status produksi" value={list.filters.productionStatus??""} onChange={event=>list.filter({productionStatus:event.target.value})}>
        <option value="">Semua produksi</option>{Object.entries(productionStates).map(([key,[label]])=><option key={key} value={key}>{label}</option>)}
      </select>
      <input type="date" aria-label="Dibuat sejak" title="Dibuat sejak" value={list.filters.from??""} onChange={event=>list.filter({from:event.target.value})}/>
      <input type="date" aria-label="Dibuat sampai" title="Dibuat sampai" value={list.filters.to??""} onChange={event=>list.filter({to:event.target.value})}/>
      <Button aria-pressed={mine} onClick={()=>list.filter({assignedAdminId:mine?"":profile?.id})}>{mine?"Semua admin":"Tugas saya"}</Button>
      <Button variant="primary" onClick={()=>setCreating(true)}>Pesanan baru</Button>
    </ListPage>
    {creating&&<CreateOrder close={()=>setCreating(false)} onCreated={(order,problem)=>{
      notify(problem??"Pesanan "+order.reference+" dibuat.");
      setCreating(false);
      router.push(adminHref("manual-orders",order.id));
    }}/>}
  </>;
}

function VerifyPayment({ order, close, done }) {
  return <Dialog title={"Verifikasi pembayaran "+order.reference} submitLabel="Verifikasi" close={close}
    description={"Cocokkan mutasi rekening atau QRIS. Jumlah harus sama persis dengan total pesanan "+formatMoney(order.amount)+". Satu transaksi hanya bisa dipakai sekali."}
    submit={async form=>{
      const receivedAt=inputWib.safeParse(text(form,"receivedAt"));
      const body={provider:text(form,"provider"),merchantAccountId:text(form,"merchantAccountId"),merchantTransactionRef:text(form,"merchantTransactionRef"),
        amount:digits(text(form,"amount")),notes:text(form,"notes")||undefined,reason:text(form,"reason")};
      if(!receivedAt.success) throw invalid("Isi tanggal dan jam dana diterima (WIB).");
      if(!body.merchantAccountId||!body.merchantTransactionRef||!body.amount||!body.reason) throw invalid("Lengkapi semua isian wajib.");
      await adminRequest("manual-orders/"+order.id+"/verify-payment",{method:"POST",body:{...body,receivedAt:receivedAt.data}});
      done("Pembayaran diverifikasi. Undangan draf sudah dibuat.");
    }}>
    <div className="ta-form-grid">
      <label className="ta-field"><span>Metode</span><select name="provider">
        {Object.entries(providers).map(([key,label])=><option key={key} value={key}>{label}</option>)}</select></label>
      <label className="ta-field"><span>Rekening / merchant penerima</span><input name="merchantAccountId" maxLength={80} placeholder="mis. BCA 123…" required/></label>
      <label className="ta-field"><span>Nomor referensi transaksi</span><input name="merchantTransactionRef" maxLength={120} required/></label>
      <label className="ta-field"><span>Jumlah diterima (Rp)</span><input name="amount" inputMode="numeric" maxLength={20} required/></label>
      <label className="ta-field"><span>Dana diterima (WIB)</span><input name="receivedAt" type="datetime-local" required/></label>
      <label className="ta-field"><span>Catatan (opsional)</span><input name="notes" maxLength={500}/></label>
      <label className="ta-field ta-field-wide"><span>Alasan / dasar verifikasi</span><textarea name="reason" rows={2} maxLength={500} required/></label>
    </div>
  </Dialog>;
}

function Advance({ order, step, close, done }) {
  const [to,label,needsNote]=step;
  return <Dialog title={label+"?"} submitLabel={label} close={close}
    description={needsNote?"Catat persetujuan pelanggan: siapa yang menyetujui, kapan, dan lewat apa (mis. pesan WhatsApp). Tanpa catatan ini undangan tidak dapat diterbitkan."
      :to==="IN_PROGRESS"&&order.productionStatus==="READY_TO_PUBLISH"?"Persetujuan yang sudah dicatat akan dihapus; pelanggan perlu menyetujui lagi.":undefined}
    submit={async form=>{
      const note=text(form,"note");
      if(needsNote&&!note) throw invalid("Catatan persetujuan wajib diisi.");
      await adminRequest("manual-orders/"+order.id+"/advance",{method:"POST",body:{to,version:order.version,...(note&&{note})}});
      done("Status produksi diperbarui.");
    }}>
    <label className="ta-field"><span>{needsNote?"Catatan persetujuan":"Catatan (opsional)"}</span>
      <textarea name="note" rows={3} maxLength={500} required={needsNote}/></label>
  </Dialog>;
}

function Publish({ order, close, done }) {
  return <Dialog title={"Terbitkan undangan "+order.reference+"?"} submitLabel="Terbitkan sekarang" close={close}
    description={"Link langsung aktif setelah terbit. Masa aktif "+order.durationSnapshot+" hari dihitung sejak pertama terbit."}
    submit={async form=>{
      const slug=text(form,"slug");
      await adminRequest("manual-orders/"+order.id+"/publish",{method:"POST",body:{version:order.version,...(slug&&{slug})}});
      done("Undangan terbit. Link sudah bisa dibuka.");
    }}>
    {order.slug?<p className="ta-muted">Alamat tetap: <strong>{order.slug}</strong></p>
      :<label className="ta-field"><span>Nama di link (opsional)</span><input name="slug" maxLength={50} placeholder="mis. rina dan arka"/>
        <small className="ta-muted">Kode acak ditambahkan otomatis, contoh: rina-arka-7k3p9x. Kosongkan untuk memakai nama mempelai.</small></label>}
  </Dialog>;
}

function CancelOrder({ order, close, done }) {
  return <Dialog title={"Batalkan "+order.reference+"?"} submitLabel="Batalkan pesanan" tone="danger" close={close}
    description="Hanya pesanan yang belum dibayar yang dapat dibatalkan. Pesanan yang sudah dibayar diselesaikan lewat refund."
    submit={async form=>{
      const reason=text(form,"reason");
      if(!reason) throw invalid("Alasan wajib diisi.");
      await adminRequest("manual-orders/"+order.id+"/cancel",{method:"POST",body:{version:order.version,reason}});
      done("Pesanan dibatalkan.");
    }}>
    <label className="ta-field"><span>Alasan</span><textarea name="reason" rows={3} maxLength={500} required/></label>
  </Dialog>;
}

function CopyButton({ value, label }) {
  const notify=useFeedback();
  return <Button onClick={async()=>{
    try { await navigator.clipboard.writeText(value); notify("Disalin."); }
    catch { window.prompt("Salin:",value); }
  }}>{label}</Button>;
}

export function LiveManualOrderDetail({ id, profile }) {
  const resource=useAdminResource("manual-orders/"+encodeURIComponent(id));
  const [dialog,setDialog]=useState(null);
  const notify=useFeedback();
  const assign=useOperation();
  const order=resource.data;
  const paid=order?.paymentStatus==="PAID";
  const open=order&&!["CANCELLED","PUBLISHED","EXPIRED"].includes(order.productionStatus);
  const close=()=>setDialog(null);
  const done=message=>{ notify(message); setDialog(null); resource.reload(); };
  const mine=order?.assignedAdminId===profile?.id;
  // Quick flow: publish as soon as it is paid; a published order can be re-published when it was taken offline.
  const canPublish=Boolean(paid&&order?.invitationId&&order.productionStatus!=="CANCELLED"&&order.productionStatus!=="EXPIRED"
    &&!(order.productionStatus==="PUBLISHED"&&order.isPublished));
  const sendLink=order?.publicUrl&&"https://wa.me/"+digits(order.contactWhatsapp)+"?text="+encodeURIComponent(
    "Halo "+order.contactName+", undangan Anda sudah terbit: "+order.publicUrl);
  return <DetailPage title={order?"Pesanan WhatsApp "+order.reference:"Pesanan WhatsApp"} back="/admin/manual-orders" resource={resource}
    actions={order&&<>
      {order.paymentStatus==="UNPAID"&&order.productionStatus==="NEW"&&<>
        <Button variant="primary" onClick={()=>setDialog({kind:"verify"})}>Verifikasi pembayaran</Button>
        <Button variant="danger" onClick={()=>setDialog({kind:"cancel"})}>Batalkan</Button></>}
      {paid&&open&&<Button disabled={assign.busy} onClick={()=>assign.execute(async()=>{
        await adminRequest("manual-orders/"+order.id+"/assign",{method:"POST",body:{adminId:mine?null:profile.id,version:order.version}});
        notify(mine?"Penugasan dilepas.":"Pesanan ditugaskan ke Anda.");
        resource.reload();
      })}>{mine?"Lepas tugas":"Ambil alih"}</Button>}
    </>}>
    {item=><>
      <OperationError error={assign.error} onReload={resource.reload}/>
      <Panel title="Ringkasan" actions={<span className="ta-record-actions"><State states={paymentStates} value={item.paymentStatus}/>
        <State states={productionStates} value={item.productionStatus}/></span>}><KeyValues items={[
        ["Pelanggan",item.contactName],["WhatsApp",<a key="wa" className="ta-inline-link" href={"https://wa.me/"+digits(item.contactWhatsapp)} target="_blank" rel="noreferrer">{item.contactWhatsapp}</a>],
        ["Akun tertaut",item.linkedEmail??"Tamu (tanpa akun)"],["Template",item.templateName],["Paket",item.bundleName],
        ["Total",formatMoney(item.amount)],["Durasi aktif",item.durationSnapshot+" hari"],["Maks. foto",item.maxPhotosSnapshot],
        ["Mode layanan saat dibuat",item.serviceMode],["Admin",item.assignedAdminName??"Belum ditugaskan"],
        ["Dibuat",formatDate(item.createdAt)],["Lunas",formatDate(item.paidAt)],
      ]}/></Panel>

      <Panel title="Pembayaran manual">{item.receipt?<KeyValues items={[
        ["Metode",providers[item.receipt.provider]??item.receipt.provider],["Penerima",item.receipt.merchantAccountId],
        ["Referensi",item.receipt.merchantTransactionRef],["Jumlah",formatMoney(item.receipt.amount)],
        ["Dana diterima",formatDate(item.receipt.receivedAt)],["Diverifikasi",formatDate(item.receipt.verifiedAt)+" · "+(item.receipt.verifiedByName??"admin")],
        ["Catatan",item.receipt.notes??"—"],
      ]}/>:<p className="ta-muted">{item.paymentStatus==="UNPAID"
        ?"Menunggu pembayaran. Setelah dana masuk, verifikasi dengan nomor referensi transaksi."
        :"Tidak ada pembayaran tercatat."}</p>}</Panel>

      {paid&&item.invitationId&&item.productionStatus!=="CANCELLED"&&<ManualOrderEditor key={item.id} order={item} onChanged={resource.reload}
        onPublish={canPublish?()=>setDialog({kind:"publish"}):null}/>}

      <Panel title="Undangan" actions={item.publicUrl?<Badge tone="green">Terbit</Badge>:null}>
        <div className="ta-live-stack">
          {item.publicUrl&&<div className="ta-live-banner" role="status">
            <p><strong>Link undangan:</strong> <a className="ta-inline-link" href={item.publicUrl} target="_blank" rel="noreferrer">{item.publicUrl}</a></p>
            <div className="ta-record-actions">
              <a className="ta-btn ta-btn-primary" href={item.publicUrl} target="_blank" rel="noreferrer">Buka undangan</a>
              <CopyButton value={item.publicUrl} label="Salin link"/>
              <a className="ta-btn ta-btn-outline" href={sendLink} target="_blank" rel="noreferrer">Kirim link via WhatsApp</a>
            </div></div>}
          <KeyValues items={[
            ["Undangan",item.invitationId?<ActionLink key="inv" variant="ghost" href={adminHref("invitations",item.invitationId)}>{item.slug??"Draf (belum terbit)"}</ActionLink>:"Dibuat setelah pembayaran diverifikasi"],
            ["Batas aktivasi",formatDate(item.activationDeadline)],["Terbit",formatDate(item.firstPublishedAt)],["Berakhir",formatDate(item.expiredAt)],
            ["Persetujuan pelanggan",item.approvedAt
              ?formatDate(item.approvedAt)+" · "+(item.approvedByName??"admin")+(item.approvalNote?" — "+item.approvalNote:""):"Tidak dicatat (opsional)"],
          ]}/>
          {canPublish&&<div className="ta-record-actions"><Button variant="primary" onClick={()=>setDialog({kind:"publish"})}>
            {item.productionStatus==="PUBLISHED"?"Terbitkan ulang":"Terbitkan"}</Button></div>}
          {paid&&open&&<ReviewLink order={item}/>}
          {paid&&open&&(steps[item.productionStatus]??[]).length>0&&<details className="ta-live-details">
            <summary>Langkah tinjauan pelanggan (opsional)</summary>
            <div className="ta-record-actions">{(steps[item.productionStatus]??[]).map(step=><Button key={step[0]}
              onClick={()=>setDialog({kind:"advance",step})}>{step[1]}</Button>)}</div>
          </details>}
        </div>
      </Panel>

      <Panel title="Riwayat">{item.events.length?<DataTable rows={item.events} columns={[
        {label:"Kejadian",render:event=>eventLabels[event.eventType]??event.eventType},
        {label:"Status",render:event=>event.oldState||event.newState
          ?(productionStates[event.oldState]?.[0]??event.oldState??"—")+" → "+(productionStates[event.newState]?.[0]??event.newState??"—"):"—"},
        {label:"Catatan",render:event=>event.reason??"—"},
        {label:"Oleh",render:event=>event.actorName??"admin"},
        {label:"Waktu",render:event=>formatDate(event.createdAt)},
      ]}/>:<p className="ta-muted">Belum ada riwayat.</p>}</Panel>
    </>}
    {dialog?.kind==="verify"&&order&&<VerifyPayment order={order} close={close} done={done}/>}
    {dialog?.kind==="advance"&&order&&<Advance order={order} step={dialog.step} close={close} done={done}/>}
    {dialog?.kind==="publish"&&order&&<Publish order={order} close={close} done={done}/>}
    {dialog?.kind==="cancel"&&order&&<CancelOrder order={order} close={close} done={done}/>}
  </DetailPage>;
}
