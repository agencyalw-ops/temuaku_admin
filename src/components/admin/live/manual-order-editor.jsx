"use client";
// Assisted Order PRD v1.4 §9 (stage 2b): the admin fills in a WhatsApp order's invitation. Fields come from the pinned
// template manifest (same value formats as the customer editor); the server validates everything again. Media go
// through the customer pipeline: signed upload, then server verification (real type, size, re-encoding).
import { useState } from "react";
import { useFeedback } from "../interactions";
import { Badge, Button, Panel } from "../ui";
import { adminRequest, useAdminResource } from "./request";
import { OperationError, formatBytes, formatDate, useOperation } from "./common";
import { copyText } from "./business";

const mediaTypes = ["image", "images", "audio"];
const photoTypes = ["image/jpeg", "image/png", "image/webp"];
const musicTypes = ["audio/mpeg", "audio/mp4", "audio/ogg"];
const prettify = key => key.replace(/[_-]+/g, " ").replace(/^\w/, letter => letter.toUpperCase());
const labelOf = field => field.label && field.label !== field.key ? field.label : prettify(field.key);
const wib = 7 * 3600 * 1000;
const toLocalInput = value => { const time = Date.parse(value ?? ""); return Number.isFinite(time) ? new Date(time + wib).toISOString().slice(0, 16) : ""; };
const locationParts = value => !value ? { venue: "", address: "" } : typeof value === "string" ? { venue: value, address: "" }
  : { venue: value.venue ?? value.label ?? "", address: value.address ?? "" };

// Same request as the customer app (Supabase signed upload URL, multipart body).
function uploadToSignedUrl(url, file, onProgress) {
  return new Promise((resolve, reject) => {
    const target = URL.parse(url);
    if (!target || target.protocol !== "https:" && !["localhost", "127.0.0.1"].includes(target.hostname)) { reject(new Error("URL upload tidak valid.")); return; }
    const xhr = new XMLHttpRequest();
    xhr.open("PUT", url);
    xhr.setRequestHeader("x-upsert", "false");
    xhr.upload.onprogress = event => { if (event.lengthComputable) onProgress?.(Math.round(event.loaded / event.total * 100)); };
    xhr.onload = () => xhr.status >= 200 && xhr.status < 300 ? resolve() : reject(new Error("Upload ke Storage gagal (HTTP " + xhr.status + ")."));
    xhr.onerror = () => reject(new Error("Koneksi upload terputus. Periksa jaringan lalu coba lagi."));
    const body = new FormData();
    body.append("cacheControl", "3600");
    body.append("", file);
    xhr.send(body);
  });
}

function FieldInput({ field, value, onChange, error, disabled }) {
  const label = <span>{labelOf(field)}{field.required && " *"}</span>;
  const hint = error && <span className="ta-error-text" role="alert">{error}</span>;
  const common = { disabled, "aria-invalid": Boolean(error) };
  if (field.type === "location") {
    const parts = locationParts(value);
    const update = patch => {
      const next = { ...parts, ...patch };
      onChange(next.venue.trim() ? { venue: next.venue, ...(next.address.trim() && { address: next.address }) } : "");
    };
    return <fieldset className="ta-live-fieldset ta-field-wide"><legend>{label}</legend>
      <input aria-label="Nama tempat" placeholder="Nama tempat" maxLength={150} value={parts.venue} onChange={event => update({ venue: event.target.value })} {...common}/>
      <input aria-label="Alamat" placeholder="Alamat" maxLength={300} value={parts.address} onChange={event => update({ address: event.target.value })} disabled={disabled}/>
      {hint}</fieldset>;
  }
  if (field.type === "boolean") {
    return <label className="ta-field ta-field-check"><input type="checkbox" checked={value === true} onChange={event => onChange(event.target.checked)} {...common}/>{label}{hint}</label>;
  }
  if (field.type === "textarea") {
    return <label className="ta-field ta-field-wide">{label}<textarea rows={4} maxLength={field.maxLength ?? 2000} value={value ?? ""} onChange={event => onChange(event.target.value)} {...common}/>{hint}</label>;
  }
  if (field.type === "datetime") {
    return <label className="ta-field">{label}<input type="datetime-local" value={toLocalInput(value)}
      onChange={event => onChange(event.target.value ? event.target.value + ":00+07:00" : "")} {...common}/><small className="ta-muted">WIB</small>{hint}</label>;
  }
  return <label className="ta-field">{label}<input type={field.type === "date" ? "date" : "text"} value={typeof value === "string" ? value : ""}
    maxLength={field.type === "text" ? field.maxLength ?? 2000 : undefined} onChange={event => onChange(event.target.value)} {...common}/>{hint}</label>;
}

