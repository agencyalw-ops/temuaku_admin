import { z } from "zod";

export class EngineError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

export const componentNames = ["opening", "countdown", "gallery", "music_player", "google_maps", "animations"];
const fieldKey = z.string().max(80).regex(/^[a-z][a-z0-9_]*$/);
const sectionKey = z.string().max(80).regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/);
const slot = z.number().int().min(1).max(3);
const reserved = new Set(["image_1", "image_2", "image_3", "event_date_iso", "maps_url", "__proto__", "constructor", "prototype"]);
const field = z.object({
  key: fieldKey,
  type: z.enum(["text", "textarea", "date", "datetime", "image", "images", "audio", "location", "boolean"]),
  required: z.boolean(),
  label: z.string().optional(),
  maxLength: z.number().int().positive().max(5000).optional(),
  maxItems: z.number().int().positive().max(100).optional(),
});
const section = z.object({
  key: sectionKey,
  file: z.string().regex(/^sections\/[a-z0-9]+(?:-[a-z0-9]+)*\.html$/),
  order: z.number().int().positive(),
  required: z.boolean(),
  enabled: z.boolean(),
});
// label: name shown on the admin image input ("Foto cover"); not rendered.
const image = z.object({ slot, key: z.string(), filename: z.string(), label: z.string().trim().min(1).max(80).optional() });
export const templateManifest = z.object({
  schemaVersion: z.literal(2),
  name: z.string().min(1).max(120),
  version: z.string().min(1).max(40).optional(),
  category: z.string().min(1).optional(),
  stylesheet: z.literal("style.css"),
  images: z.object({ maxSlots: z.literal(3), thumbnailSlot: slot.nullable().optional(), slots: z.array(image).max(3) }),
  sections: z.array(section).min(1),
  fields: z.array(field).max(100),
  components: z.array(z.enum(componentNames)).max(componentNames.length),
});

const noDuplicates = values => new Set(values).size === values.length;

export function parseManifest(input) {
  const parsed = templateManifest.safeParse(input);
  if (!parsed.success) throw new EngineError("INVALID_MANIFEST", "Manifest template v2 tidak valid.");
  const data = parsed.data;
  if (!noDuplicates(data.sections.map(row => row.key)) || !noDuplicates(data.sections.map(row => row.order)) ||
    !noDuplicates(data.sections.map(row => row.file)) || !noDuplicates(data.components) ||
    !noDuplicates(data.fields.map(row => row.key)) || data.fields.some(row => reserved.has(row.key)) ||
    !noDuplicates(data.images.slots.map(row => row.slot)) ||
    data.sections.some(row => row.required && !row.enabled) ||
    data.images.slots.some(row => row.key !== "image_" + row.slot || row.filename !== "image-0" + row.slot + ".webp") ||
    (data.images.thumbnailSlot && !data.images.slots.some(row => row.slot === data.images.thumbnailSlot))) {
    throw new EngineError("INVALID_MANIFEST", "Manifest memuat referensi, urutan, atau slot yang tidak valid.");
  }
  return data;
}

const coordinates = {
  latitude: z.number().min(-90).max(90),
  longitude: z.number().min(-180).max(180),
};
// Customer editor form (User Backend PRD §08): venue + address, optional coordinates. The label shown and the Maps
// link are always derived on the server; customers never supply a URL.
const venue = z.object({
  venue: z.string().trim().min(1).max(150),
  address: z.string().trim().max(300).optional(),
  latitude: coordinates.latitude.optional(),
  longitude: coordinates.longitude.optional(),
}).strict().refine(value => (value.latitude === undefined) === (value.longitude === undefined)).transform(value => ({
  label: value.address ? value.venue + ", " + value.address : value.venue,
  ...(value.latitude !== undefined && { latitude: value.latitude, longitude: value.longitude }),
}));
const location = z.union([
  z.string().trim().min(1).max(300).transform(label => ({ label })),
  z.object({ label: z.string().trim().min(1).max(300), ...coordinates }).strict(),
  venue,
]);

