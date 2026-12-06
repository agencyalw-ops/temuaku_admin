// Single-file template import: one HTML document (markup + <style>) becomes the package pieces the wizard
// already knows how to stage — section fragments, a global stylesheet, image slot placeholders, and a manifest
// suggestion for fields/components. Nothing is stored here; the result is a plan the admin reviews and applies.
// Mechanical, safe adjustments are made automatically and reported. Anything that would change the meaning of
// the template (unknown components, invalid placeholders, too many sections or images) is returned as an issue.
import { parse, serializeOuter, defaultTreeAdapter as tree } from "parse5";
import { generate, ident, parse as parseCss, walk } from "css-tree";
import { componentNames } from "./engine/manifest.mjs";
import {
  cssImageFunctions, cssRules, fontPath, htmlAttributes, htmlTags, mediaPlaceholder, validateCss, validateHtml,
} from "../storage/verify.mjs";

export const importLimits = Object.freeze({ maxBytes: 1024 * 1024, slots: [1, 2, 3] });

// Removed together with their content: executable, embedded, form or metadata elements.
const dropped = new Set(("script noscript template style link meta title base head iframe frame frameset object embed applet " +
  "svg math canvas audio video source track input select textarea option optgroup datalist output map area param dialog").split(" "));
const textAttributes = new Set(["alt", "title", "aria-label", "datetime"]);
const componentTags = new Set(["section", "article", "div", "aside", "figure", "span", "time", "a"]);
const actions = new Map([["open-invitation", "opening"], ["toggle-music", "music_player"]]);
const reservedText = new Set(["event_date_iso"]);
const fieldKey = /^[a-z][a-z0-9_]*$/;
const knownLabels = {
  groom_name: "Nama mempelai pria", bride_name: "Nama mempelai wanita", event_date: "Tanggal acara",
  event_location: "Lokasi acara", venue_name: "Nama tempat acara", mempelai: "Nama mempelai",
  groom_photo: "Foto mempelai pria", bride_photo: "Foto mempelai wanita", couple_photo: "Foto pasangan",
  groom_parents: "Orang tua mempelai pria", bride_parents: "Orang tua mempelai wanita", quote_text: "Kutipan atau ayat",
  quote_source: "Sumber kutipan", reception_date: "Tanggal resepsi", reception_location: "Lokasi resepsi", love_story: "Cerita cinta",
  bank_name: "Nama bank", account_number: "Nomor rekening", account_holder: "Nama pemilik rekening",
};
// Names for design image slots, from the section the image first appears in.
const imageLabels = {
  COVER: "Foto cover", COUPLE: "Foto pasangan", COUNTDOWN: "Foto hitung mundur", EVENT: "Foto acara",
  GALLERY: "Foto galeri", LOCATION: "Foto lokasi", STORY: "Foto cerita", CLOSING: "Foto penutup",
};
const labelFor = key => knownLabels[key] ?? titleCase(key.replace(/_/g, "-"));
const sectionTypes = [
  ["COVER", ["cover", "hero", "opening", "sampul", "home", "pembuka", "intro"]],
  ["COUPLE", ["couple", "mempelai", "bride", "groom", "pengantin", "pasangan"]],
  ["COUNTDOWN", ["countdown", "hitung"]],
  ["EVENT", ["event", "acara", "agenda", "schedule", "jadwal", "akad", "resepsi"]],
  ["GALLERY", ["gallery", "galeri", "foto", "photo"]],
  ["LOCATION", ["location", "lokasi", "map", "maps", "peta", "venue"]],
  ["STORY", ["story", "cerita", "kisah", "journey", "love"]],
  ["CLOSING", ["closing", "penutup", "footer", "thanks", "terima"]],
];
const componentTypes = { countdown: "COUNTDOWN", gallery: "GALLERY", google_maps: "LOCATION", opening: "COVER" };

const attribute = (node, name) => node.attrs?.find(item => item.name === name)?.value;
function setAttribute(node, name, value) {
  const current = node.attrs.find(item => item.name === name);
  if (current) current.value = value;
  else node.attrs.push({ name, value });
}
const isElement = node => !!node?.tagName;
const elementChildren = node => (node.childNodes ?? []).filter(isElement);

