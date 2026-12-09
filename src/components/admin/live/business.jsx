"use client";
import { useState } from "react";
import { z } from "zod";
import { adminHref } from "@/lib/admin/config";
import { ManagedForm, field } from "../forms";
import { Modal, useFeedback } from "../interactions";
import { ActionLink, Badge, Button, KeyValues, PageHeader, Panel } from "../ui";
import { adminRequest, useAdminResource } from "./request";
import {
  DataTable, Pager, ReasonDialog, ResourceState, formatDate, formatMoney, inputDecimal, inputWib, wibInput,
} from "./common";
import { SearchBar, useList } from "./products";

const orderStates = { PENDING:["Menunggu bayar","amber"], PAID:["Lunas","green"], FAILED:["Gagal","red"], EXPIRED:["Kedaluwarsa","gray"],
  CANCELLED:["Dibatalkan","gray"], REFUNDED:["Dikembalikan","teal"] };
const paymentStates = { PENDING:["Menunggu","amber"], VERIFIED:["Terverifikasi","green"], FAILED:["Gagal","red"], EXPIRED:["Kedaluwarsa","gray"],
  CANCELLED:["Dibatalkan","gray"], REFUNDED:["Dikembalikan","teal"] };
const invitationStates = { DRAFT:["Menunggu aktivasi","gray"], ACTIVE:["Aktif","green"], EXPIRED:["Kedaluwarsa","amber"],
  REVOKED:["Dicabut (refund)","red"], PURGED:["Data dihapus","gray"] };
const refundStates = { REQUESTED:["Diminta","amber"], APPROVED:["Disetujui","teal"], REJECTED:["Ditolak","red"],
  PROCESSING:["Diproses gateway","teal"], COMPLETED:["Selesai","green"], FAILED:["Gagal","red"] };
const orderTypes = { PURCHASE:"Pembelian", EXTENSION:"Perpanjangan" };

export function State({ states, value }) {
  const [label,tone]=states[value]??[value,"gray"];
  return <Badge tone={tone}>{label}</Badge>;
}

function StatusFilter({ states, list, label }) {
  return <select aria-label={label} value={list.filters.status??""} onChange={event=>list.filter({status:event.target.value})}>
    <option value="">Semua status</option>{Object.entries(states).map(([key,[text]])=><option key={key} value={key}>{text}</option>)}
  </select>;
}

function SortFilter({ list, name }) {
  return <select aria-label="Urutan" value={list.filters.sort??"newest"} onChange={event=>list.filter({sort:event.target.value})}>
    <option value="newest">Terbaru</option><option value="oldest">Terlama</option><option value="name">{name}</option>
  </select>;
}

export function ListPage({ title, description, list, placeholder, empty, columns, children }) {
  return <div className="ta-page">
    <PageHeader title={title} description={description}/>
    <Panel title={"Daftar "+title.toLowerCase()}>
      <div className="ta-live-stack">
        <SearchBar onSearch={search=>list.filter({search})} placeholder={placeholder}>{children}</SearchBar>
        <ResourceState resource={list.resource} empty={empty}>
          <DataTable columns={columns} rows={list.resource.data??[]}/>
          <Pager meta={list.resource.meta} onPage={list.page}/>
        </ResourceState>
      </div>
    </Panel>
  </div>;
}

const total = row => row.discount && row.discount!=="0"
  ? <span>{formatMoney(row.amount)} <small className="ta-muted">(diskon {formatMoney(row.discount)}{row.voucherCode?" · "+row.voucherCode:""})</small></span>
  : formatMoney(row.amount);

