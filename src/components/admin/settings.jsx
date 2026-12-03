"use client";

import { useState } from "react";
import { z } from "zod";
import { useAdminData } from "@/lib/admin/state";
import { logPasswordSimulation, saveSettings } from "@/lib/admin/service";
import { settingsSchemas } from "@/lib/admin/validation";
import { Button, KeyValues, PageHeader, Panel, Badge } from "./ui";
import { ConfirmDialog, CopyButton, Tabs, useFeedback } from "./interactions";
import { field, FileUpload, ManagedForm } from "./forms";
import { readPreview } from "./template-wizard";

const settingsTabs = [["general", "Umum"], ["payment", "Pembayaran"], ["storage", "Penyimpanan"], ["security", "Keamanan"], ["notifications", "Notifikasi"]];
const fields = {
  general: [field("platform", "Nama platform"), field("email", "Email kontak", "email"), field("support", "Kontak dukungan", "email"),
    field("language", "Bahasa", "select", { choices: [["id", "Bahasa Indonesia"], ["en", "English"]] }),
    field("timezone", "Zona waktu", "select", { choices: [["Asia/Jakarta", "WIB · Asia/Jakarta"], ["Asia/Makassar", "WITA · Asia/Makassar"], ["Asia/Jayapura", "WIT · Asia/Jayapura"]] }),
    field("logo", "Jalur logo")],
  payment: [field("paymentEnvironment", "Lingkungan simulasi", "select", { choices: [["sandbox", "Sandbox"], ["production", "Produksi (simulasi tampilan)"]] }), field("webhook", "Endpoint webhook")],
  storage: [field("bucket", "Nama bucket simulasi")],
  security: [field("admin", "Nama admin"), field("adminEmail", "Email admin", "email")],
  notifications: [field("paymentAlerts", "Pembayaran", "check"), field("refundAlerts", "Refund", "check"), field("storageAlerts", "Pembersihan penyimpanan", "check"), field("expiryAlerts", "Undangan kedaluwarsa", "check")],
};
const passwordSchema = z.object({ password: z.string().min(8, "Minimal 8 karakter."), confirmation: z.string() })
  .refine((value) => value.password === value.confirmation, { path: ["confirmation"], message: "Kata sandi tidak sama." });

function Security({ data, transact }) {
  const notify = useFeedback();
  const [revoke, setRevoke] = useState("");
  const [passwordForm, setPasswordForm] = useState(0);
  return <div className="ta-split">
    <Panel title="Simulasi ganti kata sandi" description="Gunakan nilai contoh untuk mencoba validasi bidang.">
      <ManagedForm key={passwordForm} schema={passwordSchema} fields={[field("password", "Kata sandi contoh", "password"), field("confirmation", "Konfirmasi kata sandi", "password")]}
        defaults={{ password: "", confirmation: "" }} submitLabel="Simulasikan perubahan" submit={() => {
          const result = transact(logPasswordSimulation);
          if (!result.ok) return result.message;
          setPasswordForm(passwordForm + 1); notify("Simulasi perubahan berhasil.");
        }} />
    </Panel>
    <Panel title="Sesi & Keamanan"><KeyValues items={[["Autentikasi dua faktor", <Badge key="two-factor" tone="gray">Antarmuka simulasi</Badge>]]} />
      <ul className="ta-faq-list">{data.settings.sessions.map((session) => <li key={session.id}><strong>{session.name}</strong>
        {session.current ? <Badge tone="green">Sesi ini</Badge> : <Button onClick={() => setRevoke(session.id)}>Akhiri sesi</Button>}</li>)}</ul>
    </Panel>
    <ConfirmDialog open={!!revoke} onChange={(open) => { if (!open) setRevoke(""); }} title="Akhiri sesi simulasi?" danger action="Akhiri sesi" onConfirm={(reason) => {
      const result = transact((current) => saveSettings(current, { sessions: current.settings.sessions.filter((item) => item.id !== revoke || item.current) }, reason));
      if (!result.ok) return result.message;
      notify(result.message); setRevoke("");
    }} />
  </div>;
}

export function SettingsPage() {
  const { data, transact } = useAdminData();
  const notify = useFeedback();
  const [tab, setTab] = useState("general");
  const [logo, setLogo] = useState("");
  return <div className="ta-page">
    <PageHeader title="Pengaturan" description="Kelola preferensi platform dan akun Super Admin simulasi." />
    <Tabs label="Bagian pengaturan" items={settingsTabs} value={tab} onChange={setTab} />
    <Panel title={settingsTabs.find(([key]) => key === tab)?.[1]}>
      {tab === "general" && <div className="ta-content-upload"><FileUpload label="Pilih logo sendiri" accept="image/jpeg,image/png,image/webp" files={logo ? ["Logo dipilih"] : []} onChange={async ([file]) => {
        try { setLogo(await readPreview(file)); } catch (error) { notify(error.message, false); }
      }} />{logo && <Button onClick={() => setLogo("")}>Batalkan pilihan logo</Button>}</div>}
      {tab === "payment" && <KeyValues items={[["Midtrans Snap", <Badge key="provider" tone="teal">Simulasi</Badge>], ["Kredensial", "••••••••"], ["Webhook", <span key="webhook" className="ta-inline-group"><code>{data.settings.webhook}</code><CopyButton value={data.settings.webhook} /></span>]]} />}
      {tab === "storage" && <KeyValues items={[["Penyedia", "Cloudflare R2 · simulasi"], ["Status koneksi", <Badge key="storage-connection" tone="gray">Mode lokal</Badge>], ["Objek demo", data.media.length]]} />}
      <ManagedForm key={tab} fields={fields[tab]} schema={settingsSchemas[tab]} defaults={{ ...data.settings, logo: data.settings.logo.startsWith("data:") ? "" : data.settings.logo }}
        submitLabel="Simpan perubahan" submit={(values) => {
          const result = transact((current) => saveSettings(current, { ...values, ...(tab === "general" && (logo || !values.logo && current.settings.logo.startsWith("data:")) ? { logo: logo || current.settings.logo } : {}) }));
          if (!result.ok) return result.message;
          notify(result.message);
        }} />
    </Panel>
    {tab === "security" && <Security data={data} transact={transact} />}
    {tab === "general" && <Panel title="Kebijakan Operasional"><KeyValues items={[
      ["Paket Basic", "7 hari aktif sejak publikasi pertama dan maksimal 4 foto pada paket demo awal."],
      ["Hak undangan", "Satu pembelian template yang terbayar memberikan satu undangan."],
      ["Retensi", "30 hari setelah kedaluwarsa atau masuk sampah."],
      ["Refund sebelum publikasi", "80% dari pembayaran yang memenuhi syarat."],
      ["Refund setelah publikasi", "Perlu peninjauan kebijakan."],
    ]} /></Panel>}
  </div>;
}