function* elements(node) {
  for (const child of node.childNodes ?? []) {
    if (!isElement(child)) continue;
    yield child;
    yield* elements(child);
  }
}

function textOf(node) {
  if (node.nodeName === "#text") return node.value;
  return (node.childNodes ?? []).map(textOf).join("");
}

export function slugify(value) {
  return String(value ?? "").normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase()
    .replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 60).replace(/-+$/, "");
}

function titleCase(key) {
  return key.split("-").map(word => word.charAt(0).toUpperCase() + word.slice(1)).join(" ");
}

function tally(map, key) {
  map.set(key, (map.get(key) ?? 0) + 1);
}

function describe(node) {
  const id = attribute(node, "id");
  const className = attribute(node, "class")?.trim().split(/\s+/)[0];
  return "<" + node.tagName + (id ? "#" + id : "") + (className ? "." + className : "") + ">";
}

function mapsUrl(value) {
  const url = URL.parse(value);
  if (!url || !["http:", "https:"].includes(url.protocol)) return false;
  const host = url.hostname.replace(/^www\./, "");
  return host === "maps.app.goo.gl" || (host === "goo.gl" && url.pathname.startsWith("/maps")) ||
    host === "maps.google.com" || (/^google\.[a-z.]+$/.test(host) && url.pathname.startsWith("/maps"));
}

function createContext() {
  return {
    issues: [], changes: [], removedTags: new Map(), unwrappedTags: new Map(), removedAttributes: new Map(),
    links: 0, mapLinks: 0, inline: [], textFields: new Map(), components: new Set(),
    usesMaps: false, comments: 0, wrapperIds: new Map(), photoFields: new Map(),
  };
}

function issue(ctx, message) {
  if (!ctx.issues.includes(message)) ctx.issues.push(message);
}

function collectPlaceholders(ctx, text, where) {
  for (const match of text.matchAll(/\{\{([^{}]*)\}\}/g)) {
    const key = match[1].trim();
    if (key === "maps_url") issue(ctx, "{{maps_url}} hanya boleh dipakai sebagai href tautan, bukan teks (" + where + ").");
    else if (/^image_[1-3]$/.test(key)) issue(ctx, "{{" + key + "}} hanya boleh dipakai pada src gambar (" + where + ").");
    else if (!fieldKey.test(key) || key.length > 80) {
      issue(ctx, "Placeholder {{" + match[1] + "}} tidak valid. Gunakan huruf kecil, angka, dan garis bawah, diawali huruf.");
    } else if (!reservedText.has(key)) ctx.textFields.set(key, ctx.textFields.get(key) ?? "text");
  }
}

// Image slots: placeholders already written as {{image_N}} keep their slot. Other design images are grouped by
// their original src (an image used twice keeps one slot); images without src each get a slot of their own.
function assignImages(ctx, body) {
  const images = [...elements(body)].filter(node => node.tagName === "img");
  const reserved = new Set();
  for (const node of images) {
    const slot = /^\{\{image_([1-3])\}\}$/.exec(attribute(node, "src") ?? "")?.[1];
    if (slot) reserved.add(Number(slot));
  }
  const free = importLimits.slots.filter(slot => !reserved.has(slot));
  const bySource = new Map();
  const slots = new Map([...reserved].map(slot => [slot, { slot, source: null, alt: "", uses: 0, existing: true }]));
  let overflow = 0;
  let converted = 0;
  for (const node of images) {
    const src = (attribute(node, "src") ?? "").trim();
    const known = /^\{\{image_([1-3])\}\}$/.exec(src)?.[1];
    let slot = known ? Number(known) : null;
    if (!slot && mediaPlaceholder.test(src)) {
      // A customer photo field such as {{bride_photo}}: filled per invitation, not a design slot. Its alt text names
      // the field when no standard label exists.
      const key = src.slice(2, -2);
      if (!ctx.photoFields.get(key)) ctx.photoFields.set(key, (attribute(node, "alt") ?? "").trim().slice(0, 80));
      continue;
    }
    if (!slot) {
      slot = src && bySource.get(src);
      if (!slot) {
        slot = free.shift();
        if (!slot) { overflow++; node.attrs = node.attrs.filter(item => item.name !== "src"); continue; }
        if (src) bySource.set(src, slot);
        slots.set(slot, { slot, source: src && !/^data:/i.test(src) ? src.slice(0, 200) : null, alt: "", uses: 0, existing: false });
      }
      setAttribute(node, "src", "{{image_" + slot + "}}");
      converted++;
    }
    const entry = slots.get(slot);
    entry.uses++;
    entry.alt ||= (attribute(node, "alt") ?? "").trim().slice(0, 120);
  }
  if (overflow) {
    issue(ctx, "Template memakai lebih dari 3 gambar desain berbeda. Kurangi menjadi 3 gambar (slot 1–3) atau pakai gambar yang sama lebih dari sekali.");
  }
  const assigned = [...slots.values()].filter(entry => !entry.existing).length;
  if (converted) {
    ctx.changes.push(converted + " elemen <img> diarahkan ke " + assigned + " slot gambar ({{image_N}}). Upload filenya di tahap Gambar.");
  }
  return [...slots.values()].sort((a, b) => a.slot - b.slot);
}

