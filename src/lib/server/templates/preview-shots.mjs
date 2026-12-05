// Catalog card images: the customer catalog shows each published template as it looks on a phone. This service renders
// the public demo (same HTML as /api/catalog/templates/[slug]/preview, sample data only) in headless Chromium at a
// 390x844 mobile viewport, stores the screenshot as WebP in the public template-images bucket under previews/, and
// records it in public.template_preview_shots (one per version). Published versions are immutable, so a shot is taken
// once per version. Missing shots are filled after publish (best effort), by the worker step "previews" and by
// `npm run previews:generate`. Every call is idempotent: a version that already has a shot is skipped.
import { existsSync } from "node:fs";
import sharp from "sharp";
import { buckets } from "../storage/config.mjs";
import { checksum } from "../storage/verify.mjs";

export const shotViewport = { width: 390, height: 844, deviceScaleFactor: 2, isMobile: true, hasTouch: true };
// Demo pages keep animating and polling, so "network idle" never comes: wait for load, then let entrance effects settle.
const loadTimeoutMs = 20_000;
const defaultSettleMs = 2_500;
const webpQuality = 80;

const localBrowsers = {
  win32: [
    "C:/Program Files/Google/Chrome/Application/chrome.exe",
    "C:/Program Files (x86)/Google/Chrome/Application/chrome.exe",
    "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
  ],
  darwin: ["/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"],
};

// CHROME_EXECUTABLE_PATH, else a locally installed Chrome/Edge (development), else the serverless Chromium build
// from @sparticuz/chromium (Linux, e.g. Vercel).
export async function launchBrowser(env = process.env) {
  const { default: puppeteer } = await import("puppeteer-core");
  const local = env.CHROME_EXECUTABLE_PATH || (localBrowsers[process.platform] ?? []).find(path => existsSync(path));
  if (local) return puppeteer.launch({ executablePath: local, headless: true });
  const { default: chromium } = await import("@sparticuz/chromium");
  return puppeteer.launch({ args: chromium.args, executablePath: await chromium.executablePath(), headless: true });
}

// db: pg pool/client. storage: Supabase storage adapter. demo(versionId): engine demo document of a published version.
// launch(): headless browser. onCaptured(): e.g. invalidate the catalog cache.
export function createPreviewShots({
  db, storage, demo, launch = launchBrowser, onCaptured = () => {}, log = console, now = Date.now, settleMs = defaultSettleMs,
}) {
  async function pending(limit) {
    const { rows } = await db.query(
      `SELECT x.version_id FROM public.published_catalog x
       WHERE NOT EXISTS (SELECT 1 FROM public.template_preview_shots s WHERE s.template_version_id = x.version_id)
       ORDER BY x.published_at DESC NULLS LAST, x.version_id LIMIT $1`, [limit],
    );
    return rows.map(row => row.version_id);
  }

  async function hasShot(versionId) {
    const { rows } = await db.query("SELECT 1 FROM public.template_preview_shots WHERE template_version_id = $1", [versionId]);
    return rows.length > 0;
  }

  async function screenshot(browser, versionId) {
    const document = await demo(versionId);
    const page = await browser.newPage();
    try {
      await page.setViewport(shotViewport);
      await page.setContent(document.html, { waitUntil: "load", timeout: loadTimeoutMs });
      await new Promise(resolve => setTimeout(resolve, settleMs));
      return await page.screenshot({ type: "png" });
    } finally {
      await page.close().catch(() => {});
    }
  }

  async function store(versionId, png) {
    const image = sharp(png);
    const { width, height } = await image.metadata();
    const bytes = await image.webp({ quality: webpQuality }).toBuffer();
    const sum = checksum(bytes);
    const key = `previews/${versionId}-${sum.slice(0, 12)}.webp`;
    try {
      await storage.copyObject(buckets.images, key, { bytes, mimeType: "image/webp" });
    } catch (error) {
      if (error?.code !== "OBJECT_EXISTS") throw error;
    }
    const { rows } = await db.query(
      `INSERT INTO public.template_preview_shots (template_version_id, object_key, width, height, checksum)
       VALUES ($1, $2, $3, $4, $5) ON CONFLICT (template_version_id) DO NOTHING RETURNING template_version_id`,
      [versionId, key, width, height, sum],
    );
    // A concurrent run stored its own shot first: drop ours so no unreferenced object stays behind.
    if (!rows.length) await storage.deleteObject(buckets.images, key).catch(() => {});
    return rows.length > 0;
  }

  // Captures the given versions (published ones without a shot) with one browser, until the deadline.
  async function capture(versionIds, deadline = Infinity) {
    const report = { captured: 0, failed: 0 };
    if (!versionIds.length) return report;
    const browser = await launch();
    try {
      for (const versionId of versionIds) {
        if (now() >= deadline) break;
        try {
          if (await hasShot(versionId)) continue;
          if (await store(versionId, await screenshot(browser, versionId))) report.captured++;
        } catch (error) {
          report.failed++;
          log.error("preview shot failed", { versionId, code: error?.code, message: error?.message });
        }
      }
    } finally {
      await browser.close().catch(() => {});
    }
    if (report.captured) await Promise.resolve(onCaptured()).catch(() => {});
    return report;
  }

  return {
    pending,
    capture,
    // Worker/CLI: fill missing shots for the current published versions.
    async run({ limit = 3, deadline = Infinity } = {}) {
      return capture(await pending(limit), deadline);
    },
    // After publish: shoot that version if it is the current published one and has no shot yet.
    async captureVersion(versionId) {
      const { rows } = await db.query(
        `SELECT 1 FROM public.published_catalog x WHERE x.version_id = $1
         AND NOT EXISTS (SELECT 1 FROM public.template_preview_shots s WHERE s.template_version_id = x.version_id)`, [versionId],
      );
      return rows.length ? capture([versionId]) : { captured: 0, failed: 0 };
    },
  };
}
