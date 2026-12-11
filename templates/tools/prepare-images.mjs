// Copies the demo wedding photographs into templates/shared/assets/images, processed exactly like a "Foto Dasar"
// upload (admin-api/photo-folders.mjs processPhoto: auto-orient, max 1600 px, WebP q82), so the local preview
// matches what the production photo library serves. Usage: node templates/tools/prepare-images.mjs <source-dir>
import { readFile, writeFile, mkdir } from "node:fs/promises";
import { join } from "node:path";
import { processPhoto } from "../../src/lib/server/admin-api/photo-folders.mjs";

const source = process.argv[2];
if (!source) throw new Error("Usage: node templates/tools/prepare-images.mjs <source-dir>");
const target = new URL("../shared/assets/images/", import.meta.url);
await mkdir(target, { recursive: true });
const manifest = JSON.parse(await readFile(join(source, "manifest.json"), "utf8"));
const roles = {
  cover: manifest.cover, groom: manifest.groom, bride: manifest.bride, venue: manifest.venue,
  ...Object.fromEntries(manifest.gallery.map((file, index) => ["gallery-0" + (index + 1), file])),
};
const out = {};
for (const [role, file] of Object.entries(roles)) {
  const photo = await processPhoto(await readFile(join(source, file)));
  await writeFile(new URL(role + ".webp", target), photo.bytes);
  out[role] = { file: role + ".webp", source: file, width: photo.width, height: photo.height, bytes: photo.bytes.length, checksum: photo.checksum };
}
await writeFile(new URL("images.json", target), JSON.stringify(out, null, 2) + "\n");
console.log(Object.entries(out).map(([role, item]) => `${role} ${item.width}x${item.height} ${item.bytes}`).join("\n"));
