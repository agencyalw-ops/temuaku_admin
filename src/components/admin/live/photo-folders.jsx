"use client";
import Image from "next/image";
import { useRef, useState } from "react";
import { z } from "zod";
import { ManagedForm, field } from "../forms";
import { Modal, useFeedback } from "../interactions";
import { ActionLink, Badge, Button, Empty, PageHeader, Panel, RecordLink } from "../ui";
import { adminRequest, invalidateAdminCache, useAdminResource } from "./request";
import { OperationError, ResourceState, formatBytes, inputText, useOperation } from "./common";

// Photo library ("Foto Dasar"): shared base photos. A template picks one folder; its photos fill the groom and bride
// photos and the design slots 1–3 of every version, so each photo is stored once instead of once per template.
export const photoRoles = [
  ["groom_photo", "Mempelai pria"], ["bride_photo", "Mempelai wanita"], ["image_1", "Foto 1"], ["image_2", "Foto 2"], ["image_3", "Foto 3"],
];
const maxEdge = 1600;
const accepted = ["image/jpeg", "image/png", "image/webp"];

// Scale the photo down in the browser (EXIF orientation applied) so the upload stays small; the server re-encodes it.
async function scaledPhoto(file) {
  let bitmap;
  try {
    bitmap = await createImageBitmap(file, { imageOrientation: "from-image" });
  } catch {
    throw new Error("Foto tidak dapat dibaca. Gunakan JPG, PNG, atau WebP.");
  }
  const scale = Math.min(1, maxEdge / Math.max(bitmap.width, bitmap.height));
  if (scale === 1 && accepted.includes(file.type) && file.size <= 3_500_000) {
    bitmap.close();
    return file;
  }
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(bitmap.width * scale);
  canvas.height = Math.round(bitmap.height * scale);
  canvas.getContext("2d").drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  bitmap.close();
  const blob = await new Promise(resolve => canvas.toBlob(resolve, "image/jpeg", 0.92));
  if (!blob) throw new Error("Foto tidak dapat diproses di browser ini.");
  return blob;
}

async function uploadPhoto(folderId, role, file) {
  const photo = await scaledPhoto(file);
  const response = await fetch(`/api/admin/photo-folders/${folderId}/photos/${role}`, {
    method: "PUT", body: photo, credentials: "same-origin", cache: "no-store", headers: { "Content-Type": photo.type || "image/jpeg" },
  });
  if (response.ok) invalidateAdminCache();
  const result = await response.json().catch(() => null);
  if (!response.ok) throw Object.assign(new Error(result?.error?.message ?? "Foto belum berhasil diunggah."), { status: response.status });
  return result.data;
}

function PhotoTile({ folder, role, label, reload }) {
  const photo = folder.photos.find(item => item.role === role);
  const others = folder.photos.filter(item => item.role !== role && item.url !== photo?.url);
  const input = useRef(null);
  const op = useOperation();
  const notify = useFeedback();
  const run = (task, message) => op.execute(async () => { await task(); reload(); notify(message); });
  return <article className="ta-wizard-section ta-photo-tile">
    <div className="ta-live-controls"><strong>{label}</strong>{photo ? <Badge tone="green">Terisi</Badge> : <Badge>Kosong</Badge>}</div>
    <div className="ta-live-thumb">
      {photo ? <Image src={photo.url} alt={label + " · " + folder.name} fill unoptimized sizes="220px"/> : <span className="ta-muted">Belum ada foto</span>}
    </div>
    {photo && <span className="ta-muted">{photo.width}×{photo.height} · {formatBytes(photo.fileSize)}</span>}
    <input ref={input} type="file" accept={accepted.join(",")} hidden onChange={event => {
      const file = event.target.files?.[0];
      event.target.value = "";
      if (file) run(() => uploadPhoto(folder.id, role, file), label + " disimpan.");
    }}/>
    <div className="ta-live-controls">
      <Button variant="primary" disabled={op.busy} onClick={() => input.current?.click()}>{op.busy ? "Memproses…" : photo ? "Ganti" : "Unggah"}</Button>
      {photo && <Button disabled={op.busy} onClick={() => run(
        () => adminRequest(`photo-folders/${folder.id}/photos/${role}`, { method: "DELETE" }), label + " dihapus.")}>Hapus</Button>}
    </div>
    {others.length > 0 && <label className="ta-field"><span>Atau pakai foto yang sama dengan</span>
      <select value="" disabled={op.busy} onChange={event => {
        const fromRole = event.target.value;
        if (fromRole) run(() => adminRequest(`photo-folders/${folder.id}/photos/${role}/copy`, { method: "POST", body: { fromRole } }), label + " disimpan.");
      }}>
        <option value="">Pilih…</option>
        {others.map(item => <option key={item.role} value={item.role}>{photoRoles.find(([key]) => key === item.role)?.[1] ?? item.role}</option>)}
      </select>
    </label>}
    <OperationError error={op.error}/>
  </article>;
}