function MediaField({ field, ids, media, limits, disabled, busy, onUpload, onRemove, error }) {
  const isAudio = field.type === "audio";
  const multiple = field.type === "images";
  const max = multiple ? Math.min(field.maxItems ?? limits.maxPhotos, limits.maxPhotos) : 1;
  const photosLeft = limits.maxPhotos - limits.photosUsed;
  const canAdd = isAudio ? true : multiple ? ids.length < max && photosLeft > 0 : ids.length > 0 || photosLeft > 0;
  return <div className="ta-field ta-field-wide">
    <span>{labelOf(field)}{field.required && " *"}{field.designSlot ? <small className="ta-muted"> · kosongkan untuk memakai gambar desain</small> : null}</span>
    <div className="ta-media-grid">
      {ids.map(id => {
        const item = media.get(id);
        return <div className="ta-media-item" key={id}>
          {/* Signed URLs live 5 minutes: shown directly, never proxied or cached by the image optimizer. */}
          {isAudio ? <audio controls src={item?.url} preload="none"/>
            // eslint-disable-next-line @next/next/no-img-element
            : item?.url ? <img src={item.url} alt={labelOf(field)}/> : <span className="ta-muted">Media</span>}
          {item && <small className="ta-muted">{formatBytes(item.size)}</small>}
          <Button disabled={disabled || busy} onClick={() => onRemove(id)}>Hapus</Button>
        </div>;
      })}
      {canAdd && <label className="ta-btn ta-btn-outline" aria-disabled={disabled || busy}>
        {busy ? "Mengunggah…" : ids.length && !multiple ? "Ganti" : isAudio ? "Pilih musik" : "Pilih foto"}
        <input type="file" hidden disabled={disabled || busy} accept={(isAudio ? musicTypes : photoTypes).join(",")} onChange={event => {
          const file = event.target.files?.[0];
          event.target.value = "";
          if (file) onUpload(file, !multiple && ids[0] ? ids[0] : undefined);
        }}/></label>}
    </div>
    {multiple && <small className="ta-muted">{ids.length} dari {max} foto · sisa kuota paket {Math.max(photosLeft, 0)} foto</small>}
    {error && <span className="ta-error-text" role="alert">{error}</span>}
  </div>;
}

