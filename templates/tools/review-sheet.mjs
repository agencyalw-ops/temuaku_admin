// Tiles a tall full-page screenshot into side-by-side columns so a whole page fits one review image.
// Usage: node templates/tools/review-sheet.mjs <in.webp> <out.png> [columnHeight=1500]
import sharp from "sharp";
const [input, output, height = "1500"] = process.argv.slice(2);
const columnHeight = Number(height);
const image = sharp(input);
const { width, height: total } = await image.metadata();
const columns = Math.ceil(total / columnHeight);
const parts = [];
for (let i = 0; i < columns; i++) {
  const top = i * columnHeight;
  const h = Math.min(columnHeight, total - top);
  parts.push({ input: await sharp(input).extract({ left: 0, top, width, height: h }).toBuffer(), left: i * (width + 12), top: 0 });
}
await sharp({ create: { width: columns * (width + 12), height: columnHeight, channels: 3, background: "#777" } }).composite(parts).png().toFile(output);
console.log(columns + " columns");
