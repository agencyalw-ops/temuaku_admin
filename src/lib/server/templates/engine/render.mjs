import { randomBytes } from "node:crypto";
import { defaultTreeAdapter as tree, parseFragment, serialize } from "parse5";
import { EngineError } from "./manifest.mjs";

const htmlNamespace = "http://www.w3.org/1999/xhtml";
const actions = new Map([["open-invitation", "opening"], ["toggle-music", "music_player"]]);
const textAttributes = new Set(["alt", "title", "aria-label", "datetime"]);
const componentTags = new Set(["section", "article", "div", "aside", "figure", "span", "time", "a"]);
export const previewSandbox = "allow-scripts allow-popups allow-popups-to-escape-sandbox";

const helpers = `
(() => {
  function updateCountdown() {
    let active = false;
    for (const target of document.querySelectorAll('[data-countdown-target]')) {
      const remaining = Date.parse(target.dataset.countdownTarget) - Date.now();
      if (!Number.isFinite(remaining)) continue;
      if (remaining <= 0) { target.textContent = 'Acara telah dimulai'; continue; }
      active = true;
      const seconds = Math.floor(remaining / 1000);
      target.textContent = Math.floor(seconds / 86400) + ' hari ' +
        Math.floor(seconds % 86400 / 3600) + ' jam ' +
        Math.floor(seconds % 3600 / 60) + ' menit ' + seconds % 60 + ' detik';
    }
    if (active) setTimeout(updateCountdown, 1000);
  }
  updateCountdown();
  document.addEventListener('click', event => {
    if (!(event.target instanceof Element)) return;
    const button = event.target.closest('button[data-action]');
    if (!button) return;
    if (button.dataset.action === 'open-invitation') {
      const opening = button.closest('[data-component="opening"]');
      const next = opening?.closest('[data-rendered-section]')?.nextElementSibling;
      if (next) next.scrollIntoView();
      else if (opening) opening.scrollIntoView();
    }
    if (button.dataset.action === 'toggle-music') {
      const player = button.closest('[data-component="music_player"]') ?? document.querySelector('[data-component="music_player"]');
      const audio = player?.querySelector('audio');
      if (audio?.paused) audio.play().catch(() => {});
      else audio?.pause();
    }
  });
})();`;

// "Coba edit" watermark: a repeated diagonal mark over the whole page and a fixed note, so a saved try-on document
// cannot pass as a real invitation. Placed after the template CSS and marked !important so templates cannot hide it.
const watermarkTile = "data:image/svg+xml," + encodeURIComponent(
  "<svg xmlns='http://www.w3.org/2000/svg' width='240' height='150'><text x='120' y='80' text-anchor='middle' " +
  "font-family='Arial,sans-serif' font-size='17' font-weight='700' letter-spacing='2' fill='rgba(128,128,128,0.32)' " +
  "transform='rotate(-28 120 75)'>PRATINJAU · TEMUAKU</text></svg>");
const watermarkCss = `
[data-engine-watermark]{position:fixed!important;inset:0!important;z-index:2147483646!important;pointer-events:none!important;display:block!important;opacity:1!important;visibility:visible!important;background:url("${watermarkTile}") repeat!important}
[data-engine-preview-note]{position:fixed!important;left:0!important;right:0!important;bottom:0!important;z-index:2147483647!important;display:block!important;opacity:1!important;visibility:visible!important;margin:0!important;padding:7px 12px!important;background:rgba(24,24,24,.78)!important;color:#fff!important;font:600 12px/1.4 Arial,sans-serif!important;text-align:center!important;pointer-events:none!important}`;

const baseCss = `
:root{color-scheme:light}
body{margin:0}
img{max-width:100%;height:auto}
[data-engine-gallery]{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,12rem),1fr));gap:.75rem}
[data-engine-animation]{animation:template-fade-in .7s ease-out both}
@keyframes template-fade-in{from{opacity:0;transform:translateY(.4rem)}to{opacity:1;transform:translateY(0)}}
@media(prefers-reduced-motion:reduce){[data-engine-animation]{animation:none}}
`;

function referenceError() {
  return new EngineError("INVALID_REFERENCE", "Template merujuk bidang atau komponen yang tidak tersedia.");
}

function element(tag, properties = {}) {
  return tree.createElement(tag, htmlNamespace, Object.entries(properties).map(([name, value]) => ({ name, value })));
}

function getAttribute(node, name) {
  return node.attrs.find(attribute => attribute.name === name)?.value;
}

function setAttribute(node, name, value) {
  node.attrs = node.attrs.filter(attribute => attribute.name !== name);
  if (value !== undefined && value !== null) node.attrs.push({ name, value });
}

function addElement(parent, tag, properties, text) {
  const child = element(tag, properties);
  tree.appendChild(parent, child);
  if (text) tree.insertText(child, text);
  return child;
}

function replaceText(input, fields) {
  return input.replace(/\{\{([^{}]+)\}\}/g, (_, field) => {
    const key = field.trim();
    if (!fields.has(key)) throw referenceError();
    return fields.get(key);
  });
}

function configureMapLink(node, url) {
  setAttribute(node, "href", url);
  if (url) {
    setAttribute(node, "target", "_blank");
    setAttribute(node, "rel", "noopener noreferrer");
  }
}