export function LiveOrders() {
  const list=useList("orders");
  return <ListPage title="Pesanan" description="Pesanan nyata dari checkout. Harga, diskon, dan paket adalah snapshot saat pesanan dibuat."
    list={list} placeholder="Cari nomor pesanan, template, atau email" empty="Belum ada pesanan" columns={[
      {label:"Pesanan",render:row=><ActionLink variant="ghost" href={adminHref("orders",row.id)}>{row.reference}</ActionLink>},
      {label:"Pelanggan",render:row=>row.customerEmail??"—"},
      {label:"Template · paket",render:row=>row.templateName+" · "+row.bundleName},
      {label:"Jenis",render:row=>orderTypes[row.type]},
      {label:"Total",render:total},
      {label:"Status",render:row=><State states={orderStates} value={row.status}/>},
      {label:"Dibuat",render:row=>formatDate(row.createdAt)},
    ]}>
    <StatusFilter states={orderStates} list={list} label="Status pesanan"/>
    <select aria-label="Jenis pesanan" value={list.filters.type??""} onChange={event=>list.filter({type:event.target.value})}>
      <option value="">Semua jenis</option><option value="PURCHASE">Pembelian</option><option value="EXTENSION">Perpanjangan</option>
    </select>
    <SortFilter list={list} name="Nomor pesanan"/>
  </ListPage>;
}

const paymentColumns = [
  {label:"Transaksi",render:row=>row.transactionId??"—"},
  {label:"Metode",render:row=>row.method??"—"},
  {label:"Status gateway",render:row=>row.gatewayStatus??"—"},
  {label:"Status",render:row=><State states={paymentStates} value={row.status}/>},
  {label:"Nominal",render:row=>formatMoney(row.amount)},
  {label:"Diverifikasi",render:row=>formatDate(row.verifiedAt)},
];

// Snap sessions of an order (attempt reference = Midtrans order_id). Status is the local attempt state; the gateway
// status is the last one read from Midtrans.
const attemptStates = { CREATING:["Disiapkan","amber"], AMBIGUOUS:["Belum pasti","amber"], OPEN:["Terbuka","teal"], SETTLED:["Dibayar","green"],
  EXPIRED:["Kedaluwarsa","gray"], CANCELLED:["Dibatalkan","gray"], FAILED:["Gagal","red"] };
const attemptColumns = [
  {label:"Order ID Midtrans",render:row=>row.reference},
  {label:"Status",render:row=><State states={attemptStates} value={row.status}/>},
  {label:"Status gateway",render:row=>row.gatewayStatus??"—"},
  {label:"Nominal",render:row=>formatMoney(row.amount)},
  {label:"Dibuat",render:row=>formatDate(row.createdAt)},
  {label:"Terakhir dicek",render:row=>formatDate(row.lastCheckedAt)},
];

const chainColumns = [
  {label:"Pesanan",render:row=>row.current?<strong>{row.reference} (ini)</strong>
    :<ActionLink variant="ghost" href={adminHref("orders",row.id)}>{row.reference}</ActionLink>},
  {label:"Status",render:row=><State states={orderStates} value={row.status}/>},
  {label:"Total",render:row=>formatMoney(row.amount)},
  {label:"Dibuat",render:row=>formatDate(row.createdAt)},
];

const refundColumns = [
  {label:"Pesanan",render:row=><ActionLink variant="ghost" href={adminHref("refunds",row.id)}>{row.orderRef}</ActionLink>},
  {label:"Pelanggan",render:row=>row.customerEmail??"—"},
  {label:"Dibayar",render:row=>formatMoney(row.paidAmount)},
  {label:"Diminta",render:row=>formatMoney(row.requestedAmount)},
  {label:"Disetujui",render:row=>formatMoney(row.approvedAmount)},
  {label:"Status",render:row=><State states={refundStates} value={row.status}/>},
  {label:"Diajukan",render:row=>formatDate(row.createdAt)},
];

// children: one render function for the loaded record, optionally followed by other nodes (dialogs). JSX passes
// several children as an array, so the function is picked out instead of calling children directly.
// Copies text; falls back to a hidden textarea where the Clipboard API is blocked (http, older browsers, iframes).
export async function copyText(value) {
  try { await navigator.clipboard.writeText(value); return true; }
  catch {
    const area=document.createElement("textarea");
    area.value=value; area.setAttribute("readonly",""); area.style.position="fixed"; area.style.opacity="0";
    document.body.appendChild(area); area.select();
    let copied=false;
    try { copied=document.execCommand("copy"); } catch { copied=false; }
    area.remove();
    return copied;
  }
}