// Each design slot is named after the section it first appears in ("Foto cover", "Foto galeri"); an alt text wins.
// The wizard shows the name on the image inputs and keeps it in the manifest (images.slots[].label).
function nameImages(images, sections) {
  const taken = new Map();
  for (const image of images) {
    const section = sections.find(item => item.html.includes("{{image_" + image.slot + "}}"));
    const alt = image.alt && !image.alt.includes("{{") ? image.alt.charAt(0).toUpperCase() + image.alt.slice(1) : "";
    let label = alt || (section ? imageLabels[section.type] ?? "Foto " + section.name : "Gambar " + image.slot);
    const count = (taken.get(label) ?? 0) + 1;
    taken.set(label, count);
    if (count > 1) label += " " + count;
    image.label = label.slice(0, 80);
    image.section = section?.key ?? null;
  }
}

function cleanAttributes(ctx, node) {
  const kept = [];
  for (const item of node.attrs) {
    const name = item.name.toLowerCase();
    const value = item.value;
    if (name === "src" && node.tagName === "img") { kept.push(item); continue; }
    if (name === "href" && node.tagName === "a") {
      if (/^#[a-zA-Z0-9_-]*$/.test(value) || value === "{{maps_url}}") {
        if (value === "{{maps_url}}") ctx.usesMaps = true;
        kept.push(item);
      } else if (mapsUrl(value)) {
        ctx.mapLinks++; ctx.usesMaps = true;
        kept.push({ name, value: "{{maps_url}}" });
      } else {
        ctx.links++;
        kept.push({ name, value: "#" });
      }
      continue;
    }
    if (name === "style") {
      const className = "tpl-inline-" + (ctx.inline.length + 1);
      ctx.inline.push({ className, css: value });
      const classes = node.attrs.find(entry => entry.name === "class");
      if (classes) classes.value = (classes.value + " " + className).trim();
      else kept.push({ name: "class", value: className });
      continue;
    }
    if (name === "data-action") {
      const component = actions.get(value);
      if (node.tagName !== "button" || !component) { tally(ctx.removedAttributes, name); continue; }
      ctx.components.add(component);
      kept.push(item);
      continue;
    }
    if (name === "data-component") {
      if (!componentNames.includes(value)) {
        issue(ctx, "Komponen data-component=\"" + value + "\" tidak dikenal. Pilihan: " + componentNames.join(", ") + ".");
      } else if (!componentTags.has(node.tagName)) {
        issue(ctx, "data-component=\"" + value + "\" harus dipasang pada " + [...componentTags].join(", ") + ", bukan <" + node.tagName + ">.");
      } else ctx.components.add(value);
      kept.push(item);
      continue;
    }
    if (htmlAttributes.has(name) || /^aria-[a-z][a-z-]*$/.test(name)) {
      if (value.includes("{{")) {
        if (textAttributes.has(name)) collectPlaceholders(ctx, value, "atribut " + name);
        else issue(ctx, "Placeholder tidak boleh dipakai di atribut " + name + " pada " + describe(node) + ".");
      }
      kept.push({ name, value });
      continue;
    }
    tally(ctx.removedAttributes, /^on/.test(name) ? "on*" : name);
  }
  node.attrs = kept;
}

