// Read-only regression checks for the performance work (Performance PRD v2.0 §9/§11.8).
// Usage: node tests/e2e/perf-regression.mjs http://localhost:3000   (a production build; no writes, no login)
import puppeteer from "puppeteer-core";

const site = process.argv[2] || "http://localhost:3000";
const results = [];
// ok: true → PASS, false → FAIL, null → BLOCKED (the production data needed for the check is missing).
const record = (id, ok, detail) => { results.push({ id, ok, detail }); console.log(`${ok === null ? "BLOCKED" : ok ? "PASS" : "FAIL"} ${id} — ${detail}`); };
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const browser = await puppeteer.launch({ executablePath: "C:/Program Files/Google/Chrome/Application/chrome.exe", headless: true });
try {
  // 1. Desktop coverflow: seven slides, arrows, counter, Explore, keyboard.
  {
    const page = await browser.newPage();
    await page.setViewport({ width: 1440, height: 900 });
    await page.goto(site + "/", { waitUntil: "networkidle0", timeout: 90000 });
    const flow = await page.evaluateHandle(() => [...document.querySelectorAll(".coverflow")].find((el) => el.getBoundingClientRect().width > 0));
    const read = () => flow.evaluate((el) => ({ count: el.querySelector(".coverflow-count")?.textContent.trim(), explore: el.querySelector("a.button--ivory")?.getAttribute("href"), cards: el.querySelectorAll(".coverflow-card").length }));
    const start = await read();
    const seen = [start.count];
    const explores = new Set([start.explore]);
    const next = await flow.evaluateHandle((el) => el.querySelector('button[aria-label="Template berikutnya"]'));
    for (let i = 0; i < 7; i += 1) { await next.click(); await wait(450); const state = await read(); seen.push(state.count); explores.add(state.explore); }
    record("PERF-03 coverflow arrows", start.cards === 7 && seen[7] === seen[0] && new Set(seen).size === 7 && explores.size === 7, `cards ${start.cards}; counter ${seen.join(" → ")}; ${explores.size} distinct Explore links`);
    await flow.evaluate((el) => el.focus?.());
    await page.focus(".coverflow button[aria-label='Template berikutnya']");
    const before = (await read()).count;
    await page.keyboard.press("ArrowRight"); await wait(450);
    const after = (await read()).count;
    record("PERF-15 coverflow keyboard", before !== after, `ArrowRight ${before} → ${after}`);
    const images = await flow.evaluate((el) => [...el.querySelectorAll(".coverflow-card img")].map((img) => ({ src: img.currentSrc || img.src, ok: img.complete && img.naturalWidth > 0 })));
    const loaded = images.filter((img) => img.ok && !img.src.startsWith("data:")).length;
    record("ADV-03 coverflow images", images.length === 7 && loaded === 7, `${loaded}/7 card images decoded after load + idle`);
    await page.close();
  }

  // 2. Mobile homepage: featured max 3, hero, no auth/payment code for guests.
  {
    const page = await browser.newPage();
    await page.setViewport({ width: 390, height: 844, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
    const urls = [];
    page.on("request", (request) => urls.push(request.url()));
    await page.goto(site + "/", { waitUntil: "networkidle0", timeout: 90000 });
    const state = await page.evaluate(() => ({
      featured: document.querySelectorAll("ul.mobile-featured__list > li").length,
      hero: (() => { const img = document.querySelector(".mobile-hero__photo img"); return img ? { src: img.currentSrc.split("/").pop(), ok: img.naturalWidth > 0 } : null; })(),
      desktopHeroBytes: performance.getEntriesByType("resource").filter((r) => /wedding-placeholder\.webp/.test(r.name)).length,
    }));
    record("PERF-16 featured max 3", state.featured === 0 ? null : state.featured <= 3, state.featured === 0 ? "no featured templates set in admin: section hidden by design" : `${state.featured} featured items`);
    record("ADV-01 one hero per viewport (390)", state.hero?.ok && state.desktopHeroBytes === 0, `mobile hero ${state.hero?.src} decoded; desktop hero requests ${state.desktopHeroBytes}`);
    const auth = urls.filter((url) => /supabase\.co\/(auth|rest)|midtrans|snap\.js/.test(url));
    record("ADV-02 guest homepage", auth.length === 0, `${auth.length} auth/payment requests`);
    await page.close();
  }

  // 2b. Desktop homepage downloads only the desktop hero, at high priority.
  {
    const page = await browser.newPage();
    await page.setViewport({ width: 1440, height: 900 });
    await page.goto(site + "/", { waitUntil: "networkidle0", timeout: 90000 });
    const state = await page.evaluate(() => {
      const names = performance.getEntriesByType("resource").map((r) => r.name);
      const lcp = new Promise((resolve) => new PerformanceObserver((list) => { const entries = list.getEntries(); resolve(entries.at(-1)?.url ?? entries.at(-1)?.element?.tagName ?? ""); }).observe({ type: "largest-contentful-paint", buffered: true }));
      return lcp.then((url) => ({ desktop: names.filter((n) => /wedding-placeholder\.webp/.test(n)).length, mobile: names.filter((n) => /mobile-wedding-couple\.webp/.test(n)).length, lcp: url.split("/").pop() }));
    });
    record("ADV-01 one hero per viewport (1440)", state.desktop === 1 && state.mobile === 0, `desktop hero requests ${state.desktop}, mobile hero requests ${state.mobile}; LCP ${state.lcp}`);
    await page.close();
  }

  // 3. Detail page WhatsApp CTA and no Snap.
  {
    const page = await browser.newPage();
    await page.setViewport({ width: 390, height: 844, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
    const urls = [];
    page.on("request", (request) => urls.push(request.url()));
    await page.goto(site + "/template/doodle", { waitUntil: "networkidle0", timeout: 90000 });
    const cta = await page.evaluate(() => {
      const link = document.querySelector("a.whatsapp-order__open");
      return link ? { href: link.getAttribute("href").replace(/text=.*/, "text=…"), visible: link.getBoundingClientRect().height > 0 } : null;
    });
    const snap = urls.filter((url) => /midtrans|snap/.test(url)).length;
    record("PERF-11 WhatsApp CTA", Boolean(cta?.visible) && snap === 0, cta ? `CTA ${cta.href}; Snap requests ${snap}` : `no WhatsApp CTA rendered; Snap requests ${snap}`);
    await page.close();
  }

  // 4. Reduced motion: content visible, no reveal animation.
  {
    const page = await browser.newPage();
    await page.setViewport({ width: 1440, height: 900 });
    await page.emulateMediaFeatures([{ name: "prefers-reduced-motion", value: "reduce" }]);
    await page.goto(site + "/", { waitUntil: "networkidle0", timeout: 90000 });
    await page.evaluate(async () => { for (let y = 0; y < document.body.scrollHeight; y += 600) { window.scrollTo(0, y); await new Promise((r) => setTimeout(r, 60)); } });
    await wait(400);
    const state = await page.evaluate(() => {
      const reveals = [...document.querySelectorAll(".reveal")];
      return { total: reveals.length, animated: reveals.filter((el) => el.hasAttribute("data-revealed")).length, hidden: reveals.filter((el) => Number(getComputedStyle(el).opacity) < 1).length, heroTransform: getComputedStyle(document.querySelector(".wedding-hero__image") ?? document.body).transform };
    });
    record("PERF-15 reduced motion", state.animated === 0 && state.hidden === 0 && (state.heroTransform === "none" || state.heroTransform === "matrix(1, 0, 0, 1, 0, 0)"), `${state.total} sections, ${state.animated} animated, ${state.hidden} not fully opaque, hero transform ${state.heroTransform}`);
    await page.close();
  }

  // 5. Normal motion: sections reveal once and end fully opaque.
  {
    const page = await browser.newPage();
    await page.setViewport({ width: 1440, height: 900 });
    await page.goto(site + "/", { waitUntil: "networkidle0", timeout: 90000 });
    await page.evaluate(async () => { for (let y = 0; y < document.body.scrollHeight; y += 500) { window.scrollTo(0, y); await new Promise((r) => setTimeout(r, 120)); } });
    await wait(1200);
    // Only rendered sections: the mobile tree is display:none on desktop, so its sections never intersect.
    const state = await page.evaluate(() => { const reveals = [...document.querySelectorAll(".reveal")].filter((el) => el.getClientRects().length > 0); return { total: reveals.length, revealed: reveals.filter((el) => el.hasAttribute("data-revealed")).length, hidden: reveals.filter((el) => Number(getComputedStyle(el).opacity) < 1).length }; });
    record("Reveal motion", state.revealed === state.total && state.hidden === 0, `${state.revealed}/${state.total} revealed, ${state.hidden} not fully opaque`);
    await page.close();
  }

  // 6. Preview open/close x20: heap and listeners.
  {
    const page = await browser.newPage();
    await page.setViewport({ width: 390, height: 844, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
    const cdp = await page.createCDPSession();
    const heap = async () => { await cdp.send("HeapProfiler.collectGarbage"); return (await page.metrics()).JSHeapUsedSize / 1048576; };
    await page.goto(site + "/template/doodle", { waitUntil: "networkidle0", timeout: 90000 });
    const samples = [];
    for (let i = 0; i < 20; i += 1) {
      await page.evaluate(() => { const link = [...document.querySelectorAll("a")].find((a) => /\/template\/doodle\/preview$/.test(a.getAttribute("href") || "")); link?.click(); });
      await page.waitForFunction(() => location.pathname.endsWith("/preview"), { timeout: 30000 });
      await wait(900);
      await page.goBack({ waitUntil: "networkidle0" });
      await page.waitForFunction(() => location.pathname === "/template/doodle", { timeout: 30000 });
      await wait(300);
      if (i === 1 || i === 9 || i === 19) samples.push((await heap()).toFixed(1));
    }
    const listeners = (await page.metrics()).JSEventListeners;
    const audio = await page.evaluate(() => [...document.querySelectorAll("audio, iframe")].length);
    const growth = Number(samples[2]) - Number(samples[0]);
    // The Next.js router keeps the last visited route mounted but hidden, so one preview iframe may remain (bounded).
    record("PERF-06 preview x20", growth < 3 && audio <= 1, `heap after GC ${samples.join(" → ")} MB (cycle 2/10/20); listeners ${listeners}; audio/iframes left ${audio}`);
    await page.close();
  }
} finally {
  await browser.close();
}
console.log(JSON.stringify({ pass: results.filter((r) => r.ok === true).length, fail: results.filter((r) => r.ok === false).length, blocked: results.filter((r) => r.ok === null).length }));
