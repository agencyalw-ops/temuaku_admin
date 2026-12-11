// Review overview: several templates' mobile full-page screenshots (dist/NN-slug/shots/390.webp), scaled down and
// cut into columns, side by side in one image. Usage: node templates/tools/overview.mjs <out.png> <NN> [NN...]
import { readdir } from "node:fs/promises";
import sharp from "sharp";
const [output, ...numbers] = process.argv.slice(2);
const root = new URL("../dist/", import.meta.url);
const dirs = (await readdir(root)).filter(name => numbers.some(n => name.startsWith(n + "-"))).sort();
const width = 230, column = 1500, gap = 6, groupGap = 40;
const parts = [];
let left = 0;
for (const dir of dirs) {
  const buffer = await sharp(new URL(dir + "/shots/390.webp", root).pathname.replace(/^\/(\w:)/, "$1")).resize(width).png().toBuffer();
  const { height } = await sharp(buffer).metadata();
  for (let top = 0; top < height; top += column) {
    const h = Math.min(column, height - top);
    parts.push({ input: await sharp(buffer).extract({ left: 0, top, width, height: h }).toBuffer(), left, top: 0 });
    left += width + gap;
  }
  left += groupGap;
}
await sharp({ create: { width: left, height: column, channels: 3, background: "#555" } }).composite(parts).png().toFile(output);
console.log(dirs.join(", "));