function sanitize(ctx, node) {
  for (const child of [...(node.childNodes ?? [])]) {
    if (child.nodeName === "#comment") { tree.detachNode(child); ctx.comments++; continue; }
    if (child.nodeName === "#text") { collectPlaceholders(ctx, child.value, "teks"); continue; }
    if (!isElement(child)) { tree.detachNode(child); continue; }
    const tag = child.tagName.toLowerCase();
    if (dropped.has(tag) || child.namespaceURI !== "http://www.w3.org/1999/xhtml") {
      tally(ctx.removedTags, tag); tree.detachNode(child); continue;
    }
    if (!htmlTags.has(tag)) {
      sanitize(ctx, child);
      tally(ctx.unwrappedTags, tag);
      for (const grandchild of [...child.childNodes]) { tree.detachNode(grandchild); tree.insertBefore(node, grandchild, child); }
      tree.detachNode(child);
      continue;
    }
    cleanAttributes(ctx, child);
    sanitize(ctx, child);
  }
}

const sectionLike = node => node.tagName === "section" || attribute(node, "data-section") !== undefined;
const meaningful = node => isElement(node)
  ? ["img", "hr"].includes(node.tagName) || [...elements(node)].some(child => child.tagName === "img") || textOf(node).trim() !== ""
  : node.nodeName === "#text" && node.value.trim() !== "";

// Outermost <section>/[data-section] elements are sections. Content outside them (a nav or footer) becomes its own
// section in document order. Without any section marker, the whole body is one section.
// Elements that wrap sections (and a class on <body>) are kept as each section's ancestor chain: templates commonly
// scope every rule under a root class (".theme section", ".theme *"), which only matches when the section still sits
// inside an element with that class. A wrapper id would repeat in every section, so it becomes the class
// "tpl-root-<id>" and #id selectors are rewritten to it (see cleanCss).
function wrapperOf(ctx, node, tagName) {
  const classes = (attribute(node, "class") ?? "").split(/\s+/).filter(name => /^-?[A-Za-z_][A-Za-z0-9_-]*$/.test(name));
  const id = attribute(node, "id");
  if (id && /^[A-Za-z][A-Za-z0-9_-]*$/.test(id)) {
    const className = "tpl-root-" + id;
    ctx.wrapperIds.set(id, className);
    classes.push(className);
  }
  const attrs = classes.length ? [{ name: "class", value: [...new Set(classes)].join(" ") }] : [];
  for (const name of ["lang", "dir", "role"]) {
    const value = attribute(node, name);
    if (value !== undefined) attrs.push({ name, value });
  }
  return attrs.length ? { tagName, attrs } : null;
}

function splitSections(ctx, body) {
  const blocks = [];
  const wrappers = [];
  const hasSection = node => [...elements(node)].some(sectionLike);
  const root = wrapperOf(ctx, body, "div");
  const top = root ? [root] : [];
  if (root) wrappers.push(describe(body));
  function visit(node, chain) {
    let stray = [];
    const flush = () => {
      if (stray.some(meaningful)) blocks.push({ nodes: stray, chain });
      stray = [];
    };
    for (const child of [...node.childNodes]) {
      if (isElement(child) && sectionLike(child)) { flush(); blocks.push({ nodes: [child], marked: true, chain }); }
      else if (isElement(child) && hasSection(child)) {
        flush();
        const wrapper = wrapperOf(ctx, child, htmlTags.has(child.tagName) ? child.tagName : "div");
        if (wrapper) wrappers.push(describe(child));
        visit(child, wrapper ? [...chain, wrapper] : chain);
      } else stray.push(child);
    }
    flush();
  }
  if ([...elements(body)].some(sectionLike)) visit(body, top);
  else if ((body.childNodes ?? []).some(meaningful)) blocks.push({ nodes: [...body.childNodes], chain: top });
  if (wrappers.length) {
    ctx.changes.push("Pembungkus " + [...new Set(wrappers)].join(", ") + " dipertahankan di dalam setiap section " +
      "agar selector CSS yang memakainya (mis. \".kelas section\") tetap berlaku.");
  }
  return blocks;
}

