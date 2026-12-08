// Assisted Order PRD v1.4 §3: how customers order, stored in platform_settings (no migration).
// - ADMIN_ASSISTED (default for the soft launch): customers order through WhatsApp; no new self-service order or
//   payment session may be created. Existing orders, their running payments, webhooks and refunds keep working.
// - SELF_SERVICE: the website checkout only.  - HYBRID: both.
// A missing or malformed mode reads as ADMIN_ASSISTED, so new payment initiation fails closed.
import { z } from "zod";
import { UserError } from "./http.mjs";
import { normalizePhone } from "./phone.mjs";

export const serviceModes = ["ADMIN_ASSISTED", "SELF_SERVICE", "HYBRID"];
export const defaultServiceMode = "ADMIN_ASSISTED";
const keys = { mode: "order.service_mode", whatsapp: "order.whatsapp_number" };

// Admin form input. whatsappNumber: an Indonesian mobile number in any usual spelling, or "" to clear it. revision:
// the value read with the form ("0" when nothing was saved yet); a different current value answers 409.
export const orderSettingsInput = z.strictObject({
  serviceMode: z.enum(serviceModes),
  whatsappNumber: z.string().trim().max(32),
  revision: z.string().max(40),
  reason: z.string().trim().min(1).max(500),
});

export async function readOrderSettings(db) {
  const { rows } = await db.query(
    `SELECT key, value FROM public.platform_settings WHERE key = ANY($1::text[])`, [[keys.mode, keys.whatsapp]]);
  const { rows: [stamp] } = await db.query(
    `SELECT to_char(max(updated_at) AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS revision
     FROM public.platform_settings WHERE key = ANY($1::text[])`, [[keys.mode, keys.whatsapp]]);
  const value = key => rows.find(row => row.key === key)?.value;
  const mode = value(keys.mode);
  const number = value(keys.whatsapp);
  return {
    serviceMode: serviceModes.includes(mode) ? mode : defaultServiceMode,
    // Stored as +628…; wa.me takes the digits only.
    whatsappNumber: typeof number === "string" ? normalizePhone(number) : null,
    revision: stamp?.revision ?? "0",
  };
}

// What the public catalog may show: the mode and the business number, nothing else.
export async function publicOrderSettings(db) {
  const { serviceMode, whatsappNumber } = await readOrderSettings(db);
  return { serviceMode, whatsappNumber, whatsappDigits: whatsappNumber ? whatsappNumber.slice(1) : null };
}

// Called inside the transaction that would create a new self-service order (purchase, "Bayar ulang", extension).
export async function assertSelfServiceOpen(db) {
  const { serviceMode } = await readOrderSettings(db);
  if (serviceMode === "ADMIN_ASSISTED") {
    throw new UserError("SELF_SERVICE_DISABLED", "Pemesanan saat ini dibantu admin. Silakan pesan lewat WhatsApp.");
  }
}

// Saves both settings at once (admin API). Returns { before, after } for the audit log; throws { code } on a stale
// revision or an invalid number so the caller can map it to its own error type.
export async function writeOrderSettings(db, actor, input) {
  await db.query("SELECT pg_advisory_xact_lock(hashtext('platform_settings:order'))");
  const before = await readOrderSettings(db);
  if (input.revision !== before.revision) {
    throw Object.assign(new Error("Pengaturan pemesanan sudah diubah di tempat lain. Muat ulang halaman."), { code: "STALE_REVISION" });
  }
  const number = input.whatsappNumber ? normalizePhone(input.whatsappNumber) : null;
  if (input.whatsappNumber && !number) {
    throw Object.assign(new Error("Nomor WhatsApp tidak valid. Gunakan nomor HP Indonesia, contoh 0812-3456-7890."),
      { code: "INVALID_WHATSAPP", field: "whatsappNumber" });
  }
  const upsert = (key, value) => db.query(
    `INSERT INTO public.platform_settings (key, value, updated_by, updated_at) VALUES ($1, $2::jsonb, $3, clock_timestamp())
     ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_by = EXCLUDED.updated_by, updated_at = EXCLUDED.updated_at`,
    [key, JSON.stringify(value), actor]);
  await upsert(keys.mode, input.serviceMode);
  if (number) await upsert(keys.whatsapp, number);
  else await db.query("DELETE FROM public.platform_settings WHERE key = $1", [keys.whatsapp]);
  const after = await readOrderSettings(db);
  return { before, after };
}
