"use client";

import { ArrowLeft, ArrowRight, Check, CircleAlert, Monitor, Plus, Smartphone, Trash2 } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { adminHref } from "@/lib/admin/config";
import { createTemplate } from "@/lib/admin/service";
import { useAdminData } from "@/lib/admin/state";
import { manifestSchema, templateMetadata, versionSchema } from "@/lib/admin/validation";
import { field, FileUpload, ManagedForm } from "./forms";
import { ConfirmDialog, Tabs, useFeedback } from "./interactions";
import { ActionLink, Artwork, Badge, Button, IconButton, PageHeader, Panel } from "./ui";

const steps = ["Informasi", "File template", "Konfigurasi manifest", "Pratinjau & validasi", "Publikasi"];
const imageMime = ["image/jpeg", "image/png", "image/webp"];
const emptyMeta = { name: "", slug: "", categoryId: "", description: "" };
const defaultManifest = [
  { id: "mempelai", label: "Nama mempelai", type: "text", required: true, limit: 120, defaultValue: "" },
  { id: "tanggal", label: "Tanggal acara", type: "date", required: true, limit: 1, defaultValue: "" },
];

export function metadataFields(data) {
  return [field("name", "Nama template"), field("slug", "Slug"), field("categoryId", "Kategori", "select", {
    choices: [["", "Pilih kategori"], ...data.categories.map(({ id, name, status }) => [id, name + (status === "active" ? "" : " (nonaktif)")])],
  }), field("description", "Deskripsi template", "textarea", { wide: true })];
}

export async function readPreview(file) {
  if (!imageMime.includes(file.type) || file.size > 1024 * 1024) throw new Error("Pilih gambar JPG, PNG, atau WebP dengan ukuran maksimal 1 MB.");
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = () => reject(new Error("Gambar tidak dapat dibaca."));
    reader.readAsDataURL(file);
  });
}

export function ManifestEditor({ rows, onChange }) {
  function update(index, patch) { onChange(rows.map((row, position) => position === index ? { ...row, ...patch } : row)); }
  return <div className="ta-manifest">
    {rows.map((row, index) => <fieldset key={index} className="ta-manifest-row">
      <legend>Bidang {index + 1}</legend>
      <label className="ta-field">ID bidang<input value={row.id} onChange={(event) => update(index, { id: event.target.value })} /></label>
      <label className="ta-field">Label<input value={row.label} onChange={(event) => update(index, { label: event.target.value })} /></label>
      <label className="ta-field">Tipe bidang<select value={row.type} onChange={(event) => update(index, { type: event.target.value })}>
        <option value="text">Teks</option><option value="image">Gambar</option><option value="date">Tanggal</option><option value="location">Lokasi</option><option value="music">Musik</option><option value="section">Bagian opsional</option>
      </select></label>
      <label className="ta-field">Batas<input type="number" min="1" value={row.limit} onChange={(event) => update(index, { limit: Number(event.target.value) })} /></label>
      <label className="ta-field">Nilai awal<input value={row.defaultValue} onChange={(event) => update(index, { defaultValue: event.target.value })} /></label>
      <label className="ta-field ta-field-check"><span>Wajib diisi</span><input type="checkbox" checked={row.required} onChange={(event) => update(index, { required: event.target.checked })} /></label>
      <IconButton aria-label={"Hapus bidang " + (index + 1)} disabled={rows.length === 1} onClick={() => onChange(rows.filter((_, position) => position !== index))}><Trash2 size={17} /></IconButton>
    </fieldset>)}
    <Button disabled={rows.length >= 20} onClick={() => onChange([...rows, { id: "", label: "", type: "text", required: false, limit: 120, defaultValue: "" }])}><Plus size={16} /> Tambah bidang</Button>
  </div>;
}

export function TemplatePreview({ template }) {
  const [mode, setMode] = useState("desktop");
  return <div className="ta-preview-panel">
    <Tabs label="Ukuran pratinjau" items={[["desktop", <><Monitor size={16} /> Desktop</>], ["mobile", <><Smartphone size={16} /> Mobile</>]]} value={mode} onChange={setMode} />
    <div className="ta-preview-stage" data-device={mode}>
      <Artwork template={template} cover />
    </div>
  </div>;
}