// Full public link of a live invitation (customer domain), ready to open, copy or send.
export function PublicLink({ url, whatsapp, name }) {
  const notify=useFeedback();
  const number=String(whatsapp??"").replace(/\D/g,"");
  const send=number&&"https://wa.me/"+number+"?text="+encodeURIComponent((name?"Halo "+name+", u":"U")+"ndangan Anda sudah terbit: "+url);
  return <div className="ta-live-banner" role="status">
    <p><strong>Link undangan:</strong> <a className="ta-inline-link" href={url} target="_blank" rel="noreferrer">{url}</a></p>
    <div className="ta-record-actions">
      <a className="ta-btn ta-btn-primary" href={url} target="_blank" rel="noreferrer">Buka undangan</a>
      <Button onClick={async()=>{ if(await copyText(url)) notify("Link disalin: "+url); else window.prompt("Salin link:",url); }}>Salin link</Button>
      {send&&<a className="ta-btn ta-btn-outline" href={send} target="_blank" rel="noreferrer">Kirim link via WhatsApp</a>}
    </div>
  </div>;
}

export function DetailPage({ title, back, resource, actions, children }) {
  const parts=Array.isArray(children)?children:[children];
  const render=parts.find(part=>typeof part==="function");
  const rest=parts.filter(part=>typeof part!=="function");
  return <div className="ta-page">
    <PageHeader title={title}><ActionLink href={back}>Kembali</ActionLink>{actions}</PageHeader>
    <ResourceState resource={resource}>{resource.data&&render?.(resource.data)}</ResourceState>
    {rest}
  </div>;
}

export function LiveOrderDetail({ id }) {
  const resource=useAdminResource("orders/"+encodeURIComponent(id));
  const [applying,setApplying]=useState(false);
  const notify=useFeedback();
  const row=resource.data;
  return <DetailPage title={row?"Pesanan "+row.reference:"Pesanan"} back="/admin/orders" resource={resource}
    actions={row?.extensionPending&&<Button variant="primary" onClick={()=>setApplying(true)}>Terapkan perpanjangan</Button>}>
    {order=><>
      {order.extensionPending&&<p className="ta-live-banner" role="status"><Badge tone="amber">Perlu tindakan</Badge> Perpanjangan sudah dibayar tetapi belum
        diterapkan, biasanya karena undangan sedang tidak memenuhi syarat saat pembayaran masuk. Terapkan setelah kendalanya selesai.</p>}
      <Panel title="Ringkasan" actions={<State states={orderStates} value={order.status}/>}><KeyValues items={[
        ["Jenis",orderTypes[order.type]],["Pelanggan",order.customerEmail],["Template",order.templateName],["Paket",order.bundleName],
        ["Harga",formatMoney(order.price)],["Diskon",formatMoney(order.discount)+(order.voucherCode?" · "+order.voucherCode:"")],
        ["Total dibayar",formatMoney(order.amount)],["Dibuat",formatDate(order.createdAt)],["Lunas",formatDate(order.paidAt)],
        ["Asal",order.fromCart?"Keranjang":order.type==="EXTENSION"?"Perpanjangan undangan":"Langsung (sebelum keranjang)"],
        ["Batas refund 80%",order.type==="PURCHASE"?formatMoney(order.refundEligibleAmount):"Tidak dapat direfund"],
        ["Undangan",order.invitation?<ActionLink variant="ghost" href={adminHref("invitations",order.invitation.id)}>{order.invitation.slug??"Belum terbit"}</ActionLink>:"—"],
        ["Perpanjangan",order.extension?formatDate(order.extension.previousExpiredAt)+" → "+formatDate(order.extension.newExpiredAt)
          +(order.extension.manual?" (manual)":""):order.type==="EXTENSION"?"Belum diterapkan":"—"],
      ]}/></Panel>
      <Panel title="Pembayaran">{order.payments.length?<DataTable rows={order.payments} columns={paymentColumns}/>:<p className="ta-muted">Belum ada pembayaran.</p>}</Panel>
      <Panel title="Percobaan pembayaran (sesi Snap)">{order.attempts?.length?<DataTable rows={order.attempts} columns={attemptColumns}/>
        :<p className="ta-muted">Pelanggan belum membuka pembayaran.</p>}</Panel>
      {order.retryChain?.length>0&&<Panel title="Rantai bayar ulang"><p className="ta-muted">Pesanan yang dibayar ulang tetap tersimpan;
        setiap pesanan baru punya order ID dan sesi Snap sendiri.</p><DataTable rows={order.retryChain} columns={chainColumns}/></Panel>}
      <Panel title="Refund">{order.refunds.length?<DataTable rows={order.refunds} columns={refundColumns}/>:<p className="ta-muted">Tidak ada permintaan refund.</p>}</Panel>
    </>}
    {applying&&<ReasonDialog title="Terapkan perpanjangan?" action="Terapkan" close={()=>setApplying(false)} confirm={async reason=>{
      await adminRequest("orders/"+row.id+"/apply-extension",{method:"POST",body:{reason}});
      notify("Perpanjangan diterapkan.");
      setApplying(false);
      resource.reload();
    }}><p>Masa aktif undangan bertambah sesuai durasi paket awal, dihitung dari tanggal berakhir atau dari sekarang bila undangan sudah kedaluwarsa.</p></ReasonDialog>}
  </DetailPage>;
}

