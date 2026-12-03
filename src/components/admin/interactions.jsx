"use client";

import * as Dialog from "@radix-ui/react-dialog";
import { motion, useReducedMotion } from "motion/react";
import { CheckCircle2, ChevronLeft, ChevronRight, Clipboard, Download, Search, X } from "lucide-react";
import { createContext, useContext, useEffect, useState, useSyncExternalStore } from "react";
import { demoDay } from "@/lib/admin/config";
import { dayShift, exportCsv } from "@/lib/admin/format";
import { reasonField } from "@/lib/admin/validation";
import { Button, Empty, IconButton } from "./ui";

const Feedback = createContext(null);
export function useFeedback() { return useContext(Feedback); }

export function FeedbackProvider({ children }) {
  const [toast, setToast] = useState(null);
  const reduced = useReducedMotion();
  useEffect(() => {
    if (!toast) return;
    const timer = window.setTimeout(() => setToast(null), 4500);
    return () => window.clearTimeout(timer);
  }, [toast]);
  return <Feedback.Provider value={(message, good = true) => setToast({ message, good })}>
    {children}
    {toast && <motion.div className="ta-toast" data-good={toast.good} role={toast.good ? "status" : "alert"} initial={reduced ? false : { opacity: 0, y: 6 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: .16 }}>
      {toast.good && <CheckCircle2 size={19} aria-hidden="true" />}<span>{toast.message}</span>
      <IconButton aria-label="Tutup pemberitahuan" onClick={() => setToast(null)}><X size={16} /></IconButton>
    </motion.div>}
  </Feedback.Provider>;
}

const subscribeToMount = () => () => {};
const browserMounted = () => true;
const serverMounted = () => false;

export function Modal({ open, onChange, title, description, children, drawer = false }) {
  const mounted = useSyncExternalStore(subscribeToMount, browserMounted, serverMounted);
  return <Dialog.Root open={open} onOpenChange={onChange}>
    {open && mounted && <Dialog.Portal container={document.getElementById("ta-portals") ?? undefined}>
      <Dialog.Overlay className="ta-overlay" />
      <Dialog.Content className={"ta-dialog" + (drawer ? " ta-drawer" : "")} {...(!description && { "aria-describedby": undefined })}>
        <header><div><Dialog.Title>{title}</Dialog.Title>{description && <Dialog.Description>{description}</Dialog.Description>}</div>
          <Dialog.Close asChild><IconButton aria-label="Tutup dialog"><X size={20} /></IconButton></Dialog.Close></header>
        {children}
      </Dialog.Content>
    </Dialog.Portal>}
  </Dialog.Root>;
}

export function ConfirmDialog({ open, onChange, title, description, action = "Konfirmasi", reasonRequired = true, danger = false, onConfirm }) {
  return <Modal open={open} onChange={onChange} title={title} description={description}>
    {open && <ConfirmForm action={action} reasonRequired={reasonRequired} danger={danger} onCancel={() => onChange(false)} onConfirm={onConfirm} />}
  </Modal>;
}

function ConfirmForm({ action, reasonRequired, danger, onCancel, onConfirm }) {
  const [reason, setReason] = useState("");
  const [error, setError] = useState("");
  return <form className="ta-form" onSubmit={(event) => {
    event.preventDefault();
    const parsed = reasonField.safeParse(reason);
    if (reasonRequired && !parsed.success) { setError(parsed.error.issues[0].message); return; }
    const issue = onConfirm(reason.trim());
    if (issue) setError(issue);
  }}>
    {reasonRequired && <label className="ta-field">Alasan admin<textarea rows={3} value={reason} onChange={(event) => setReason(event.target.value)} aria-invalid={!!error} /></label>}
    {error && <p className="ta-error-text" role="alert">{error}</p>}
    <div className="ta-form-actions"><Button onClick={onCancel}>Batal</Button><Button type="submit" variant={danger ? "danger" : "primary"}>{action}</Button></div>
  </form>;
}

export function CopyButton({ value, children = "Salin" }) {
  const notify = useFeedback();
  return <Button onClick={async () => {
    try { await navigator.clipboard.writeText(value); notify("Disalin ke papan klip."); }
    catch { notify("Clipboard tidak tersedia di browser ini.", false); }
  }}><Clipboard size={15} aria-hidden="true" />{children}</Button>;
}

