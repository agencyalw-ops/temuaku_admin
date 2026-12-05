import { createHash } from "node:crypto";
import sharp from "sharp";
import { SAXParser } from "parse5-sax-parser";
import { ident, parse as parseCss, walk } from "css-tree";
import { StorageError } from "./objects.mjs";

const decoder = new TextDecoder("utf-8", { fatal: true });
export const htmlTags = new Set(("section article aside header footer main nav div span h1 h2 h3 h4 h5 h6 p br hr strong em small b i u mark blockquote figure figcaption img ul ol li dl dt dd time a button").split(" "));
export const htmlAttributes = new Set(("id class title lang dir role tabindex hidden alt width height loading decoding datetime type data-section data-component data-action").split(" "));
export const cssRules = new Set(["media", "supports", "keyframes", "-webkit-keyframes", "font-face", "layer", "container", "starting-style"]);
export const cssImageFunctions = new Set(["image", "image-set", "-webkit-image-set", "src", "paint", "element", "cross-fade", "-webkit-cross-fade"]);
export const mediaPlaceholder = /^\{\{[a-z][a-z0-9_]*\}\}$/;
export const fontPath = /^assets\/[a-z0-9]+(?:-[a-z0-9]+)*\.woff2$/;

export function checksum(bytes) {
  return createHash("sha256").update(bytes).digest("hex");
}

function invalid(message) {
  throw new StorageError("INVALID_CONTENT", message);
}

export function validateHtml(text) {
  const parser = new SAXParser();
  let hasContent = false;
  parser.on("doctype", () => invalid("File section harus berupa fragmen HTML."));
  parser.on("endTag", ({ tagName }) => {
    if (!htmlTags.has(tagName)) invalid("Tag HTML tidak diizinkan.");
  });
  parser.on("startTag", ({ tagName, attrs }) => {
    hasContent = true;
    if (!htmlTags.has(tagName)) invalid("Tag HTML tidak diizinkan.");
    for (const { name, value } of attrs) {
      if (name === "src" && tagName === "img" && mediaPlaceholder.test(value)) continue;
      if (name === "href" && tagName === "a" && (/^#[a-zA-Z0-9_-]*$/.test(value) || value === "{{maps_url}}")) continue;
      if (htmlAttributes.has(name) || /^aria-[a-z][a-z-]*$/.test(name)) continue;
      invalid("Atribut atau URL HTML tidak diizinkan.");
    }
  });
  parser.end(text);
  if (!hasContent) invalid("Section perlu berisi elemen HTML.");
}

export function validateCss(text) {
  if (/<\/style/i.test(text)) invalid("CSS memuat penutup elemen HTML.");
  const ast = parseCss(text, {
    parseCustomProperty: true,
    onParseError() { invalid("Struktur CSS tidak valid."); },
  });
  walk(ast, function check(node) {
    if (node.type === "Raw") invalid("Struktur CSS tidak valid.");
    if (node.type === "Atrule" && !cssRules.has(ident.decode(node.name).toLowerCase())) {
      invalid("At-rule CSS tidak diizinkan.");
    }
    if (node.type === "Function" && cssImageFunctions.has(ident.decode(node.name).toLowerCase())) {
      invalid("CSS tidak boleh menambahkan gambar.");
    }
    if (node.type === "Url") {
      if (this.atrule?.name !== "font-face" || this.declaration?.property !== "src" || !fontPath.test(node.value)) {
        invalid("CSS hanya boleh merujuk URL font lokal yang disetujui.");
      }
    }
  });
  return ast;
}

export async function verifyObject(storage, item, limits) {
  const { input } = item;
  const source = await storage.downloadObject("template-staging", item.stagingKey, limits.maxFileBytes);
  if (source.bytes.length !== input.size || source.mimeType?.split(";")[0].trim().toLowerCase() !== input.mimeType) {
    throw new StorageError("UPLOAD_MISMATCH", "Ukuran atau MIME objek berbeda dari rencana upload.");
  }

  let { bytes } = source;
  let mimeType = input.mimeType;
  let metadata = {};
  try {
    if (input.kind === "image" || input.kind === "sample") {
      const image = sharp(bytes, { failOn: "warning", limitInputPixels: limits.maxImageWidth * limits.maxImageHeight });
      const info = await image.metadata();
      if ("image/" + info.format !== input.mimeType || !info.width || !info.height || (info.pages ?? 1) !== 1 ||
          info.width > limits.maxImageWidth || info.height > limits.maxImageHeight) {
        invalid("Format atau dimensi gambar tidak valid.");
      }
      if (input.mimeType === "image/webp" && item.source?.checksum === checksum(bytes)) {
        metadata = { width: info.width, height: info.height };
      } else {
        const converted = await image.autoOrient().webp().toBuffer({ resolveWithObject: true });
        bytes = converted.data;
        mimeType = "image/webp";
        metadata = { width: converted.info.width, height: converted.info.height };
      }
      if (metadata.width > limits.maxImageWidth || metadata.height > limits.maxImageHeight) {
        invalid("Dimensi gambar setelah orientasi melewati batas.");
      }
    } else if (input.kind === "font") {
      if (bytes.length < 48 || bytes.toString("ascii", 0, 4) !== "wOF2" || bytes.readUInt32BE(8) !== bytes.length ||
          !bytes.readUInt16BE(12)) invalid("Isi file font WOFF2 tidak valid.");
    } else {
      const text = decoder.decode(bytes);
      if (text.includes("\u0000")) invalid("File teks berisi karakter NUL.");
      if (input.kind === "section") validateHtml(text);
      if (input.kind === "css") validateCss(text);
      if (input.kind === "manifest") {
        const manifest = JSON.parse(text);
        if (!manifest || Array.isArray(manifest) || typeof manifest !== "object" || manifest.schemaVersion !== 2) {
          invalid("Manifest harus berupa objek JSON dengan schemaVersion 2.");
        }
        metadata = { manifest };
      }
    }
  } catch (error) {
    if (error instanceof StorageError) throw error;
    invalid("Isi atau struktur file upload tidak valid.");
  }
  if (bytes.length > limits.maxFileBytes) invalid("Ukuran objek hasil validasi melewati batas.");
  return { bytes, mimeType, size: bytes.length, checksum: checksum(bytes), ...metadata };
}

export async function promoteObject(storage, item, verified, limit) {
  try {
    await storage.copyObject(item.bucket, item.key, verified);
  } catch (error) {
    if (error.code !== "OBJECT_EXISTS") throw error;
  }
  const destination = await storage.downloadObject(item.bucket, item.key, limit);
  if (checksum(destination.bytes) !== verified.checksum ||
      destination.mimeType?.split(";")[0].trim().toLowerCase() !== verified.mimeType) {
    throw new StorageError("DESTINATION_CONFLICT", "Object key sudah berisi file berbeda.");
  }
}