export function LivePayments() {
  const list=useList("payments");
  return <ListPage title="Pembayaran" description="Catatan pembayaran dari gateway. Hanya pembayaran yang lolos verifikasi server yang berstatus Terverifikasi."
    list={list} placeholder="Cari ID transaksi, metode, atau pesanan" empty="Belum ada pembayaran" columns={[
      {label:"Pesanan",render:row=><ActionLink variant="ghost" href={adminHref("orders",row.orderId)}>{row.orderRef}</ActionLink>},
      {label:"Pelanggan",render:row=>row.customerEmail??"—"},...paymentColumns,
    ]}>
    <StatusFilter states={paymentStates} list={list} label="Status pembayaran"/>
    <SortFilter list={list} name="ID transaksi"/>
  </ListPage>;
}

export function LiveInvitations() {
  const list=useList("invitations");
  return <ListPage title="Undangan" description="Status hak pakai undangan. Isi personalisasi pelanggan tidak ditampilkan di panel admin."
    list={list} placeholder="Cari slug atau email" empty="Belum ada undangan" columns={[
      {label:"Undangan",render:row=><ActionLink variant="ghost" href={adminHref("invitations",row.id)}>{row.slug??"Belum terbit"}</ActionLink>},
      {label:"Pelanggan",render:row=>row.customerEmail??"—"},
      {label:"Template · paket",render:row=>(row.templateName??"—")+" · "+(row.bundleName??"—")},
      {label:"Status",render:row=><span className="ta-record-actions"><State states={invitationStates} value={row.status}/>
        {row.isPublished&&<Badge tone="green">Terbit</Badge>}{row.deletedAt&&<Badge tone="red">Trash</Badge>}</span>},
      {label:"Batas aktivasi / berakhir",render:row=>row.firstPublishedAt?"Berakhir "+formatDate(row.expiredAt):"Aktivasi "+formatDate(row.activationDeadline)},
      {label:"Jadwal hapus",render:row=>formatDate(row.purgeAt)},
    ]}>
    <StatusFilter states={invitationStates} list={list} label="Status undangan"/>
    <SortFilter list={list} name="Slug"/>
  </ListPage>;
}

const deadlineSchema=z.object({deadline:inputWib,reason:z.string().trim().min(1,"Isi alasan.").max(500)});