export function ExportButton({ filename, headings, rows }) {
  return <Button onClick={() => exportCsv(filename, headings, rows)} disabled={!rows.length}><Download size={16} aria-hidden="true" /> Ekspor CSV</Button>;
}

export function SearchInput({ value, onChange, placeholder = "Cari data…", label = "Cari data" }) {
  return <label className="ta-search"><Search size={17} aria-hidden="true" /><span className="sr-only">{label}</span>
    <input type="search" value={value} onChange={(event) => onChange(event.target.value)} placeholder={placeholder} />
  </label>;
}

export function SelectFilter({ label, value, onChange, options, className }) {
  return <label className={className ?? "ta-select-filter"}><span className="sr-only">{label}</span>
    <select value={value} onChange={(event) => onChange(event.target.value)}>{options.map(([key, name]) => <option key={key} value={key}>{name}</option>)}</select>
  </label>;
}

export function Tabs({ items, value, onChange, label = "Tampilan" }) {
  return <div className="ta-tabs" role="group" aria-label={label}>
    {items.map(([key, text]) => <button type="button" key={key} aria-pressed={key === value} onClick={() => onChange(key)}>{text}</button>)}
  </div>;
}

export function DataTable({ columns, rows, rowKey = (item) => item.id, empty = "Tidak ada hasil" }) {
  if (!rows.length) return <Empty title={empty}><p>Coba ubah kata kunci atau filter.</p></Empty>;
  return <div className="ta-table-wrap" tabIndex={0} role="region" aria-label="Tabel data, geser untuk melihat seluruh kolom">
    <table className="ta-table"><thead><tr>{columns.map((column) => <th key={column.key} scope="col">{column.label}</th>)}</tr></thead>
      <tbody>{rows.map((item) => <tr key={rowKey(item)}>{columns.map((column) => <td key={column.key}>{column.render ? column.render(item) : item[column.key] ?? "—"}</td>)}</tr>)}</tbody>
    </table>
  </div>;
}

export function Pagination({ page, total, size, change, changeSize }) {
  const count = Math.max(1, Math.ceil(total / size));
  return <div className="ta-pagination">
    <span>{total ? (page - 1) * size + 1 : 0}–{Math.min(page * size, total)} dari {total} hasil</span>
    <div>
      {changeSize && <SelectFilter label="Baris per halaman" value={size} onChange={(value) => changeSize(Number(value))} options={[[8, "8 per halaman"], [16, "16 per halaman"], [24, "24 per halaman"]]} />}
      <IconButton aria-label="Halaman sebelumnya" disabled={page <= 1} onClick={() => change(page - 1)}><ChevronLeft size={17} /></IconButton>
      <span className="ta-page-count" aria-live="polite">{page} / {count}</span>
      <IconButton aria-label="Halaman berikutnya" disabled={page >= count} onClick={() => change(page + 1)}><ChevronRight size={17} /></IconButton>
    </div>
  </div>;
}

const periods = [["1", "Hari ini"], ["7", "7 hari terakhir"], ["30", "30 hari terakhir"], ["90", "90 hari terakhir"], ["custom", "Rentang khusus"]];
export const initialRange = { mode: "30", start: dayShift(-29), end: demoDay };

export function DateRange({ value, onChange }) {
  const invalid = value.mode === "custom" && (!value.start || !value.end || value.start > value.end);
  return <div className="ta-range">
    <SelectFilter label="Rentang tanggal" value={value.mode} options={periods} onChange={(mode) => onChange(mode === "custom" ? { ...value, mode }
      : { mode, start: dayShift(1 - Number(mode)), end: demoDay })} />
    {value.mode === "custom" && <><label><span>Tanggal mulai</span><input type="date" value={value.start} onChange={(event) => onChange({ ...value, start: event.target.value })} /></label>
      <label><span>Tanggal akhir</span><input type="date" value={value.end} onChange={(event) => onChange({ ...value, end: event.target.value })} /></label></>}
    {invalid && <span className="ta-error-text" role="status">Periksa urutan tanggal.</span>}
  </div>;
}

export function resolvedRange(value) {
  return value.start && value.end && value.start <= value.end ? value : initialRange;
}
