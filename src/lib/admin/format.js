import { demoDay } from "./config";

const numberFormatter = new Intl.NumberFormat("id-ID");
const moneyFormatter = new Intl.NumberFormat("id-ID", { style: "currency", currency: "IDR", maximumFractionDigits: 0 });
const dateFormatter = new Intl.DateTimeFormat("id-ID", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
const dateTimeFormatter = new Intl.DateTimeFormat("id-ID", { dateStyle: "medium", timeStyle: "short", timeZone: "Asia/Jakarta" });

export const number = (value) => numberFormatter.format(value ?? 0);
export const money = (value) => moneyFormatter.format(value ?? 0);
export const date = (value) => value ? dateFormatter.format(new Date(value.length === 10 ? value + "T00:00:00Z" : value)) : "—";
export const dateTime = (value) => value?.includes("T") ? dateTimeFormatter.format(new Date(value)) + " WIB" : date(value);
export const size = (mb) => mb >= 1024 ? number(Math.round(mb / 102.4) / 10) + " GB" : number(Math.round(mb * 10) / 10) + " MB";
export const byId = (rows, id) => rows.find((row) => row.id === id);
export const slugify = (name) => name.toLowerCase().normalize("NFKD").replace(/[\u0300-\u036f]/g, "").replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
export const dayShift = (count, start = demoDay) => new Date(Date.parse(start.slice(0, 10) + "T00:00:00Z") + count * 86400000).toISOString().slice(0, 10);
export const daysBetween = (start, end) => Math.round((Date.parse(end.slice(0, 10)) - Date.parse(start.slice(0, 10))) / 86400000);
export const demoTimestamp = (value = demoDay) => value + "T09:00:00+07:00";
export const shortMoney = (value) => value >= 1000000 ? "Rp" + number(Math.round(value / 100000) / 10) + " jt" : money(value);

export function exportCsv(filename, headings, rows) {
  function escapeCell(raw) {
    const value = String(raw ?? "");
    const safe = /^[=+@\-\t\r]/.test(value) ? "'" + value : value;
    return '"' + safe.replaceAll('"', '""') + '"';
  }
  const content = [headings, ...rows].map((row) => row.map(escapeCell).join(",")).join("\r\n");
  const url = URL.createObjectURL(new Blob(["\uFEFF", content], { type: "text/csv;charset=utf-8" }));
  const link = document.createElement("a");
  link.href = url;
  link.download = filename + ".csv";
  link.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}