function FolderPanel({ folder, reload }) {
  const [dialog, setDialog] = useState(null);
  const op = useOperation();
  const notify = useFeedback();
  const used = folder.templates.length > 0;
  return <Panel title={folder.name}
    description={used ? "Dipakai oleh " + folder.templates.length + " template" : "Belum dipakai template"}
    actions={<div className="ta-live-controls">
      <Button onClick={() => setDialog("rename")}>Ganti nama</Button>
      <Button disabled={used} title={used ? "Lepaskan folder dari template terlebih dahulu" : undefined} onClick={() => setDialog("delete")}>Hapus folder</Button>
    </div>}>
    <div className="ta-live-cards">
      {photoRoles.map(([role, label]) => <PhotoTile key={role} folder={folder} role={role} label={label} reload={reload}/>)}
    </div>
    {used && <p className="ta-muted">Template: {folder.templates.map((template, index) => <span key={template.id}>
      {index > 0 && ", "}<RecordLink resource="templates" id={template.id}>{template.name}</RecordLink>
    </span>)}. Mengganti foto di sini langsung mengubah tampilan template tersebut, termasuk yang sudah terbit.</p>}

    {dialog === "rename" && <Modal open onChange={open => { if (!open) setDialog(null); }} title="Ganti Nama Folder">
      <ManagedForm fields={[field("name", "Nama folder")]} schema={z.object({ name: inputText })} defaults={{ name: folder.name }}
        cancel={() => setDialog(null)} submit={async body => {
          await adminRequest("photo-folders/" + folder.id, { method: "PATCH", body });
          setDialog(null); reload(); notify("Nama folder disimpan.");
        }}/>
    </Modal>}
    {dialog === "delete" && <Modal open onChange={open => { if (!open && !op.busy) setDialog(null); }} title={"Hapus folder " + folder.name + "?"}>
      <p>Foto di folder ini ikut dihapus dari penyimpanan, kecuali masih dipakai folder lain.</p>
      <OperationError error={op.error}/>
      <div className="ta-form-actions"><Button disabled={op.busy} onClick={() => setDialog(null)}>Batal</Button>
        <Button variant="primary" disabled={op.busy} onClick={() => op.execute(async () => {
          await adminRequest("photo-folders/" + folder.id, { method: "DELETE" });
          setDialog(null); reload(); notify("Folder dihapus.");
        })}>{op.busy ? "Menghapus…" : "Hapus"}</Button></div>
    </Modal>}
  </Panel>;
}

export function LivePhotoFolders() {
  const folders = useAdminResource("photo-folders");
  const [creating, setCreating] = useState(false);
  const notify = useFeedback();
  return <div className="ta-page">
    <PageHeader title="Foto Dasar" description="Folder foto contoh yang dipakai bersama oleh template. Setiap foto disimpan sekali; template memilih satu folder di halaman detailnya.">
      <Button variant="primary" onClick={() => setCreating(true)}>Buat folder</Button>
    </PageHeader>
    <ResourceState resource={folders}>
      {folders.data?.length ? folders.data.map(folder => <FolderPanel key={folder.id} folder={folder} reload={folders.reload}/>)
        : <Empty title="Belum ada folder foto"><p className="ta-muted">Buat folder, unggah foto mempelai dan foto 1–3, lalu pilih folder itu di detail template.</p></Empty>}
    </ResourceState>
    {creating && <Modal open onChange={open => { if (!open) setCreating(false); }} title="Buat Folder Foto">
      <ManagedForm fields={[field("name", "Nama folder", "text", { note: "Contoh: Pasangan Taman, Pasangan Adat Jawa." })]}
        schema={z.object({ name: inputText })} defaults={{ name: "" }} cancel={() => setCreating(false)} submit={async body => {
          await adminRequest("photo-folders", { method: "POST", body });
          setCreating(false); folders.reload(); notify("Folder dibuat.");
        }}/>
    </Modal>}
  </div>;
}

// Template detail: which folder fills this template's base photos.
export function TemplatePhotoFolder({ template, reload }) {
  const folders = useAdminResource("photo-folders");
  const op = useOperation();
  const notify = useFeedback();
  const current = folders.data?.find(folder => folder.id === template.photoFolderId);
  return <Panel title="Foto Dasar" description="Folder yang mengisi foto mempelai dan gambar slot 1–3 template ini. Foto folder menggantikan foto yang diunggah per versi."
    actions={<ActionLink href="/admin/photo-folders">Kelola folder</ActionLink>}>
    <ResourceState resource={folders}>
      <label className="ta-field"><span>Folder</span>
        <select value={template.photoFolderId ?? ""} disabled={op.busy} onChange={event => {
          const folderId = event.target.value || null;
          op.execute(async () => {
            await adminRequest("templates/" + template.id + "/photo-folder", { method: "PUT", body: { folderId } });
            reload(); notify(folderId ? "Folder foto dipasang." : "Folder foto dilepas.");
          });
        }}>
          <option value="">Tanpa folder (pakai foto per versi)</option>
          {(folders.data ?? []).map(folder => <option key={folder.id} value={folder.id}>{folder.name} · {folder.photos.length} foto</option>)}
        </select>
      </label>
      {current && <div className="ta-live-cards">{current.photos.map(photo => <article key={photo.role} className="ta-wizard-section">
        <strong>{photo.label}</strong>
        <div className="ta-live-thumb"><Image src={photo.url} alt={photo.label} fill unoptimized sizes="200px"/></div>
      </article>)}</div>}
      <OperationError error={op.error}/>
    </ResourceState>
  </Panel>;
}