// Rebuilds the wrapper chain around one section root (fresh elements per section).
function wrapSection(root, chain = []) {
  let node = root;
  for (const { tagName, attrs } of [...chain].reverse()) {
    const element = tree.createElement(tagName, "http://www.w3.org/1999/xhtml", attrs.map(entry => ({ ...entry })));
    if (node.parentNode) tree.detachNode(node);
    tree.appendChild(element, node);
    node = element;
  }
  return serializeOuter(node);
}

function sectionRoot(block) {
  const elementsOnly = block.nodes.filter(node => isElement(node) || meaningful(node));
  if (elementsOnly.length === 1 && isElement(elementsOnly[0])) return elementsOnly[0];
  const root = tree.createElement("section", "http://www.w3.org/1999/xhtml", []);
  for (const node of block.nodes) {
    if (node.parentNode) tree.detachNode(node);
    tree.appendChild(root, node);
  }
  return root;
}

function guessType(words, root) {
  const component = [root, ...elements(root)].map(node => attribute(node, "data-component")).find(name => componentTypes[name]);
  for (const [type, keywords] of sectionTypes) {
    if (words.some(word => keywords.includes(word))) return type;
  }
  return component ? componentTypes[component] : "CUSTOM";
}

function describeSections(ctx, blocks, maxSections) {
  const used = new Set();
  const sections = blocks.map((block, index) => {
    const root = sectionRoot(block);
    const classes = (attribute(root, "class") ?? "").split(/\s+/).filter(Boolean);
    const candidates = [attribute(root, "data-section"), attribute(root, "id"),
      block.marked ? null : ["header", "nav", "footer", "aside"].includes(root.tagName) ? root.tagName : null,
      ...classes.map(name => sectionTypes.flatMap(([, words]) => words).find(word => name.toLowerCase().split(/[^a-z]+/).includes(word)))];
    const base = candidates.map(slugify).find(Boolean) || "section-" + (index + 1);
    let key = base;
    for (let suffix = 2; used.has(key); suffix++) key = base.slice(0, 56) + "-" + suffix;
    used.add(key);
    if (attribute(root, "data-section") !== key) setAttribute(root, "data-section", key);
    const heading = [...elements(root)].find(node => /^h[1-3]$/.test(node.tagName));
    const title = heading && textOf(heading).replace(/\s+/g, " ").trim();
    const words = [key, ...classes].join(" ").toLowerCase().split(/[^a-z]+/).filter(Boolean);
    return {
      key, name: title && !title.includes("{{") && title.length <= 60 ? title : titleCase(key),
      type: guessType(words, root), required: false, enabled: true, html: wrapSection(root, block.chain),
    };
  });
  if (!sections.length) issue(ctx, "File tidak memiliki konten di dalam <body>.");
  if (sections.length > maxSections) {
    issue(ctx, "File berisi " + sections.length + " section, melebihi batas " + maxSections + ". Gabungkan beberapa section.");
  }
  return sections;
}