export function TemplateWizard() {
  const { data, transact } = useAdminData();
  const notify = useFeedback();
  const router = useRouter();
  const [step, setStep] = useState(0);
  const [metadata, setMetadata] = useState(emptyMeta);
  const [files, setFiles] = useState({ html: "", css: "", manifest: "", archive: "", assets: [] });
  const [images, setImages] = useState({ thumbnail: "", preview: "" });
  const [manifest, setManifest] = useState(defaultManifest);
  const [issue, setIssue] = useState("");
  const [fileIssues, setFileIssues] = useState({});
  const [publication, setPublication] = useState(null);
  const invalidManifest = !manifestSchema.safeParse(manifest).success;
  const missing = [["html", "HTML"], ["css", "CSS"], ["manifest", "manifest JSON"]].filter(([key]) => !files[key]).map(([, label]) => label);
  const warnings = [...missing.map((label) => "File " + label + " belum dipilih."), ...(!images.thumbnail ? ["Thumbnail menggunakan desain contoh."] : []), ...(!images.preview ? ["Preview menggunakan desain contoh."] : []), ...(invalidManifest ? ["Manifest belum valid."] : []), ...Object.values(fileIssues)];
  const canPublish = missing.length === 0 && !invalidManifest && !Object.keys(fileIssues).length;
  const preview = { ...metadata, name: metadata.name || "Contoh template", motif: "ivory", couple: ["Aditya", "Anindya"],
    occasion: "Wedding", date: "2026-12-20", thumbnail: images.preview || images.thumbnail };

  async function selectFile(key, selection, valid) {
    setIssue("");
    try {
      if (selection.some((file) => !valid.test(file.name))) throw new Error("Format file ini tidak didukung. File JavaScript tidak diterima.");
      if (key === "html") {
        if (selection[0].size > 1024 * 1024) throw new Error("HTML template maksimal 1 MB.");
        const markup = await selection[0].text();
        if (/<\s*script\b|\son[\w-]+\s*=|javascript\s*:/i.test(markup)) {
          throw new Error("Hapus skrip dan event handler dari HTML sebelum melanjutkan.");
        }
      }
      if (key === "manifest") {
        if (selection[0].size > 100 * 1024) throw new Error("Manifest JSON maksimal 100 KB.");
        let parsed;
        try { parsed = JSON.parse(await selection[0].text()); } catch { throw new Error("Manifest bukan JSON yang valid."); }
        const result = manifestSchema.safeParse(Array.isArray(parsed) ? parsed : parsed?.fields);
        if (!result.success) throw new Error("Manifest harus berisi daftar fields dengan ID unik dan tipe yang didukung.");
        setManifest(result.data);
      }
      setFiles((current) => ({ ...current, [key]: key === "assets" ? selection.map(({ name }) => name) : selection[0].name }));
      setFileIssues((current) => { const next = { ...current }; delete next[key]; return next; });
    } catch (error) {
      setIssue(error.message);
      setFileIssues((current) => ({ ...current, [key]: error.message }));
    }
  }

  async function selectImage(key, file) {
    try {
      const source = await readPreview(file);
      setImages((current) => ({ ...current, [key]: source })); setIssue("");
    } catch (error) { setIssue(error.message); }
  }

  function forward() {
    if (step === 2 && invalidManifest) {
      const parsed = manifestSchema.safeParse(manifest);
      setIssue(parsed.error.issues[0].message); return;
    }
    setIssue(""); setStep(step + 1);
  }

  function submitVersion(values, status) {
    if (status === "published" && !canPublish) return "Lengkapi validasi file sebelum menerbitkan.";
    const result = transact((current) => createTemplate(current, { ...metadata, ...images, files, manifest, version: values.number, notes: values.notes }, status));
    if (!result.ok) return result.message;
    notify(result.message); router.push(adminHref("templates", metadata.slug));
  }

  return <div className="ta-page">
    <PageHeader title="Tambah Template" description="Siapkan metadata, file, dan manifest untuk katalog simulasi.">
      <ActionLink href="/admin/templates"><ArrowLeft size={16} /> Kembali ke template</ActionLink>
    </PageHeader>
    <ol className="ta-stepper">{steps.map((label, index) => <li key={label} aria-current={index === step ? "step" : undefined}>
      <button type="button" disabled={index > step} onClick={() => { setIssue(""); setStep(index); }}>
        <span>{index < step ? <Check size={15} /> : index + 1}</span>{label}
      </button>
    </li>)}</ol>
    <Panel title={steps[step]}>
      <div className="ta-wizard-section">
        {step === 0 && <>
          <div className="ta-upload-grid">
            <FileUpload label="Thumbnail template" accept="image/jpeg,image/png,image/webp" files={images.thumbnail ? ["Thumbnail dipilih"] : []} onChange={([file]) => selectImage("thumbnail", file)} />
            <FileUpload label="Gambar pratinjau" accept="image/jpeg,image/png,image/webp" files={images.preview ? ["Gambar dipilih"] : []} onChange={([file]) => selectImage("preview", file)} />
          </div>
          <ManagedForm schema={templateMetadata} fields={metadataFields(data)} defaults={metadata} submitLabel="Lanjut ke file" submit={(value) => {
            if (data.templates.some((item) => item.slug === value.slug)) return "Slug sudah dipakai.";
            setMetadata(value); forward();
          }} />
        </>}
        {step === 1 && <>
          <p className="ta-muted">File disimpan sebagai metadata lokal untuk simulasi.</p>
          <div className="ta-upload-grid">
            <FileUpload label="HTML template" accept=".html,.htm" files={files.html ? [files.html] : []} onChange={(selection) => selectFile("html", selection, /\.html?$/i)} />
            <FileUpload label="CSS template" accept=".css" files={files.css ? [files.css] : []} onChange={(selection) => selectFile("css", selection, /\.css$/i)} />
            <FileUpload label="Manifest JSON" accept=".json" files={files.manifest ? [files.manifest] : []} onChange={(selection) => selectFile("manifest", selection, /\.json$/i)} />
            <FileUpload label="Paket ZIP opsional" accept=".zip" files={files.archive ? [files.archive] : []} onChange={(selection) => selectFile("archive", selection, /\.zip$/i)} />
            <FileUpload label="Gambar, font, dan audio pendukung" accept=".jpg,.jpeg,.png,.webp,.woff2,.mp3,.ogg" files={files.assets} multiple
              onChange={(selection) => selectFile("assets", selection, /\.(jpe?g|png|webp|woff2|mp3|ogg)$/i)} />
          </div>
        </>}
        {step === 2 && <ManifestEditor rows={manifest} onChange={setManifest} />}
        {step === 3 && <><TemplatePreview template={preview} /><div className="ta-validation">
          <Badge tone={canPublish ? "green" : "amber"}>{canPublish ? "Siap terbit" : "Perlu perhatian"}</Badge>
          {warnings.length > 0 && <ul>{warnings.map((message, index) => <li key={index}><CircleAlert size={15} />{message}</li>)}</ul>}
        </div></>}
        {step === 4 && <><p className="ta-muted">Versi baru hanya digunakan untuk pembelian berikutnya.</p>
          <ManagedForm fields={[field("number", "Nomor versi"), field("notes", "Catatan rilis", "textarea", { wide: true })]} schema={versionSchema}
            defaults={{ number: "1.0.0", notes: "" }} submitLabel="Pilih status publikasi" submit={(values) => { setPublication(values); }} />
          <ModalPublication values={publication} close={() => setPublication(null)} canPublish={canPublish} save={submitVersion} />
        </>}
        {issue && <p role="alert" className="ta-error-text">{issue}</p>}
        {step > 0 && step < 4 && <div className="ta-form-actions"><Button onClick={() => { setIssue(""); setStep(step - 1); }}><ArrowLeft size={16} /> Kembali</Button>
          <Button variant="primary" onClick={forward}>Lanjut <ArrowRight size={16} /></Button></div>}
      </div>
    </Panel>
  </div>;
}

function ModalPublication({ values, close, canPublish, save }) {
  const [publish, setPublish] = useState(false);
  const [issue, setIssue] = useState("");
  return <>{values && !publish && <div className="ta-form-actions">
    <Button onClick={() => setIssue(save(values, "draft") ?? "")}>Simpan sebagai draf</Button>
    <Button variant="primary" disabled={!canPublish} onClick={() => setPublish(true)}>Terbitkan template</Button>
    {!canPublish && <span className="ta-muted">Lengkapi validasi untuk menerbitkan.</span>}
    {issue && <p className="ta-error-text" role="alert">{issue}</p>}
  </div>}
    <ConfirmDialog open={publish && !!values} onChange={setPublish} title="Terbitkan versi simulasi?" description="Template akan tersedia dalam katalog admin." action="Terbitkan" reasonRequired={false}
      onConfirm={() => { const issue = save(values, "published"); if (!issue) { setPublish(false); close(); } return issue; }} />
  </>;
}
