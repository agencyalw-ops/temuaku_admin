// Advanced Web Performance PRD v2.0 §11.7: reproducible lab measurements of the public storefront in a local Chrome.
// Read-only page views. Every route is loaded N times cold (fresh browser context) and N times warm (reload in the
// same context); medians and spread are printed. Settings are fixed so before/after runs are comparable:
//   mobile 390x844 @2x, Slow 4G (1.6 Mbps down, 750 kbps up, 150 ms RTT), CPU ×4.
//
//   node tests/e2e/web-perf.mjs --site http://localhost:3000 --routes /,/template,/template/doodle --runs 5 --out <folder>
//
// No invitation content, names or slugs are written to the report beyond the route list given by the operator.
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import puppeteer from "puppeteer-core";

const args = Object.fromEntries(process.argv.slice(2).reduce((pairs, value, index, all) =>
  value.startsWith("--") ? [...pairs, [value.slice(2), all[index + 1]]] : pairs, []));
const site = (args.site ?? "http://localhost:3000").replace(/\/+$/, "");
const routes = (args.routes ?? "/,/template,/template/doodle").split(",");
const runs = Number(args.runs ?? 5);
const desktop = args.desktop === "1";
const out = args.out ?? null;
const label = args.label ?? "run";
if (out) mkdirSync(out, { recursive: true });

const viewport = desktop ? { width: 1440, height: 900, deviceScaleFactor: 1, isMobile: false, hasTouch: false }
  : { width: 390, height: 844, deviceScaleFactor: 2, isMobile: true, hasTouch: true };
const network = { offline: false, latency: 150, downloadThroughput: 1.6 * 1024 * 1024 / 8, uploadThroughput: 750 * 1024 / 8 };
const executablePath = [process.env.CHROME_PATH, "C:/Program Files/Google/Chrome/Application/chrome.exe",
  "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe", "/usr/bin/google-chrome"].find(path => path && existsSync(path));

const observer = () => {
  window.__perf = { lcp: 0, lcpElement: null, lcpUrl: null, cls: 0, shifts: [], longTasks: [] };
  new PerformanceObserver(list => {
    for (const entry of list.getEntries()) {
      window.__perf.lcp = entry.startTime;
      const element = entry.element;
      window.__perf.lcpElement = element ? element.tagName.toLowerCase() + (typeof element.className === "string" && element.className ? "." + element.className.trim().split(/\s+/)[0] : "") : null;
      window.__perf.lcpUrl = entry.url || null;
    }
  }).observe({ type: "largest-contentful-paint", buffered: true });
  new PerformanceObserver(list => {
    for (const entry of list.getEntries()) if (!entry.hadRecentInput) {
      window.__perf.cls += entry.value;
      for (const source of entry.sources ?? []) {
        const node = source.node;
        if (node?.tagName) window.__perf.shifts.push(node.tagName.toLowerCase() + (typeof node.className === "string" && node.className ? "." + node.className.trim().split(/\s+/)[0] : ""));
      }
    }
  }).observe({ type: "layout-shift", buffered: true });
  new PerformanceObserver(list => { for (const entry of list.getEntries()) window.__perf.longTasks.push([entry.startTime, entry.duration]); })
    .observe({ type: "longtask", buffered: true });
};