export function LiveInvitationDetail({ id }) {
  const resource=useAdminResource("invitations/"+encodeURIComponent(id));
  const [extending,setExtending]=useState(false);
  const notify=useFeedback();
  const row=resource.data;
  return <DetailPage title={row?"Undangan "+(row.slug??"belum terbit"):"Undangan"} back="/admin/invitations" resource={resource}
    actions={row?.canExtendActivation&&<Button variant="primary" onClick={()=>setExtending(true)}>Perpanjang batas aktivasi</Button>}>
    {invitation=><>
      {invitation.publicUrl&&<PublicLink url={invitation.publicUrl}/>}
      <Panel title="Status" actions={<State states={invitationStates} value={invitation.status}/>}><KeyValues items={[
        ["Pelanggan",invitation.customerEmail],["Template",invitation.templateName],["Paket",invitation.bundleName],
        ["Terbit sekarang",invitation.isPublished?"Ya":"Tidak"],["Batas aktivasi",formatDate(invitation.activationDeadline)],
        ["Aktivasi kedaluwarsa",formatDate(invitation.activationExpiredAt)],["Pertama terbit",formatDate(invitation.firstPublishedAt)],
        ["Berakhir",formatDate(invitation.expiredAt)],["Dicabut",formatDate(invitation.revokedAt)],["Masuk Trash",formatDate(invitation.deletedAt)],
        ["Jadwal hapus data",formatDate(invitation.purgeAt)],["Data dihapus",formatDate(invitation.purgedAt)],
        ["Media",invitation.media.photos+" foto · "+invitation.media.music+" musik"],
      ]}/></Panel>
      <Panel title="Pesanan terkait"><DataTable rows={invitation.orders} columns={[
        {label:"Pesanan",render:item=><ActionLink variant="ghost" href={adminHref("orders",item.id)}>{item.reference}</ActionLink>},
        {label:"Jenis",render:item=>orderTypes[item.type]},{label:"Total",render:total},
        {label:"Status",render:item=><State states={orderStates} value={item.status}/>},{label:"Dibuat",render:item=>formatDate(item.createdAt)},
      ]}/></Panel>
      <Panel title="Riwayat perpanjangan">{invitation.extensions.length?<DataTable rows={invitation.extensions.map(item=>({...item,id:item.orderId}))} columns={[
        {label:"Sebelum",render:item=>formatDate(item.previousExpiredAt)},{label:"Sesudah",render:item=>formatDate(item.newExpiredAt)},
        {label:"Cara",render:item=>item.manual?"Manual · "+(item.adminEmail??"admin"):"Otomatis setelah bayar"},
        {label:"Alasan",render:item=>item.reason??"—"},{label:"Waktu",render:item=>formatDate(item.appliedAt)},
      ]}/>:<p className="ta-muted">Belum ada perpanjangan.</p>}</Panel>
    </>}
    {extending&&row&&<Modal open={true} onChange={open=>{if(!open)setExtending(false);}} title="Perpanjang batas aktivasi"
      description={"Batas saat ini "+formatDate(row.activationDeadline)+". Undangan kembali menunggu aktivasi dan jadwal hapus dibatalkan."}>
      <ManagedForm fields={[field("deadline","Batas aktivasi baru (WIB)","datetime"),field("reason","Alasan","textarea",{wide:true})]}
        schema={deadlineSchema} defaults={{deadline:wibInput(row.activationDeadline),reason:""}} cancel={()=>setExtending(false)}
        submitLabel="Perpanjang" submit={async input=>{
          await adminRequest("invitations/"+row.id+"/activation-deadline",{method:"POST",body:input});
          notify("Batas aktivasi diperpanjang.");
          setExtending(false);
          resource.reload();
        }}/>
    </Modal>}
  </DetailPage>;
}

export function LiveRefunds() {
  const list=useList("refunds",{status:"REQUESTED"});
  return <ListPage title="Refund" description="Refund maksimal 80% dari nominal dibayar, dibulatkan ke bawah. Undangan yang sudah pernah terbit dan pesanan perpanjangan tidak dapat direfund."
    list={list} placeholder="Cari pesanan, alasan, atau email" empty="Tidak ada refund dengan filter ini" columns={refundColumns}>
    <StatusFilter states={refundStates} list={list} label="Status refund"/>
    <SortFilter list={list} name="Nomor pesanan"/>
  </ListPage>;
}