function cleanCss(ctx, text) {
  if (/<\/style/i.test(text)) { issue(ctx, "CSS memuat teks </style>."); return ""; }
  let broken = 0;
  const ast = parseCss(text, { parseCustomProperty: true, onParseError() {} });
  const hasRaw = node => { let found = node?.type === "Raw"; if (node && !found) walk(node, { visit: "Raw", enter() { found = true; } }); return found; };
  const removedRules = new Map();
  const removedImages = new Set();
  walk(ast, {
    enter(node, item, list) {
      // #wrapper selectors follow the wrapper id that became a class (see splitSections).
      if (node.type === "IdSelector" && ctx.wrapperIds.has(node.name)) {
        node.type = "ClassSelector";
        node.name = ctx.wrapperIds.get(node.name);
        return;
      }
      // Unparseable CSS is dropped as a whole rule or declaration, never patched into something half-valid.
      if (node.type === "Raw" && list) { broken++; list.remove(item); return walk.skip; }
      if (node.type === "Rule" && list && hasRaw(node.prelude)) { broken++; list.remove(item); return walk.skip; }
      if (node.type === "Declaration" && list && hasRaw(node.value)) { broken++; list.remove(item); return walk.skip; }
      if (node.type === "Atrule" && list) {
        const name = ident.decode(node.name).toLowerCase();
        if (!cssRules.has(name)) { tally(removedRules, "@" + name); list.remove(item); return walk.skip; }
        if (name === "font-face") {
          let external = false;
          walk(node, { visit: "Url", enter(url) { if (!fontPath.test(url.value)) external = true; } });
          if (external) { tally(removedRules, "@font-face eksternal"); list.remove(item); return walk.skip; }
        }
        return;
      }
      if (node.type === "Declaration" && list && this.atrule?.name !== "font-face") {
        let image = false;
        walk(node.value, {
          enter(part) {
            if (part.type === "Url" || (part.type === "Function" && cssImageFunctions.has(ident.decode(part.name).toLowerCase()))) image = true;
          },
        });
        if (image) { removedImages.add(node.property); list.remove(item); }
      }
    },
  });
  if (broken) ctx.changes.push(broken + " aturan atau deklarasi CSS yang tidak dapat diurai dihapus. Periksa sintaks CSS bila tampilan berubah.");
  if (removedRules.size) {
    ctx.changes.push("Aturan CSS dihapus: " + [...removedRules].map(([name, count]) => name + (count > 1 ? " ×" + count : "")).join(", ") +
      ". Font dipasang lewat upload WOFF2 di tahap Konfigurasi.");
  }
  if (removedImages.size) {
    ctx.changes.push("Gambar lewat CSS (" + [...removedImages].join(", ") + ") dihapus karena gambar desain hanya didukung lewat <img> slot 1–3.");
  }
  return generate(ast);
}

function inlineCss(ctx) {
  const rules = [];
  let invalid = 0;
  for (const { className, css } of ctx.inline) {
    let failed = false;
    const ast = parseCss(css, { context: "declarationList", parseCustomProperty: true, onParseError() { failed = true; } });
    if (failed) { invalid++; continue; }
    // Inline styles outrank stylesheet rules; !important keeps that order after moving them into a class.
    walk(ast, { visit: "Declaration", enter(node) { node.important = true; } });
    rules.push("." + className + "{" + generate(ast) + "}");
  }
  if (ctx.inline.length) ctx.changes.push(ctx.inline.length + " atribut style dipindahkan ke CSS sebagai kelas tpl-inline-*.");
  if (invalid) issue(ctx, invalid + " atribut style tidak dapat diurai.");
  return rules.join("\n");
}

function suggestFields(ctx) {
  const fields = [];
  for (const key of ctx.textFields.keys()) {
    const type = /(^|_)(date|tanggal|waktu|datetime)($|_)/.test(key) ? "datetime"
      : /(^|_)(location|lokasi|alamat|address)($|_)/.test(key) ? "location"
      : /_text$|(^|_)(story|cerita|kisah|message|pesan)($|_)/.test(key) ? "textarea" : "text";
    const required = ["groom_name", "bride_name", "event_date"].includes(key);
    fields.push({ key, type, label: labelFor(key), required });
  }
  for (const [key, alt] of ctx.photoFields) {
    if (ctx.textFields.has(key)) continue;
    const named = alt && !alt.includes("{{") ? (/^(foto|photo)\b/i.test(alt) ? alt.charAt(0).toUpperCase() + alt.slice(1)
      : "Foto " + alt.charAt(0).toLowerCase() + alt.slice(1)) : "";
    const label = knownLabels[key] ?? (named || labelFor(key));
    fields.push({ key, type: "image", label, required: false });
  }
  if (ctx.usesMaps) {
    ctx.components.add("google_maps");
    if (!fields.some(field => field.type === "location")) {
      fields.push({ key: "event_location", type: "location", label: "Lokasi acara", required: true });
    }
  }
  if (ctx.components.has("countdown") && !fields.some(field => field.type === "datetime")) {
    fields.push({ key: "event_date", type: "datetime", label: "Tanggal acara", required: true });
  }
  // The gallery shows the buyer's photos and the player the buyer's music: without these fields both stay empty.
  if (ctx.components.has("gallery") && !fields.some(field => field.type === "images") && !ctx.textFields.has("gallery_photos")) {
    fields.push({ key: "gallery_photos", type: "images", label: "Foto galeri", required: false });
  }
  if (ctx.components.has("music_player") && !fields.some(field => field.type === "audio") && !ctx.textFields.has("music")) {
    fields.push({ key: "music", type: "audio", label: "Musik latar", required: false });
  }
  return fields;
}