// Fields the customer can fill: the manifest fields plus one optional photo per design image slot (image_1..image_3,
// keys the manifest reserves). An empty slot keeps the template's own image; a replacement counts toward the package
// photo limit like any other photo.
export function customerFields(manifest) {
  const slots = (manifest?.images?.slots ?? []).map(slot => ({
    key: "image_" + slot.slot, type: "image", required: false, label: slot.label ?? "Foto desain " + slot.slot, designSlot: slot.slot,
  }));
  return [...slots, ...(manifest?.fields ?? [])];
}

// Sample values of the admin preview and the public demo, for the standard field keys (templates/shared/fields.json).
// Any other field shows its label.
const previewValues = Object.freeze({
  groom_name: "Aditya", bride_name: "Anindya", mempelai: "Aditya & Anindya",
  event_date: "2027-01-15T10:00:00+07:00", event_location: "Jakarta", venue_name: "Gedung Kirana",
  reception_date: "2027-01-15T19:00:00+07:00", reception_location: "Gedung Kirana, Jakarta Selatan",
  groom_full_name: "Aditya Pratama, S.T.", bride_full_name: "Anindya Kirana Putri, S.Ds.",
  groom_order: "Putra pertama dari", bride_order: "Putri kedua dari",
  groom_father: "Bapak Hartono Wibisono", groom_mother: "Ibu Sri Wahyuni",
  bride_father: "Bapak Rahmat Hidayat", bride_mother: "Ibu Dewi Lestari",
  groom_parents: "Putra pertama dari Bapak Hartono Wibisono & Ibu Sri Wahyuni",
  bride_parents: "Putri kedua dari Bapak Rahmat Hidayat & Ibu Dewi Lestari",
  quote_text: "Dan di antara tanda-tanda kekuasaan-Nya ialah Dia menciptakan untukmu pasangan hidup dari jenismu sendiri, " +
    "supaya kamu merasa tenteram kepadanya, dan dijadikan-Nya di antaramu rasa kasih dan sayang.",
  quote_source: "QS. Ar-Rum: 21",
  story_1_title: "2019 · Pertama bertemu",
  story_1_text: "Kami bertemu di perpustakaan kampus, berebut buku yang sama di rak paling atas.",
  story_2_title: "2023 · Saling mengenal keluarga",
  story_2_text: "Empat tahun berbagi cerita, kami memberanikan diri memperkenalkan satu sama lain kepada keluarga.",
  story_3_title: "2026 · Lamaran",
  story_3_text: "Di hadapan kedua keluarga, kami berjanji melangkah bersama ke jenjang pernikahan.",
  love_story: "Kami bertemu di perpustakaan kampus pada 2019. Empat tahun kemudian kami saling mengenal keluarga, " +
    "dan pada 2026 kami berjanji melangkah bersama ke jenjang pernikahan.",
  rsvp_note: "Mohon konfirmasi kehadiran Anda kepada keluarga mempelai paling lambat 8 Januari 2027.",
  bank_name: "Bank BCA", account_number: "1234 5678 90", account_holder: "Aditya Pratama",
  hashtag: "#AdityaAnindyaMenikah",
  closing_message: "Merupakan suatu kehormatan dan kebahagiaan bagi kami apabila Bapak/Ibu/Saudara/i berkenan hadir " +
    "dan memberikan doa restu.",
});

export function fieldSchema(definition) {
  switch (definition.type) {
    case "text":
    case "textarea": {
      const value = z.string().trim().max(definition.maxLength ?? 2000);
      return definition.required ? value.min(1) : value;
    }
    case "date": return z.iso.date();
    case "datetime": return z.iso.datetime({ offset: true });
    case "location": return location;
    case "boolean": return z.boolean();
    case "images": return z.array(z.uuid()).min(definition.required ? 1 : 0).max(definition.maxItems ?? 100);
    default: return z.uuid();
  }
}