function ApproveRefund({ refund, close, onDone }) {
  const notify=useFeedback();
  const schema=z.object({amount:inputDecimal.refine(value=>BigInt(value)>0n&&BigInt(value)<=BigInt(refund.requestedAmount),
    "Maksimal "+formatMoney(refund.requestedAmount)+"."),reason:z.string().trim().min(1,"Isi alasan.").max(500)});
  return <Modal open={true} onChange={open=>{if(!open)close();}} title={"Setujui refund "+refund.orderRef+"?"}
    description="Setelah disetujui, refund diproses lewat gateway pembayaran. Undangan dicabut ketika refund selesai.">
    <ManagedForm fields={[field("amount","Nominal disetujui (Rp)",undefined,{note:"Maksimal nominal yang diminta: "+formatMoney(refund.requestedAmount)+"."}),
      field("reason","Alasan","textarea",{wide:true})]} schema={schema} defaults={{amount:refund.requestedAmount,reason:""}} cancel={close}
      submitLabel="Setujui" submit={async input=>{
        await adminRequest("refunds/"+refund.id+"/review",{method:"POST",body:{approve:true,...input}});
        notify("Refund disetujui.");
        close();
        onDone();
      }}/>
  </Modal>;
}

export function LiveRefundDetail({ id }) {
  const resource=useAdminResource("refunds/"+encodeURIComponent(id));
  const [mode,setMode]=useState(null);
  const notify=useFeedback();
  const row=resource.data;
  const open=row?.status==="REQUESTED";
  return <DetailPage title={row?"Refund "+row.orderRef:"Refund"} back="/admin/refunds" resource={resource}
    actions={open&&<><Button variant="primary" disabled={row.invitationPublished} onClick={()=>setMode("approve")}>Setujui</Button>
      <Button variant="danger" onClick={()=>setMode("reject")}>Tolak</Button></>}>
    {refund=><>
      {open&&refund.invitationPublished&&<p className="ta-live-banner" role="status"><Badge tone="red">Tidak dapat disetujui</Badge> Undangan sudah
        pernah terbit setelah permintaan dibuat. Tolak permintaan ini dengan alasan.</p>}
      <Panel title="Permintaan" actions={<State states={refundStates} value={refund.status}/>}><KeyValues items={[
        ["Pesanan",<ActionLink key="order" variant="ghost" href={adminHref("orders",refund.orderId)}>{refund.orderRef}</ActionLink>],
        ["Pelanggan",refund.customerEmail],["Template",refund.templateName],["Dibayar",formatMoney(refund.paidAmount)],
        ["Diminta",formatMoney(refund.requestedAmount)],["Alasan pelanggan",refund.reason],["Diajukan",formatDate(refund.createdAt)],
        ["Disetujui",formatMoney(refund.approvedAmount)],["Ditinjau oleh",refund.reviewerEmail],["Ditinjau",formatDate(refund.reviewedAt)],
        ["Catatan admin",refund.reviewReason],["Referensi gateway",refund.gatewayReference],["Selesai",formatDate(refund.processedAt)],
      ]}/></Panel>
    </>}
    {mode==="approve"&&row&&<ApproveRefund refund={row} close={()=>setMode(null)} onDone={resource.reload}/>}
    {mode==="reject"&&row&&<ReasonDialog title={"Tolak refund "+row.orderRef+"?"} action="Tolak refund" close={()=>setMode(null)} confirm={async reason=>{
      await adminRequest("refunds/"+row.id+"/review",{method:"POST",body:{approve:false,reason}});
      notify("Refund ditolak.");
      setMode(null);
      resource.reload();
    }}><p>Alasan penolakan tercatat di log audit.</p></ReasonDialog>}
  </DetailPage>;
}

const customerStates = { ACTIVE:["Aktif","green"], SUSPENDED:["Ditangguhkan","red"] };