export function ManualOrderEditor({ order, onChanged, onPublish }) {
  const path = "manual-orders/" + order.id;
  const editor = useAdminResource(path + "/editor");
  const mediaList = useAdminResource(path + "/media");
  const [draft, setDraft] = useState(null);
  const [uploading, setUploading] = useState(null);
  const op = useOperation();
  const notify = useFeedback();
  const state = editor.data;
  if (!state) return <Panel title="Isi undangan"><p className="ta-muted">{editor.error ? editor.error.message : "Memuat editor…"}</p></Panel>;

  const values = draft?.values ?? state.values ?? {};
  const sections = draft?.sections ?? state.sectionPreferences ?? {};
  const dirty = Boolean(draft);
  const disabled = !state.writable || op.busy;
  const media = new Map((mediaList.data ?? []).map(item => [item.id, item]));
  const issues = op.error?.fields ?? (state.completeness.ready ? {} : state.completeness.issues);
  const set = (key, value) => setDraft({ values: { ...values, [key]: value }, sections });
  const reload = () => { setDraft(null); editor.reload(); mediaList.reload(); onChanged?.(); };

  async function save(nextValues = values, revision = state.revision) {
    await adminRequest(path + "/content", { method: "PATCH", body: { revision, personalization: nextValues, sectionPreferences: sections } });
  }

  async function upload(field, file, replaceMediaId) {
    setUploading(field.key);
    await op.execute(async () => {
      try {
        const { data: session } = await adminRequest(path + "/media/upload-session", { method: "POST",
          body: { slotKey: field.key, mimeType: file.type, size: file.size, ...(replaceMediaId && { replaceMediaId }) } });
        await uploadToSignedUrl(session.uploadUrl, file);
        const { data: done } = await adminRequest(path + "/media/complete", { method: "POST", body: { sessionId: session.sessionId } });
        // A replacement is swapped by the server; a new file is added to the field together with unsaved edits.
        if (!replaceMediaId) {
          const current = values[field.key];
          const next = field.type === "images" ? [...(Array.isArray(current) ? current : []), done.media.id] : done.media.id;
          await save({ ...values, [field.key]: next }, done.revision);
        } else if (dirty) {
          await save(values, done.revision);
        }
        notify("Media diunggah.");
        reload();
      } finally {
        setUploading(null);
      }
    });
  }

  async function remove(id) {
    await op.execute(async () => {
      const { data } = await adminRequest(path + "/media/" + id, { method: "DELETE" });
      if (dirty) {
        const strip = value => Array.isArray(value) ? value.filter(item => item !== id) : value === id ? undefined : value;
        await save(Object.fromEntries(Object.entries(values).map(([key, value]) => [key, strip(value)]).filter(([, value]) => value !== undefined)), data.revision);
      }
      notify("Media dihapus.");
      reload();
    });
  }

  const contentFields = state.fields.filter(field => !mediaTypes.includes(field.type));
  const mediaFields = state.fields.filter(field => mediaTypes.includes(field.type));
  const optional = state.sections.filter(section => !section.required);
  const idsOf = key => { const value = values[key]; return Array.isArray(value) ? value : typeof value === "string" && value ? [value] : []; };

  return <Panel title="Isi undangan" description={state.template.name + " · revisi " + state.revision}
    actions={<span className="ta-record-actions">
      <Badge tone={state.completeness.ready ? "green" : "amber"}>{state.completeness.ready ? "Lengkap" : "Belum lengkap"}</Badge>
      {dirty && <Badge tone="amber">Belum disimpan</Badge>}</span>}>
    <form className="ta-form" noValidate onSubmit={async event => {
      event.preventDefault();
      if (await op.execute(() => save())) { notify("Isi undangan disimpan."); reload(); }
    }}>
      {!state.writable && <p className="ta-live-banner" role="note"><Badge tone="gray">Hanya baca</Badge> Isi undangan ini tidak dapat diubah lagi
        (pesanan dibatalkan atau masa simpan undangan berakhir).</p>}
      {state.writable && order.productionStatus === "PUBLISHED" && <p className="ta-live-banner" role="note"><Badge tone="green">Terbit</Badge> Perubahan
        yang disimpan langsung tampil di link undangan.</p>}
      <div className="ta-form-grid">
        {contentFields.map(field => <FieldInput key={field.key} field={field} value={values[field.key]} disabled={disabled}
          error={issues["personalization." + field.key]} onChange={value => set(field.key, value)}/>)}
        {mediaFields.map(field => <MediaField key={field.key} field={field} ids={idsOf(field.key)} media={media} limits={state.limits}
          disabled={disabled} busy={uploading === field.key} error={issues["personalization." + field.key]}
          onUpload={(file, replace) => upload(field, file, replace)} onRemove={remove}/>)}
      </div>
      {optional.length > 0 && <fieldset className="ta-live-fieldset ta-field-wide"><legend>Bagian opsional yang ditampilkan</legend>
        <div className="ta-record-actions">{optional.map(section => <label key={section.key} className="ta-field-check">
          <input type="checkbox" disabled={disabled} checked={sections[section.key] !== false}
            onChange={event => setDraft({ values, sections: { ...sections, [section.key]: event.target.checked } })}/>{prettify(section.key)}</label>)}</div>
      </fieldset>}
      {issues.personalization && <p className="ta-error-text" role="alert">{issues.personalization}</p>}
      <OperationError error={op.error && !op.error.fields ? op.error : null} onReload={reload}/>
      <div className="ta-form-actions">
        <a className="ta-btn ta-btn-outline" href={"/api/admin/" + path + "/preview"} target="_blank" rel="noreferrer">Pratinjau</a>
        {dirty && <Button disabled={op.busy} onClick={() => setDraft(null)}>Batalkan perubahan</Button>}
        <Button type="submit" variant={onPublish ? undefined : "primary"} disabled={disabled || !dirty}>{op.busy ? "Menyimpan…" : "Simpan"}</Button>
        {onPublish && <Button variant="primary" disabled={op.busy || !state.writable} onClick={async () => {
          // Unsaved edits are saved first so the published page shows exactly what is on screen.
          if (dirty && !await op.execute(() => save())) return;
          if (dirty) reload();
          onPublish();
        }}>{dirty ? "Simpan & terbitkan" : "Terbitkan"}</Button>}
      </div>
      <small className="ta-muted">Pratinjau menampilkan isi yang sudah disimpan.</small>
    </form>
  </Panel>;
}

// Signed review link for the customer (valid 72 hours while the order waits for review, revision or publication).
export function ReviewLink({ order }) {
  const [link, setLink] = useState(null);
  const op = useOperation();
  const notify = useFeedback();
  const digits = String(order.contactWhatsapp ?? "").replace(/\D/g, "");
  return <div className="ta-live-stack">
    <div className="ta-record-actions">
      <Button disabled={op.busy} onClick={() => op.execute(async () => {
        const { data } = await adminRequest("manual-orders/" + order.id + "/review-link", { method: "POST" });
        setLink(data);
      })}>{link ? "Buat ulang link tinjauan" : "Buat link tinjauan untuk pelanggan"}</Button>
      {link && <>
        <a className="ta-btn ta-btn-primary" target="_blank" rel="noreferrer" href={link.url}>Buka</a>
        <Button onClick={async () => { if (await copyText(link.url)) notify("Link disalin: " + link.url); else window.prompt("Salin link:", link.url); }}>Salin link</Button>
        <a className="ta-btn ta-btn-outline" target="_blank" rel="noreferrer" href={"https://wa.me/" + digits + "?text=" + encodeURIComponent(
          "Halo " + order.contactName + ", berikut pratinjau undangan Anda untuk ditinjau: " + link.url + "\nMohon balas setuju atau sebutkan revisinya. Terima kasih!")}>
          Kirim via WhatsApp</a></>}
    </div>
    {link && <p className="ta-muted"><a className="ta-inline-link" href={link.url} target="_blank" rel="noreferrer">{link.url}</a></p>}
    {link && <small className="ta-muted">Berlaku sampai {formatDate(link.expiresAt)} dan tertutup saat pesanan kembali dikerjakan atau sudah terbit.</small>}
    <OperationError error={op.error}/>
  </div>;
}