function summarize(ctx) {
  const list = map => [...map].map(([name, count]) => "<" + name + ">" + (count > 1 ? " ×" + count : "")).join(", ");
  if (ctx.removedTags.size) ctx.changes.push("Elemen dihapus beserta isinya: " + list(ctx.removedTags) + ". Fitur interaktif memakai data-component.");
  if (ctx.unwrappedTags.size) ctx.changes.push("Tag di luar standar dilepas, teksnya dipertahankan: " + list(ctx.unwrappedTags) + ".");
  if (ctx.removedAttributes.size) {
    ctx.changes.push("Atribut tidak didukung dihapus: " + [...ctx.removedAttributes].map(([name, count]) => name + (count > 1 ? " ×" + count : "")).join(", ") + ".");
  }
  if (ctx.mapLinks) ctx.changes.push(ctx.mapLinks + " tautan Google Maps diganti {{maps_url}} (komponen google_maps).");
  if (ctx.links) ctx.changes.push(ctx.links + " tautan eksternal diganti \"#\" karena template hanya boleh memakai anchor atau {{maps_url}}.");
  if (ctx.comments) ctx.changes.push(ctx.comments + " komentar HTML dihapus.");
}

export function importTemplateHtml(text, { maxSections = 12 } = {}) {
  if (typeof text !== "string" || !text.trim()) {
    return { valid: false, issues: ["File kosong."], changes: [], sections: [], css: "", images: [], fields: [], components: [] };
  }
  if (text.includes("\u0000")) {
    return { valid: false, issues: ["File berisi karakter NUL."], changes: [], sections: [], css: "", images: [], fields: [], components: [] };
  }
  const ctx = createContext();
  const document = parse(text);
  const html = elementChildren(document).find(node => node.tagName === "html");
  const body = elementChildren(html).find(node => node.tagName === "body");
  const head = elementChildren(html).find(node => node.tagName === "head");
  const title = head && [...elements(head)].find(node => node.tagName === "title");
  if (document.childNodes.some(node => node.nodeName === "#documentType")) ctx.changes.push("Deklarasi <!doctype>, <html>, <head>, dan <body> dilepas.");

  const styles = [...elements(document)].filter(node => node.tagName === "style").map(textOf);
  const stylesheets = [...elements(document)].filter(node => node.tagName === "link" && /stylesheet/i.test(attribute(node, "rel") ?? ""));
  if (stylesheets.length) {
    ctx.changes.push(stylesheets.length + " stylesheet eksternal (<link>) tidak ikut diimpor. Gabungkan CSS-nya ke dalam <style>.");
  }

  sanitize(ctx, body);
  const images = assignImages(ctx, body);
  const blocks = splitSections(ctx, body);
  const sections = describeSections(ctx, blocks, maxSections);
  const inline = inlineCss(ctx);
  const css = cleanCss(ctx, [...styles, inline].join("\n"));
  summarize(ctx);
  if (!styles.join("").trim() && !inline) ctx.changes.push("File tidak memuat CSS. Stylesheet kosong dibuat; gaya dapat ditambahkan nanti.");

  // Final gate: the pieces must pass the same validator as a normal upload.
  for (const section of sections) {
    try { validateHtml(section.html); }
    catch (error) { issue(ctx, "Section " + section.key + ": " + error.message); }
  }
  const stylesheet = css.trim() ? css : "/* template tanpa gaya tambahan */\n";
  try { validateCss(stylesheet); }
  catch (error) { issue(ctx, "CSS: " + error.message); }

  const fields = suggestFields(ctx);
  nameImages(images, sections);
  const result = {
    valid: ctx.issues.length === 0, issues: ctx.issues, changes: ctx.changes,
    title: title ? textOf(title).trim().slice(0, 120) : null,
    sections, css: stylesheet, images, fields, components: componentNames.filter(name => ctx.components.has(name)),
  };
  return result;
}