// Customers and the templates they bought (paid purchase orders). Personalization content is never shown.
export function LiveCustomers() {
  const list=useList("customers");
  return <ListPage title="Pelanggan" description="Akun pelanggan dan template yang sudah mereka beli. Pembelian dihitung setelah pembayaran terverifikasi."
    list={list} placeholder="Cari nama, email, atau template" empty="Belum ada pelanggan" columns={[
      {label:"Pelanggan",render:row=><ActionLink variant="ghost" href={adminHref("customers",row.id)}>{row.name||row.email}</ActionLink>},
      {label:"Email",render:row=>row.email??"—"},
      {label:"Template dibeli",render:row=>row.templates.length?row.templates.join(", "):<span className="ta-muted">Belum membeli</span>},
      {label:"Pembelian",render:row=>row.purchases+(row.refunded?" · "+row.refunded+" refund":"")},
      {label:"Undangan aktif",render:row=>row.activeInvitations},
      {label:"Total dibayar",render:row=>formatMoney(row.totalPaid)},
      {label:"Status",render:row=><State states={customerStates} value={row.status}/>},
      {label:"Terdaftar",render:row=>formatDate(row.createdAt)},
    ]}>
    <select aria-label="Pembelian" value={list.filters.buyer??""} onChange={event=>list.filter({buyer:event.target.value})}>
      <option value="">Semua pelanggan</option><option value="true">Sudah membeli</option><option value="false">Belum membeli</option>
    </select>
    <StatusFilter states={customerStates} list={list} label="Status akun"/>
    <SortFilter list={list} name="Nama"/>
  </ListPage>;
}

export function LiveCustomerDetail({ id }) {
  const resource=useAdminResource("customers/"+encodeURIComponent(id));
  const row=resource.data;
  return <DetailPage title={row?row.name||row.email:"Pelanggan"} back="/admin/customers" resource={resource}>
    {customer=><>
      <Panel title="Profil" actions={<State states={customerStates} value={customer.status}/>}><KeyValues items={[
        ["Nama",customer.name||"—"],["Email",customer.email],["Nomor HP",customer.phone||"—"],["Terdaftar",formatDate(customer.createdAt)],
        ["Template dibeli",customer.purchases+(customer.refunded?" (+"+customer.refunded+" dikembalikan)":"")],
        ["Undangan aktif",customer.activeInvitations],["Total dibayar",formatMoney(customer.totalPaid)],["Pesanan terakhir",formatDate(customer.lastOrderAt)],
      ]}/></Panel>
      <Panel title="Template yang dibeli">{customer.purchases.length?<DataTable rows={customer.purchases} columns={[
        {label:"Template · paket",render:item=>item.templateName+" · "+item.bundleName},
        {label:"Pesanan",render:item=><ActionLink variant="ghost" href={adminHref("orders",item.id)}>{item.reference}</ActionLink>},
        {label:"Status pesanan",render:item=><State states={orderStates} value={item.status}/>},
        {label:"Undangan",render:item=>item.invitation
          ?<span className="ta-record-actions"><ActionLink variant="ghost" href={adminHref("invitations",item.invitation.id)}>{item.invitation.slug??"Belum terbit"}</ActionLink>
            <State states={invitationStates} value={item.invitation.status}/></span>:"—"},
        {label:"Total",render:total},
        {label:"Dibeli",render:item=>formatDate(item.paidAt??item.createdAt)},
      ]}/>:<p className="ta-muted">Pelanggan ini belum membeli template.</p>}</Panel>
      <Panel title="Semua pesanan">{customer.orders.length?<DataTable rows={customer.orders} columns={[
        {label:"Pesanan",render:item=><ActionLink variant="ghost" href={adminHref("orders",item.id)}>{item.reference}</ActionLink>},
        {label:"Jenis",render:item=>orderTypes[item.type]},
        {label:"Template · paket",render:item=>item.templateName+" · "+item.bundleName},
        {label:"Total",render:total},
        {label:"Status",render:item=><State states={orderStates} value={item.status}/>},
        {label:"Dibuat",render:item=>formatDate(item.createdAt)},
      ]}/>:<p className="ta-muted">Belum ada pesanan.</p>}</Panel>
    </>}
  </DetailPage>;
}
