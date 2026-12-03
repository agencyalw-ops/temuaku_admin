"use client";

import Image from "next/image";
import { ArrowDown, ArrowUp, Plus, Trash2 } from "lucide-react";
import { useState } from "react";
import { AdminCollectionGallery } from "./collection-gallery";
import { adminMedia, resolveAdminMedia } from "@/lib/admin/media";
import { byId } from "@/lib/admin/format";
import { collectionIsValid, saveCollection, saveContent } from "@/lib/admin/service";
import { contentSchemas } from "@/lib/admin/validation";
import { useAdminData } from "@/lib/admin/state";
import { field, FileUpload, ManagedForm } from "./forms";
import { ConfirmDialog, Modal, Tabs, useFeedback } from "./interactions";
import { readPreview } from "./template-wizard";
import { Artwork, Badge, Button, IconButton, PageHeader, Panel } from "./ui";

const tabs = [["hero", "Hero beranda"], ["collection", "Koleksi pilihan"], ["banner", "Banner promosi"], ["faq", "FAQ"], ["footer", "Footer"]];

function Collection({ data, transact }) {
  const notify = useFeedback();
  const [ids, setIds] = useState(data.content.collection);
  const valid = collectionIsValid(data, ids);
  const templates = ids.map((id) => byId(data.templates, id)).filter(Boolean);
  const published = data.templates.filter((item) => item.status === "published");

  function move(index, delta) {
    setIds((current) => {
      const next = [...current];
      [next[index], next[index + delta]] = [next[index + delta], next[index]];
      return next;
    });
  }

  return <div className="ta-page">
    <Panel title="Susun Tujuh Template" description="Pilih tujuh template terbit yang berbeda. Posisi pertama menjadi kartu aktif saat pratinjau dibuka."
      actions={<Badge tone={valid ? "green" : "amber"}>{templates.length} / 7 template</Badge>}>
      <ol className="ta-collection-list">{ids.map((id, index) => <li key={index}>
        <span className="ta-slot">{index + 1}</span><Artwork template={byId(data.templates, id)} />
        <label className="ta-field"><span className="sr-only">Template posisi {index + 1}</span><select value={id} onChange={(event) => setIds((current) => current.map((value, position) => position === index ? event.target.value : value))}>
          {published.map((item) => <option key={item.id} value={item.id} disabled={item.id !== id && ids.includes(item.id)}>{item.name}</option>)}
        </select></label>
        <IconButton aria-label={"Naikkan posisi " + (index + 1)} disabled={!index} onClick={() => move(index, -1)}><ArrowUp size={16} /></IconButton>
        <IconButton aria-label={"Turunkan posisi " + (index + 1)} disabled={index === ids.length - 1} onClick={() => move(index, 1)}><ArrowDown size={16} /></IconButton>
      </li>)}</ol>
      <div className="ta-form-actions"><Button onClick={() => setIds(data.content.collection)}>Kembalikan urutan</Button>
        <Button variant="primary" disabled={!valid} onClick={() => {
          const result = transact((current) => saveCollection(current, ids));
          notify(result.message, result.ok);
        }}>Simpan koleksi</Button></div>
    </Panel>
    <Panel title="Pratinjau Coverflow" description="Gunakan panah, slider, atau geser untuk berpindah di antara tujuh desain.">
      {valid && <div className="ta-collection-preview"><AdminCollectionGallery key={ids.join("-")} templates={templates} /></div>}
    </Panel>
  </div>;
}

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
  const [tab, setTab] = useState("hero");
  return <div className="ta-page">
    <PageHeader title="Banner & Konten" description="Atur konten dalam pratinjau admin. Perubahan simulasi tersimpan di browser." />
    <Tabs label="Bagian konten" items={tabs} value={tab} onChange={setTab} />
    {tab === "collection" ? <Collection {...{ data, transact }} /> : tab === "faq" ? <Faq {...{ data, transact }} /> : <ContentForm key={tab} type={tab} {...{ data, transact }} />}
  </div>;
}
