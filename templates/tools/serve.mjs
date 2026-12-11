// Static server for the template preview (templates/ as web root). The rendered documents allow images from this
// origin only (engine CSP img-src), so keep the port in step with build.mjs --origin.
// Usage: node templates/tools/serve.mjs [--port=4610]  → http://localhost:4610/preview/
import { createServer } from "node:http";
import { readFile, stat } from "node:fs/promises";
import { extname, join, normalize, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(fileURLToPath(new URL("../", import.meta.url)));
const port = Number(process.argv.find(arg => arg.startsWith("--port="))?.slice(7) ?? 4610);
const types = {
  ".html": "text/html; charset=utf-8", ".css": "text/css; charset=utf-8", ".js": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8", ".webp": "image/webp", ".woff2": "font/woff2", ".svg": "image/svg+xml",
};

createServer(async (request, response) => {
  try {
    let path = decodeURIComponent(new URL(request.url, "http://x").pathname);
    if (path === "/") path = "/preview/";
    let file = normalize(join(root, path));
    if (!file.startsWith(root)) throw new Error("outside");
    if ((await stat(file)).isDirectory()) file = join(file, "index.html");
    const body = await readFile(file);
    response.writeHead(200, { "Content-Type": types[extname(file)] ?? "application/octet-stream", "Cache-Control": "no-cache" });
    response.end(body);
  } catch {
    response.writeHead(404, { "Content-Type": "text/plain" });
    response.end("Not found");
  }
}).listen(port, () => console.log("Template preview: http://localhost:" + port + "/preview/"));
