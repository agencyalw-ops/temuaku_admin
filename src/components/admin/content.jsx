"use client";

import Image from "next/image";
import { Plus, Trash2 } from "lucide-react";
import { useState } from "react";
import { LiveCollection, LiveMobileFeatured, Simulation } from "./live/operations";
import { adminMedia, resolveAdminMedia } from "@/lib/admin/media";
import { byId } from "@/lib/admin/format";
import { saveContent } from "@/lib/admin/service";
import { contentSchemas } from "@/lib/admin/validation";
import { useAdminData } from "@/lib/admin/state";
import { field, FileUpload, ManagedForm } from "./forms";
import { ConfirmDialog, Modal, Tabs, useFeedback } from "./interactions";
import { readPreview } from "./template-wizard";
import { Button, IconButton, PageHeader, Panel } from "./ui";

const tabs = [["hero", "Hero beranda"], ["collection", "Koleksi pilihan"], ["mobile", "Unggulan mobile"], ["banner", "Banner promosi"], ["faq", "FAQ"], ["footer", "Footer"]];

function Faq({ data, transact }) {
  const notify = useFeedback();
  const [editing, setEditing] = useState("");
  const [removing, setRemoving] = useState("");
  const selected = byId(data.content.faq, editing);

  return <Panel title="Pertanyaan Umum" actions={<Button variant="primary" onClick={() => setEditing("new")}><Plus size={17} /> Tambah FAQ</Button>}>
    <ul className="ta-faq-list">{data.content.faq.map((item) => <li key={item.id}><div><strong>{item.question}</strong><p>{item.answer}</p></div>
      <Button onClick={() => setEditing(item.id)}>Edit</Button><IconButton aria-label={"Hapus " + item.question} onClick={() => setRemoving(item.id)}><Trash2 size={17} /></IconButton>
    </li>)}</ul>
    <Modal open={!!editing} onChange={(open) => { if (!open) setEditing(""); }} title={selected ? "Edit FAQ" : "Tambah FAQ"}>
      <ManagedForm key={editing} fields={[field("question", "Pertanyaan", "text", { wide: true }), field("answer", "Jawaban", "textarea", { wide: true })]}
        schema={contentSchemas.faq} defaults={selected ?? { question: "", answer: "" }} cancel={() => setEditing("")} submit={(value) => {
          const result = transact((current) => {
            const updated = selected ? current.content.faq.map((item) => item.id === selected.id ? { ...item, ...value } : item)
              : [...current.content.faq, { ...value, id: "FAQ-" + crypto.randomUUID().slice(0, 8) }];
            return saveContent(current, "faq", updated);
          });
          if (!result.ok) return result.message;
          notify(result.message); setEditing("");
        }} />
    </Modal>
    <ConfirmDialog open={!!removing} onChange={(open) => { if (!open) setRemoving(""); }} title="Hapus pertanyaan ini?" reasonRequired={false} danger action="Hapus FAQ" onConfirm={() => {
      const result = transact((current) => saveContent(current, "faq", current.content.faq.filter(({ id }) => id !== removing)));
      if (!result.ok) return result.message;
      notify(result.message); setRemoving("");
    }} />
  </Panel>;
}

function ContentForm({ type, data, transact }) {
  const notify = useFeedback();
  const saved = data.content[type];
  const original = saved.image ? { ...saved, image: resolveAdminMedia(saved.image) } : saved;
  const [image, setImage] = useState("");
  const fields = type === "footer" ? [field("text", "Teks footer", "textarea", { wide: true }), field("email", "Email kontak", "email"), field("copyright", "Hak cipta")]
    : [field("title", "Judul"), field("description", "Deskripsi", "textarea", { wide: true }), field("cta", "Teks tombol"), field("href", "Tautan tombol"),
      field("image", "Aset contoh", "select", { choices: [[adminMedia.couple, "Foto pengantin"], [adminMedia.stationery, "Foto undangan"], [adminMedia.landscape, "Ilustrasi lanskap"], ...(original.image?.startsWith("data:") ? [[original.image, "Gambar yang tersimpan"]] : [])] }),
      ...(type === "banner" ? [field("active", "Tampilkan banner", "check")] : [])];
  return <Panel title={type === "hero" ? "Hero beranda" : type === "banner" ? "Banner promosi" : "Footer"}>
    {original.image && <div className="ta-content-preview">
      <Image src={image || original.image} alt="Pratinjau konten" fill unoptimized sizes="(max-width: 767px) 100vw, 620px" />
      <div><strong>{original.title}</strong><p>{original.description}</p></div>
    </div>}
    {original.image && <div className="ta-content-upload"><FileUpload label="Pilih gambar sendiri" accept="image/jpeg,image/png,image/webp" onChange={async ([file]) => {
      try { setImage(await readPreview(file)); } catch (error) { notify(error.message, false); }
    }} files={image ? ["Gambar baru dipilih"] : []} />
      {image && <Button onClick={() => setImage("")}>Batal ganti gambar</Button>}</div>}
    <ManagedForm fields={fields} schema={contentSchemas[type]} defaults={original} submit={(value) => {
      const result = transact((current) => saveContent(current, type, { ...value, ...(image ? { image } : {}) }));
      if (!result.ok) return result.message;
      notify(result.message); setImage("");
    }} />
  </Panel>;
}

export function ContentPage() {
  const { data, transact } = useAdminData();
  const [tab, setTab] = useState("collection");
  return <div className="ta-page">
    <PageHeader title="Banner & Konten" description="Atur The Collection, template unggulan mobile, dan pratinjau konten lainnya." />
    <Tabs label="Bagian konten" items={tabs} value={tab} onChange={setTab} />
    {tab === "collection" ? <LiveCollection /> : tab === "mobile" ? <LiveMobileFeatured /> : <Simulation>{tab === "faq" ? <Faq {...{ data, transact }} /> : <ContentForm key={tab} type={tab} {...{ data, transact }} />}</Simulation>}
  </div>;
}