function renderComponent(node, component, values) {
  if (!values.components.has(component) || !componentTags.has(node.tagName)) throw referenceError();
  switch (component) {
    case "countdown":
      if (values.eventDate) {
        setAttribute(node, "data-countdown-target", values.eventDate);
        if (node.tagName === "time") setAttribute(node, "datetime", values.eventDate);
      }
      break;
    case "gallery": {
      if (!values.gallery.length) break;
      const gallery = addElement(node, "div", { "data-engine-gallery": "" });
      for (const src of values.gallery) addElement(gallery, "img", { src, alt: "Foto galeri", loading: "lazy", decoding: "async" });
      break;
    }
    case "music_player":
      if (values.music) addElement(node, "audio", { src: values.music, controls: "", preload: "none" });
      break;
    case "google_maps":
      if (node.tagName === "a") configureMapLink(node, values.maps);
      else if (values.maps) configureMapLink(addElement(node, "a", {}, "Buka Google Maps"), values.maps);
      break;
    case "animations":
      setAttribute(node, "data-engine-animation", "");
      break;
  }
}

function transform(node, values) {
  if (node.nodeName === "#text") {
    node.value = replaceText(node.value, values.text);
    return;
  }
  for (const child of [...(node.childNodes ?? [])]) transform(child, values);
  if (!node.tagName) return;

  for (const attribute of [...node.attrs]) {
    if (attribute.name === "src" && node.tagName === "img") {
      const name = /^\{\{([a-z][a-z0-9_]*)\}\}$/.exec(attribute.value)?.[1];
      if (!name || !values.images.has(name)) throw referenceError();
      const url = values.images.get(name);
      setAttribute(node, "src", url);
      // An optional customer photo that is still empty (and has no sample in previews) is hidden instead of showing
      // the browser's broken-image icon with its alt text.
      if (!url) setAttribute(node, "hidden", "");
      else {
        // The first section is what a guest sees on opening, so its images load at once; the rest load as the guest
        // scrolls near them. A loading or decoding attribute the template sets itself is kept.
        if (!values.firstSection && getAttribute(node, "loading") === undefined) setAttribute(node, "loading", "lazy");
        if (getAttribute(node, "decoding") === undefined) setAttribute(node, "decoding", "async");
      }
    } else if (attribute.name === "href" && attribute.value === "{{maps_url}}") {
      if (!values.components.has("google_maps")) throw referenceError();
      configureMapLink(node, values.maps);
    } else if (textAttributes.has(attribute.name)) {
      setAttribute(node, attribute.name, replaceText(attribute.value, values.text));
    } else if (attribute.value.includes("{{")) {
      throw referenceError();
    }
  }
  const action = getAttribute(node, "data-action");
  if (action !== undefined) {
    // Unknown hooks must not become callable browser actions.
    if (node.tagName !== "button" || !values.components.has(actions.get(action))) throw referenceError();
    setAttribute(node, "type", "button");
  }
  const component = getAttribute(node, "data-component");
  if (component !== undefined) renderComponent(node, component, values);
}

function escape(value) {
  return value.replace(/[&<>"']/g, character => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
  })[character]);
}

// frameAncestors: extra origins allowed to embed preview/demo documents (the customer frontend on another origin).
// dataImages: allow data: images (visitor photos of the "Coba edit" demo, never stored).
// watermark: note shown over a "Coba edit" document (implies the watermark layer).
export function renderDocument(input, { sectionKey, hiddenSections, context, origin, mode, frameAncestors = [], dataImages = false, watermark }) {
  const isPreview = mode === "preview" || mode === "demo";
  const embedders = ["'self'", ...frameAncestors.filter(value => /^https?:\/\/[a-z0-9.-]+(?::[0-9]+)?$/i.test(value))].join(" ");
  const hidden = new Set(hiddenSections);
  const sections = sectionKey
    ? input.sections.filter(section => section.key === sectionKey)
    : input.sections.filter(section => section.enabled && (section.required || !hidden.has(section.key)));
  if (!sections.length) throw new EngineError("SECTION_NOT_FOUND", "Bagian template tidak tersedia.");

  const frame = tree.createDocumentFragment();
  const media = new Map(input.imageUrls);
  // A design slot without a replacement keeps the template image; an empty customer photo field stays empty.
  for (const [name, urls] of context.photos) if (urls[0] || !media.has(name)) media.set(name, urls[0] ?? null);
  const values = { ...context, images: media, components: new Set(input.manifest.components) };
  for (const [index, section] of sections.entries()) {
    const content = parseFragment(section.html);
    transform(content, { ...values, firstSection: index === 0 });
    const wrapper = addElement(frame, "div", { "data-rendered-section": section.key });
    for (const node of [...content.childNodes]) {
      tree.detachNode(node);
      tree.appendChild(wrapper, node);
    }
  }

  const nonce = randomBytes(18).toString("base64");
  const csp = [
    "default-src 'none'", "base-uri 'none'", "form-action 'none'", "object-src 'none'",
    "script-src 'nonce-" + nonce + "'", "style-src 'nonce-" + nonce + "'",
    "img-src " + origin + (dataImages || watermark ? " data:" : ""), "media-src " + origin, "font-src data:",
  ].join("; ");
  const lang = "id";
  const html = `<!doctype html><html lang="${lang}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta http-equiv="Content-Security-Policy" content="${escape(csp)}"><title>${escape(input.manifest.name)}</title><style nonce="${nonce}">${baseCss}\n${input.css}${watermark ? watermarkCss : ""}</style></head><body>${serialize(frame)}${watermark ? `<div data-engine-watermark aria-hidden="true"></div><p data-engine-preview-note>${escape(watermark)}</p>` : ""}<script nonce="${nonce}">${helpers}</script></body></html>`;
  return {
    html,
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": "private, no-store",
      "Content-Security-Policy": csp + "; sandbox " + previewSandbox +
        (isPreview ? "; frame-ancestors " + embedders : "; frame-ancestors 'none'"),
      "Referrer-Policy": "no-referrer",
      "X-Content-Type-Options": "nosniff",
      "X-Robots-Tag": "noindex, nofollow, noimageindex",
      "Permissions-Policy": "camera=(), microphone=(), geolocation=()",
    },
  };
}
