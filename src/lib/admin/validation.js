import { z } from "zod";

const required = z.string().trim().min(1, "Kolom ini wajib diisi.");
const count = z.coerce.number().int().min(0, "Gunakan angka 0 atau lebih.");
const positive = count.min(1, "Gunakan angka minimal 1.");
export const slugField = required.regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, "Gunakan huruf kecil, angka, dan tanda hubung.");
export const releaseField = required.regex(/^\d+\.\d+\.\d+$/, "Gunakan format seperti 1.0.0.");
export const emailField = required.email("Masukkan email yang valid.");
export const reasonField = required.min(8, "Masukkan alasan minimal 8 karakter.");
export const linkField = required.refine((value) => /^\/(?!\/)[^\s]*$/.test(value) || /^https:\/\/[^\s]+$/.test(value), "Gunakan tautan HTTPS atau jalur dalam situs.");
const day = required.regex(/^\d{4}-\d{2}-\d{2}$/, "Pilih tanggal yang valid.");

export const templateMetadata = z.object({ name: required.max(80), slug: slugField, categoryId: required, description: required.max(500) });
export const versionSchema = z.object({ number: releaseField, notes: required.max(600) });
export const manifestSchema = z.array(z.object({
  id: slugField, label: required.max(90), type: z.enum(["text", "image", "date", "location", "music", "section"]),
  required: z.boolean(), limit: positive.max(1000), defaultValue: z.string().max(1000),
})).min(1, "Tambahkan minimal satu bidang.").max(20).refine((rows) => new Set(rows.map(({ id }) => id)).size === rows.length, "ID bidang harus berbeda.");

export const resourceSchemas = {
  categories: z.object({ name: required.max(60), slug: slugField, description: required.max(250), order: positive }),
  bundles: z.object({ name: required.max(60), description: required.max(350), price: positive, duration: positive, activation: positive,
    photos: count, music: count, features: required.max(350), extension: z.boolean(), extensionPrice: count }),
  vouchers: z.object({ name: required.toUpperCase().regex(/^[A-Z0-9-]{3,28}$/, "Gunakan 3–28 huruf kapital, angka, atau tanda hubung."),
    description: required.max(350), discountType: z.enum(["fixed", "percent"]), discount: positive, minimum: count, maximum: count, start: day, end: day,
    limit: positive, perCustomer: positive, eligibleBundles: z.array(z.string()), eligibleTemplates: z.array(z.string()),
  }).refine((value) => value.start <= value.end, { path: ["end"], message: "Tanggal akhir harus sama atau setelah tanggal mulai." })
    .refine((value) => value.discountType !== "percent" || value.discount <= 100, { path: ["discount"], message: "Persentase tidak boleh lebih dari 100%." })
    .refine((value) => value.perCustomer <= value.limit, { path: ["perCustomer"], message: "Batas per pelanggan tidak boleh melebihi kuota." }),
};
export const contentSchemas = {
  hero: z.object({ title: required.max(90), description: required.max(250), cta: required.max(40), href: linkField, image: required }),
  banner: z.object({ title: required.max(90), description: required.max(250), cta: required.max(40), href: linkField, image: required, active: z.boolean() }),
  faq: z.object({ question: required.max(200), answer: required.max(600) }),
  footer: z.object({ text: required.max(250), email: emailField, copyright: required.max(100) }),
};
export const settingsSchemas = {
  general: z.object({ platform: required.max(70), email: emailField, support: emailField, language: required, timezone: required, logo: z.string() }),
  payment: z.object({ paymentEnvironment: z.enum(["sandbox", "production"]), webhook: linkField }),
  storage: z.object({ bucket: required.regex(/^[a-z0-9-]{3,63}$/, "Gunakan 3–63 huruf kecil, angka, atau tanda hubung.") }),
  security: z.object({ admin: required.max(80), adminEmail: emailField }),
  notifications: z.object({ paymentAlerts: z.boolean(), refundAlerts: z.boolean(), storageAlerts: z.boolean(), expiryAlerts: z.boolean() }),
};