async function measure(page, client, url, reload) {
  const requests = new Map();
  const onResponse = event => requests.set(event.requestId, { url: event.response.url, type: event.type, status: event.response.status, bytes: 0 });
  const onFinished = event => { const row = requests.get(event.requestId); if (row) row.bytes = event.encodedDataLength; };
  client.on("Network.responseReceived", onResponse);
  client.on("Network.loadingFinished", onFinished);
  const started = Date.now();
  if (reload) await page.reload({ waitUntil: "load", timeout: 120000 });
  else await page.goto(url, { waitUntil: "load", timeout: 120000 });
  const loadMs = Date.now() - started;
  await new Promise(resolve => setTimeout(resolve, 4000));
  client.off("Network.responseReceived", onResponse);
  client.off("Network.loadingFinished", onFinished);
  const perf = await page.evaluate(() => {
    const navigation = performance.getEntriesByType("navigation")[0];
    const fcp = performance.getEntriesByName("first-contentful-paint")[0]?.startTime ?? 0;
    const images = [...document.querySelectorAll("img")].filter(image => image.getClientRects().length && image.naturalWidth).map(image => {
      const box = image.getBoundingClientRect();
      return { src: image.currentSrc.split("?")[0].split("/").slice(-2).join("/"), natural: image.naturalWidth, rendered: Math.round(box.width * devicePixelRatio),
        lazy: image.loading === "lazy", inViewport: box.top < innerHeight && box.bottom > 0 };
    });
    return { ...window.__perf, ttfb: navigation?.responseStart ?? 0, fcp, images, domNodes: document.getElementsByTagName("*").length };
  });
  const tbt = perf.longTasks.filter(([start]) => start >= perf.fcp).reduce((sum, [, duration]) => sum + Math.max(0, duration - 50), 0);
  const rows = [...requests.values()];
  const sum = filter => rows.filter(filter).reduce((total, row) => total + row.bytes, 0);
  const metrics = await page.metrics();
  return {
    loadMs, ttfb: Math.round(perf.ttfb), fcp: Math.round(perf.fcp), lcp: Math.round(perf.lcp), lcpElement: perf.lcpElement,
    lcpUrl: perf.lcpUrl ? perf.lcpUrl.split("?")[0].split("/").slice(-2).join("/") : null,
    cls: Number(perf.cls.toFixed(3)), shiftSources: [...new Set(perf.shifts)].slice(0, 4), tbt: Math.round(tbt), longTasks: perf.longTasks.length,
    requests: rows.length, transferKB: Math.round(sum(() => true) / 1024), jsKB: Math.round(sum(row => row.type === "Script") / 1024),
    imageKB: Math.round(sum(row => row.type === "Image") / 1024), fontKB: Math.round(sum(row => row.type === "Font") / 1024),
    cssKB: Math.round(sum(row => row.type === "Stylesheet") / 1024), docKB: Math.round(sum(row => row.type === "Document") / 1024),
    fetchKB: Math.round(sum(row => row.type === "Fetch" || row.type === "XHR") / 1024),
    heavyRequests: rows.filter(row => /midtrans|snap\.js|\/preview(\?|$)|\/try-on|\/editor/.test(row.url)).map(row => row.url.replace(/^https?:\/\/[^/]+/, "")).slice(0, 5),
    largest: rows.sort((a, b) => b.bytes - a.bytes).slice(0, 4).map(row => `${row.type}:${row.url.split("?")[0].split("/").pop().slice(0, 32)}=${Math.round(row.bytes / 1024)}KB`),
    oversized: perf.images.filter(image => image.natural > image.rendered * 1.5 && image.rendered > 0).map(image => `${image.src}:${image.natural}→${image.rendered}`).slice(0, 6),
    lazyInViewport: perf.images.filter(image => image.lazy && image.inViewport).length, images: perf.images.length,
    heapMB: Number((metrics.JSHeapUsedSize / 1048576).toFixed(1)), domNodes: perf.domNodes,
  };
}

const median = values => { const sorted = [...values].sort((a, b) => a - b); return sorted[Math.floor(sorted.length / 2)]; };
const spread = values => `${Math.min(...values)}–${Math.max(...values)}`;
const browser = await puppeteer.launch({ executablePath, headless: true, args: ["--no-first-run", "--no-default-browser-check"] });
const report = { label, site, desktop, runs, network: desktop ? "none" : "Slow 4G 1.6Mbps/150ms, CPU x4", at: new Date().toISOString(), routes: {} };
try {
  for (const route of routes) {
    const cold = [], warm = [];
    for (let run = 0; run < runs; run += 1) {
      const context = await browser.createBrowserContext();
      const page = await context.newPage();
      await page.setViewport(viewport);
      const client = await page.createCDPSession();
      await client.send("Network.enable");
      await client.send("Network.setCacheDisabled", { cacheDisabled: false });
      if (!desktop) {
        await client.send("Network.emulateNetworkConditions", network);
        await client.send("Emulation.setCPUThrottlingRate", { rate: 4 });
      }
      await page.evaluateOnNewDocument(observer);
      cold.push(await measure(page, client, site + route, false));
      warm.push(await measure(page, client, site + route, true));
      await context.close();
    }
    const summary = rows => Object.fromEntries(["lcp", "fcp", "ttfb", "cls", "tbt", "transferKB", "jsKB", "imageKB", "requests", "heapMB", "loadMs"]
      .map(key => [key, { median: median(rows.map(row => row[key])), spread: spread(rows.map(row => row[key])) }]));
    report.routes[route] = { cold: summary(cold), warm: summary(warm), sample: cold[0], coldRuns: cold, warmRuns: warm };
    const c = report.routes[route].cold, w = report.routes[route].warm;
    console.log(`${route}  cold LCP ${c.lcp.median} (${c.lcp.spread}) FCP ${c.fcp.median} CLS ${c.cls.median} TBT ${c.tbt.median} `
      + `KB ${c.transferKB.median} (js ${c.jsKB.median}, img ${c.imageKB.median}) req ${c.requests.median} | warm LCP ${w.lcp.median} KB ${w.transferKB.median} req ${w.requests.median}`);
    console.log(`   LCP element ${cold[0].lcpElement} ${cold[0].lcpUrl ?? ""}; largest ${cold[0].largest.join(", ")}; oversized ${cold[0].oversized.join(", ") || "none"}; `
      + `lazy-in-viewport ${cold[0].lazyInViewport}; heavy ${cold[0].heavyRequests.join(", ") || "none"}; shifts ${cold[0].shiftSources.join(", ") || "none"}; DOM ${cold[0].domNodes}`);
  }
} finally {
  await browser.close();
}
if (out) writeFileSync(join(out, `web-perf-${label}${desktop ? "-desktop" : ""}.json`), JSON.stringify(report, null, 2));