function previewValue(definition) {
  switch (definition.type) {
    case "text":
    case "textarea": return (previewValues[definition.key] ?? definition.label ?? "Contoh").slice(0, definition.maxLength ?? 2000);
    case "date": return "2027-01-15";
    case "datetime": return previewValues[definition.key] ?? previewValues.event_date;
    case "location": return previewValues[definition.key] ?? previewValues.event_location;
    case "boolean": return true;
    default: return undefined;
  }
}

function mapsLink(value) {
  const url = new URL("https://www.google.com/maps/search/");
  url.searchParams.set("api", "1");
  url.searchParams.set("query", "latitude" in value ? value.latitude + "," + value.longitude : value.label);
  return url.href;
}

function displayValue(kind, value) {
  if (kind === "boolean") return value ? "Ya" : "Tidak";
  if (kind === "location") return value.label;
  if (kind === "date" || kind === "datetime") {
    const format = new Intl.DateTimeFormat("id-ID", {
      dateStyle: "long", ...(kind === "datetime" && { timeStyle: "short" }),
      timeZone: kind === "date" ? "UTC" : "Asia/Jakarta",
    });
    return format.format(new Date(value));
  }
  return value;
}

// preview: sample values (admin/demo). draft: the owner's saved values where required fields may still be empty
// (private preview of an unfinished draft); publication and public rendering never use draft mode.
export function personalize(manifest, input, { preview = false, draft = false, maxPhotos, maxMusicBytes } = {}) {
  if (!preview && (!input || typeof input !== "object" || Array.isArray(input))) {
    throw new EngineError("INVALID_PERSONALIZATION", "Data undangan tidak valid.");
  }
  const text = new Map();
  const photos = new Map();
  const audio = new Map();
  let eventDate = null;
  let maps = null;
  for (const definition of customerFields(manifest)) {
    const raw = preview ? previewValue(definition) : Object.hasOwn(input, definition.key) ? input[definition.key] : undefined;
    if (raw === undefined && (!definition.required || preview || draft)) {
      if (["image", "images"].includes(definition.type)) photos.set(definition.key, []);
      else if (definition.type === "audio") audio.set(definition.key, null);
      else text.set(definition.key, "");
      continue;
    }
    const parsed = fieldSchema(definition).safeParse(raw);
    if (!parsed.success) throw new EngineError("INVALID_PERSONALIZATION", "Bidang undangan belum valid.");
    const { key, type } = definition;
    const { data } = parsed;
    if (type === "image" || type === "images") photos.set(key, type === "image" ? [data] : data);
    else if (type === "audio") audio.set(key, data);
    else {
      text.set(key, displayValue(type, data));
      if (type === "datetime" && (key === "event_date" || !eventDate)) eventDate = new Date(data).toISOString();
      if (type === "location" && (key === "event_location" || !maps)) maps = mapsLink(data);
    }
  }
  const photoIds = [...new Set([...photos.values()].flat())];
  const audioIds = [...new Set([...audio.values()].filter(Boolean))];
  if (!preview && (!Number.isSafeInteger(maxPhotos) || maxPhotos < 0 || photoIds.length > maxPhotos || audioIds.length > 1 ||
      (audioIds.length && (maxMusicBytes === undefined || maxMusicBytes <= 0)))) {
    throw new EngineError("BUNDLE_LIMIT", "Media undangan melebihi batas paket.");
  }
  text.set("event_date_iso", eventDate ?? "");
  return { text, photos, audio, photoIds, audioIds, eventDate, maps };
}

// Sample data for the admin preview, the public demo and validation: sample text, the design images as gallery, and
// the version's sample photos (if uploaded) in place of customer photo fields. Never used for a real invitation.
export function previewContext(information) {
  const sample = personalize(information.manifest, {}, { preview: true });
  for (const [field, url] of information.sampleUrls ?? []) {
    if (sample.photos.has(field) && !sample.photos.get(field).length) sample.photos.set(field, [url]);
  }
  return { ...sample, gallery: [...information.imageUrls.values()], music: null };
}
