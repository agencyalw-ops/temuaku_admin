// Browser QA of the rendered templates (dist/NN-slug/index.html and minimal.html) with a local Chrome/Edge
// (puppeteer-core, like npm run previews:generate). Per template:
//   - 9 viewports (320–1920 wide, plus a phone in landscape): horizontal overflow, text running off screen,
//     touch targets under 44 px, broken images, leftover {{placeholders}};
//   - function: the open-invitation button scrolls on, the countdown runs, Maps links are Google Maps URLs, the
//     first Tab stop is reachable; minimal.html (required fields only, past date): hidden empty photos, no empty
//     placeholders, "Acara telah dimulai";
//   - lab metrics at 390×844: LCP, CLS, bytes transferred before any scroll, inline script bytes;
//   - thumbnail.webp (first screen at 390×844) and review screenshots in dist/NN-slug/shots/.
// Results go to dist/qa-results.json and into catalog.json (field qa). Usage: node templates/tools/qa.mjs [--only=NN]
import { createServer } from "node:http";
import { readFile, readdir, stat, writeFile, mkdir } from "node:fs/promises";
import { extname, join, normalize, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import sharp from "sharp";
import puppeteer from "puppeteer-core";

const root = resolve(fileURLToPath(new URL("../", import.meta.url)));
const port = 4610;
const origin = "http://localhost:" + port;
const types = { ".html": "text/html; charset=utf-8", ".webp": "image/webp", ".json": "application/json", ".css": "text/css", ".js": "text/javascript" };
const server = createServer(async (request, response) => {
  try {
    const path = decodeURIComponent(new URL(request.url, "http://x").pathname);
    let file = normalize(join(root, path));
    if (!file.startsWith(root)) throw new Error("outside");
    if ((await stat(file)).isDirectory()) file = join(file, "index.html");
    response.writeHead(200, { "Content-Type": types[extname(file)] ?? "application/octet-stream" });
    response.end(await readFile(file));
  } catch { response.writeHead(404); response.end(); }
});
await new Promise(done => server.listen(port, done));

const chrome = process.env.CHROME_EXECUTABLE_PATH ?? ["C:/Program Files/Google/Chrome/Application/chrome.exe",
  "C:/Program Files (x86)/Google/Chrome/Application/chrome.exe", "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
  "/usr/bin/google-chrome", "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"].find(path => {
  try { return !!fileURLToPath(new URL("file:///" + path.replace(/^\//, ""))); } catch { return false; }
});
const browser = await puppeteer.launch({ executablePath: chrome, headless: true, protocolTimeout: 120000 });
const viewports = [[320, 640], [360, 740], [390, 844], [430, 932], [768, 1024], [1024, 768], [1440, 900], [1920, 1080], [844, 390]];
const only = process.argv.find(arg => arg.startsWith("--only="))?.slice(7);
const directories = (await readdir(join(root, "dist"), { withFileTypes: true }))
  .filter(entry => entry.isDirectory() && /^\d\d-/.test(entry.name) && (!only || entry.name.startsWith(only))).map(entry => entry.name).sort();

async function settle(page) {
  await page.evaluate(async () => {
    await document.fonts.ready;
    for (let y = 0; y < document.body.scrollHeight; y += innerHeight * .8) { scrollTo(0, y); await new Promise(r => setTimeout(r, 40)); }
    scrollTo(0, 0);
    // Screenshots and checks only: every visible photo is loaded (lazy ones too), so shots never show empty frames.
    for (const img of document.images) if (!img.hidden) img.loading = "eager";
    await Promise.race([Promise.all([...document.images].filter(img => !img.hidden).map(img => img.decode().catch(() => {}))), new Promise(r => setTimeout(r, 6000))]);
  });
}

const layoutCheck = () => {
  const width = innerWidth;
  const problems = [];
  if (document.documentElement.scrollWidth > width + 1) problems.push("horizontal overflow " + document.documentElement.scrollWidth + "px");
  const visible = el => { const s = getComputedStyle(el); const r = el.getBoundingClientRect(); return s.display !== "none" && s.visibility !== "hidden" && r.width > 0 && r.height > 0; };
  for (const el of document.querySelectorAll("h1,h2,h3,p,blockquote,time,button,a,dt,dd,li,small,strong")) {
    if (!visible(el) || el.closest("[data-engine-watermark]")) continue;
    const r = el.getBoundingClientRect();
    if (r.right > width + 1 || r.left < -1) problems.push("text off screen: <" + el.tagName.toLowerCase() + "> " + el.textContent.trim().slice(0, 30));
    if (el.scrollWidth > el.clientWidth + 2 && getComputedStyle(el).overflowX !== "visible") problems.push("clipped text: " + el.textContent.trim().slice(0, 30));
  }
  for (const el of document.querySelectorAll("button, a[href]")) {
    if (!visible(el)) continue;
    const r = el.getBoundingClientRect();
    if (r.width < 44 || r.height < 44) problems.push("touch target " + Math.round(r.width) + "×" + Math.round(r.height) + ": " + el.textContent.trim().slice(0, 24));
  }
  for (const img of document.images) if (!img.hidden && img.complete && img.naturalWidth === 0) problems.push("broken image " + img.alt);
  if (document.body.innerHTML.includes("{{")) problems.push("placeholder left in document");
  return [...new Set(problems)].slice(0, 12);
};

const results = {};
for (const directory of directories) {
  const url = origin + "/dist/" + directory + "/index.html";
  const result = { viewports: {}, functional: {}, metrics: {}, minimal: {} };
  const page = await browser.newPage();

  // Lab metrics: first load at 390×844, before any scroll.
  await page.setViewport({ width: 390, height: 844, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
  const client = await page.createCDPSession();
  await client.send("Network.enable");
  await client.send("Network.setCacheDisabled", { cacheDisabled: true });
  let bytes = 0;
  client.on("Network.loadingFinished", event => { bytes += event.encodedDataLength; });
  await page.evaluateOnNewDocument(() => {
    window.__lcp = 0; window.__cls = 0;
    new PerformanceObserver(list => { for (const entry of list.getEntries()) window.__lcp = entry.startTime; }).observe({ type: "largest-contentful-paint", buffered: true });
    new PerformanceObserver(list => { for (const entry of list.getEntries()) if (!entry.hadRecentInput) window.__cls += entry.value; }).observe({ type: "layout-shift", buffered: true });
  });
  await page.goto(url, { waitUntil: "networkidle0" });
  await new Promise(done => setTimeout(done, 400));
  result.metrics = await page.evaluate(() => ({
    lcpMs: Math.round(window.__lcp), cls: Number(window.__cls.toFixed(3)),
    inlineScriptBytes: [...document.scripts].reduce((sum, script) => sum + script.textContent.length, 0),
    documentBytes: document.documentElement.outerHTML.length,
    images: document.images.length, eagerImages: [...document.images].filter(img => img.loading !== "lazy" && !img.hidden).length,
  }));
  result.metrics.initialTransferBytes = bytes;

  // Thumbnail: the first screen on a phone, without motion.
  await page.emulateMediaFeatures([{ name: "prefers-reduced-motion", value: "reduce" }]);
  await page.reload({ waitUntil: "networkidle0" });
  await page.evaluate(() => document.fonts.ready);
  const first = await page.screenshot({ type: "png" });
  await sharp(first).resize(390).webp({ quality: 80 }).toFile(join(root, directory, "thumbnail.webp"));

  // Function.
  result.functional = await page.evaluate(async () => {
    const out = {};
    const button = document.querySelector('[data-action="open-invitation"]');
    out.openButton = !!button;
    if (button) { const before = scrollY; button.click(); await new Promise(r => setTimeout(r, 900)); out.openScrolls = scrollY > before; scrollTo(0, 0); }
    const countdown = document.querySelector("[data-countdown-target]");
    out.countdownRunning = !!countdown && /hari .* jam .* menit .* detik/.test(countdown.textContent);
    const maps = [...document.querySelectorAll("a[href]")].filter(a => a.href.includes("google.com/maps"));
    out.mapsLinks = maps.length;
    out.mapsSafe = maps.every(a => a.target === "_blank" && a.rel.includes("noopener"));
    out.galleryPhotos = document.querySelectorAll("[data-engine-gallery] img").length;
    out.musicHiddenWithoutAudio = !document.querySelector('[data-component="music_player"] audio');
    return out;
  });
  await page.keyboard.press("Tab");
  result.functional.firstTabStop = await page.evaluate(() => document.activeElement?.tagName.toLowerCase() + ":" + (document.activeElement?.textContent ?? "").trim().slice(0, 30));

  // Layout per viewport.
  const shots = join(root, "dist", directory, "shots");
  await mkdir(shots, { recursive: true });
  for (const [width, height] of viewports) {
    await page.setViewport({ width, height, deviceScaleFactor: 1, isMobile: width < 768, hasTouch: width < 1024 });
    await page.goto(url, { waitUntil: "networkidle0" });
    await settle(page);
    const problems = await page.evaluate(layoutCheck);
    result.viewports[width + "x" + height] = problems;
    if (width === 390 || width === 1440) {
      const shot = await page.screenshot({ type: "png", fullPage: true });
      await sharp(shot).resize(width === 390 ? 390 : 720).webp({ quality: 70 }).toFile(join(shots, width + ".webp"));
    }
  }

  // Minimal data: fallbacks and an expired countdown.
  await page.setViewport({ width: 390, height: 844, deviceScaleFactor: 1, isMobile: true, hasTouch: true });
  await page.goto(origin + "/dist/" + directory + "/minimal.html", { waitUntil: "networkidle0" });
  await settle(page);
  result.minimal = await page.evaluate(() => ({
    expiredText: document.querySelector("[data-countdown-target]")?.textContent.trim() ?? null,
    hiddenPhotos: [...document.images].filter(img => img.hidden).length,
    visibleBrokenImages: [...document.images].filter(img => !img.hidden && img.complete && img.naturalWidth === 0).length,
  }));
  result.minimal.layout = await page.evaluate(layoutCheck);
  const minimalShot = await page.screenshot({ type: "png", fullPage: true });
  await sharp(minimalShot).resize(390).webp({ quality: 70 }).toFile(join(shots, "minimal-390.webp"));
  await page.close();

  const layoutProblems = Object.values(result.viewports).flat().length + result.minimal.layout.length;
  const f = result.functional;
  result.pass = layoutProblems === 0 && f.openButton && f.openScrolls && f.countdownRunning && f.mapsLinks > 0 && f.mapsSafe &&
    result.minimal.expiredText === "Acara telah dimulai" && result.minimal.visibleBrokenImages === 0;
  results[directory] = result;
  console.log((result.pass ? "✓ " : "✗ ") + directory + "  LCP " + result.metrics.lcpMs + "ms, CLS " + result.metrics.cls +
    ", initial " + Math.round(result.metrics.initialTransferBytes / 1024) + " KB, layout problems " + layoutProblems +
    (layoutProblems ? "\n   " + JSON.stringify({ ...result.viewports, minimal: result.minimal.layout }).slice(0, 900) : "") +
    (result.pass ? "" : "\n   functional " + JSON.stringify(f) + " minimal " + JSON.stringify({ ...result.minimal, layout: undefined })));
}
await browser.close();
server.close();

const resultsFile = join(root, "dist", "qa-results.json");
const previous = JSON.parse(await readFile(resultsFile, "utf8").catch(() => "{}"));
await writeFile(resultsFile, JSON.stringify({ ...previous, ...results }, null, 2) + "\n");
const catalogFile = join(root, "catalog.json");
const catalog = JSON.parse(await readFile(catalogFile, "utf8").catch(() => '{"templates":[]}'));
for (const item of catalog.templates) {
  const result = results[item.directory];
  if (!result) continue;
  item.qa = { pass: result.pass, testedAt: new Date().toISOString().slice(0, 10), lcpMs: result.metrics.lcpMs, cls: result.metrics.cls,
    initialTransferBytes: result.metrics.initialTransferBytes, inlineScriptBytes: result.metrics.inlineScriptBytes };
}
await writeFile(catalogFile, JSON.stringify(catalog, null, 2) + "\n");
