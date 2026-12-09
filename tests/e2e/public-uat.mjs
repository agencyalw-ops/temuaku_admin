// End-to-End UAT PRD v1.0: read-only checks of the public storefront, catalog API and one published invitation.
// Only GET requests and page views: no order, payment, WhatsApp message, login or data change. Never part of
// `node --test` (network dependent). Results are printed as JSON lines; screenshots of public site pages go to --out.
//
//   node tests/e2e/public-uat.mjs --site https://temuaku.com --api https://temuakuadmin.vercel.app \
//     --invitation <published-slug> --out <folder outside the repository>
//
// A local Chrome or Edge is used through puppeteer-core (CHROME_PATH overrides the lookup). Invitation pages are
// never captured as screenshots: they hold customer photos.
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import puppeteer from "puppeteer-core";

const args = Object.fromEntries(process.argv.slice(2).reduce((pairs, value, index, all) =>
  value.startsWith("--") ? [...pairs, [value.slice(2), all[index + 1]]] : pairs, []));
const site = (args.site ?? "https://temuaku.com").replace(/\/+$/, "");
const api = (args.api ?? "https://temuakuadmin.vercel.app").replace(/\/+$/, "");
const invitation = args.invitation ?? null;
const out = args.out ?? null;
if (out) mkdirSync(out, { recursive: true });

const results = [];
function record(id, result, actual) {
  const row = { id, result, actual };
  results.push(row);
  console.log(JSON.stringify(row));
}
async function check(id, work) {
  try {
    const value = await work();
    if (value) record(id, value.result, value.actual);
  } catch (error) {
    record(id, "FAIL", "exception: " + (error?.message ?? String(error)).slice(0, 300));
  }
}
const pass = (ok, actual) => ({ result: ok ? "PASS" : "FAIL", actual });
async function get(url, init = {}) {
  const response = await fetch(url, { redirect: "manual", signal: AbortSignal.timeout(30000), ...init,
    headers: { "User-Agent": "temuaku-uat/1.0", ...init.headers } });
  const text = await response.text();
  return { status: response.status, headers: response.headers, text, url };
}
const json = async url => { const response = await get(url, { headers: { Accept: "application/json" } }); return { ...response, body: JSON.parse(response.text) }; };
const title = html => html.match(/<title>([^<]*)<\/title>/)?.[1] ?? null;
const meta = (html, name) => html.match(new RegExp(`<meta[^>]+(?:name|property)="${name}"[^>]+content="([^"]*)"`))?.[1] ?? null;
const canonical = html => html.match(/<link[^>]+rel="canonical"[^>]+href="([^"]*)"/)?.[1] ?? null;
const jsonLd = html => [...html.matchAll(/<script type="application\/ld\+json"[^>]*>([\s\S]*?)<\/script>/g)].map(match => JSON.parse(match[1]));

function findBrowser() {
  const candidates = [process.env.CHROME_PATH, "C:/Program Files/Google/Chrome/Application/chrome.exe",
    "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe", "/usr/bin/google-chrome", "/usr/bin/chromium",
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"];
  return candidates.find(path => path && existsSync(path));
}

// ---------- catalog data used by several cases ----------
const catalog = (await json(api + "/api/catalog/templates?limit=50")).body.data ?? [];
const templates = catalog.map(item => item.slug);
console.error("published templates:", templates.join(", "));

// ---------- HTTP-level cases ----------
await check("WEB-01", async () => {
  const home = await get(site + "/");
  const http = await get(site.replace(/^https:/, "http:") + "/");
  const ok = home.status === 200 && /Temuaku/.test(title(home.text) ?? "") && [301, 307, 308].includes(http.status)
    && (http.headers.get("location") ?? "").startsWith("https://");
  return pass(ok, `GET / ${home.status}, title "${title(home.text)}", http:// → ${http.status} ${http.headers.get("location")}`);
});

await check("WEB-04", async () => {
  const { status, body } = await json(api + "/api/catalog/collection");
  const items = body.data?.items ?? [];
  const slugs = Array.isArray(items) ? items.map(item => item.slug) : [];
  return pass(status === 200 && slugs.length === 7 && new Set(slugs).size === 7,
    `collection API ${status}: ${slugs.length} unique of ${slugs.length} (${slugs.join(", ")})`);
});

await check("WEB-06", async () => {
  const first = catalog[0];
  const hit = (await json(api + "/api/catalog/templates?search=" + encodeURIComponent(first.name))).body.data ?? [];
  const none = (await json(api + "/api/catalog/templates?search=zzzqqq-tidak-ada")).body.data ?? [];
  const category = (await json(api + "/api/catalog/templates?category=" + encodeURIComponent(first.category.slug))).body.data ?? [];
  const page = await get(site + "/template?q=zzzqqq-tidak-ada");
  const ok = hit.some(item => item.slug === first.slug) && none.length === 0 && category.every(item => item.category.slug === first.category.slug)
    && catalog.every(item => Number(item.startingPrice) > 0);
  return pass(ok, `search "${first.name}" → ${hit.length} hit(s); nonsense → ${none.length}; category ${first.category.slug} → ${category.length}; `
    + `all ${catalog.length} have startingPrice > 0; /template?q=… ${page.status}`);
});

await check("WEB-07", async () => {
  const problems = [];
  for (const slug of templates) {
    const detail = await json(api + "/api/catalog/templates/" + slug);
    const bundles = detail.body.data?.bundles ?? [];
    if (detail.status !== 200 || !bundles.length || bundles.some(bundle => !(Number(bundle.price) > 0))) problems.push(slug + ": detail/bundles");
    const preview = await get(api + "/api/catalog/templates/" + slug + "/preview");
    if (preview.status !== 200 || !/<section/.test(preview.text)) problems.push(slug + ": preview " + preview.status);
    for (const path of ["", "/preview", "/coba"]) {
      const page = await get(site + "/template/" + slug + path);
      if (page.status !== 200) problems.push(slug + path + " " + page.status);
    }
  }
  return pass(!problems.length, `${templates.length} templates × (API detail, API preview, page, /preview, /coba)` + (problems.length ? "; problems: " + problems.join("; ") : ": all 200 with bundles priced"));
});

await check("WEB-09", async () => {
  const page = await get(site + "/template/tidak-ada-zzq9");
  const soft = page.status === 200 && /noindex/.test(meta(page.text, "robots") ?? "") && /tidak ditemukan/i.test(page.text);
  const apiDetail = await get(api + "/api/catalog/templates/tidak-ada-zzq9");
  const preview = await get(api + "/api/catalog/templates/tidak-ada-zzq9/preview");
  return pass((page.status === 404 || soft) && apiDetail.status === 404 && preview.status === 404,
    `unknown template: page ${page.status}${soft ? " (streamed not-found page, noindex)" : ""}, API ${apiDetail.status}, preview ${preview.status} (drafts covered by tests/user/catalog.test.mjs)`);
});

await check("WEB-11", async () => {
  const pages = {};
  for (const path of ["/tentang", "/privasi", "/syarat", "/faq"]) pages[path] = await get(site + path);
  const about = pages["/tentang"].text;
  const contact = /wa\.me\/\d+|api\.whatsapp\.com/.test(about) && /mailto:|@/.test(about);
  const terms = pages["/syarat"].text;
  const assisted = /WhatsApp/i.test(terms);
  const ok = Object.values(pages).every(page => page.status === 200) && contact;
  return { result: ok && assisted ? "PASS" : ok ? "FAIL" : "FAIL",
    actual: Object.entries(pages).map(([path, page]) => path + " " + page.status).join(", ")
      + `; contact links on /tentang: ${contact}; /syarat mentions WhatsApp ordering: ${assisted}` };
});

let settings = null;
await check("WA-01-config", async () => {
  const response = await json(api + "/api/catalog/order-settings");
  settings = response.body.data ?? response.body;
  const number = settings?.whatsappNumber ?? null;
  return pass(response.status === 200 && settings?.serviceMode === "ADMIN_ASSISTED" && /^62\d{8,13}$/.test(number ?? ""),
    `order-settings ${response.status}: mode ${settings?.serviceMode}, whatsappNumber ${number ? "set (" + number.slice(0, 4) + "…)" : "NOT SET"}`);
});

await check("WA-04", async () => {
  const response = await get(api + "/api/user/orders", { method: "POST", headers: { "Content-Type": "application/json", Origin: site },
    body: JSON.stringify({ templateId: catalog[0]?.id, bundleId: "x", idempotencyKey: "uat-" + Date.now() }) });
  return { result: response.status === 401 ? "BLOCKED" : "FAIL",
    actual: `anonymous POST /api/user/orders → ${response.status} (auth gate holds). The mode guard itself needs a signed-in `
      + "verified account and is covered by tests/user/order-settings.test.mjs" };
});

await check("SEC-02", async () => {
  const user = await get(api + "/api/user/orders", { headers: { Origin: site } });
  const admin = await get(api + "/api/admin/orders");
  const internal = await get(api + "/api/internal/jobs", { method: "POST" });
  const foreign = await get(api + "/api/catalog/templates", { headers: { Origin: "https://evil.example" } });
  const acao = foreign.headers.get("access-control-allow-origin");
  const leak = [user, admin, internal].some(response => /at .+\.(m?js):\d+|SELECT |postgres/i.test(response.text));
  return pass(user.status === 401 && [401, 403].includes(admin.status) && [401, 403, 405].includes(internal.status) && !acao && !leak,
    `user API no token ${user.status}; admin API no session ${admin.status}; internal jobs ${internal.status}; `
      + `foreign Origin ACAO ${acao ?? "absent"}; stack/SQL in error bodies: ${leak}`);
});

await check("OPS-03", async () => {
  const home = await get(site + "/");
  const www = await get(site.replace("://", "://www.") + "/");
  const hsts = home.headers.get("strict-transport-security");
  return pass(home.status === 200 && Boolean(hsts) && (www.status >= 300 && www.status < 400 ? (www.headers.get("location") ?? "").startsWith(site) : www.status === 200),
    `HSTS: ${hsts ?? "absent"}; www → ${www.status} ${www.headers.get("location") ?? ""}; mode ${settings?.serviceMode ?? "?"}`);
});

// ---------- SEO ----------
await check("SEO-01", async () => {
  const rows = [];
  let ok = true;
  for (const path of ["/", "/template", "/template/" + templates[0], "/faq"]) {
    const page = await get(site + path);
    const row = { path, status: page.status, title: title(page.text), canonical: canonical(page.text), description: Boolean(meta(page.text, "description")),
      h1: /<h1[\s>]/.test(page.text), robots: meta(page.text, "robots") };
    if (page.status !== 200 || !row.title || !row.canonical?.startsWith("https://temuaku.com") || !row.description || !row.h1 || /noindex/.test(row.robots ?? "")) ok = false;
    rows.push(`${path}: ${row.status}, canonical ${row.canonical}, description ${row.description}, h1 ${row.h1}, robots ${row.robots ?? "-"}`);
  }
  const catalogPage = await get(site + "/template");
  const named = catalog.filter(item => catalogPage.text.includes(item.name)).length;
  rows.push(`initial HTML of /template names ${named}/${catalog.length} templates`);
  return pass(ok && named === catalog.length, rows.join(" | "));
});

let sitemap = "";
await check("SEO-02", async () => {
  const robots = await get(site + "/robots.txt");
  sitemap = (await get(site + "/sitemap.xml")).text;
  const urls = [...sitemap.matchAll(/<loc>([^<]+)<\/loc>/g)].map(match => match[1]);
  const missing = templates.filter(slug => !urls.includes("https://temuaku.com/template/" + slug));
  const privateUrls = urls.filter(url => /^https:\/\/[^/]+\/(dashboard|checkout|editor|undangan|pesanan|refund|api|masuk|daftar)(\/|$)/.test(url));
  const gpt = /User-agent:\s*GPTBot[\s\S]*?Disallow:\s*\//i.test(robots.text);
  return pass(robots.status === 200 && /Sitemap:\s*https:\/\/temuaku\.com\/sitemap\.xml/i.test(robots.text) && !missing.length && !privateUrls.length,
    `robots.txt ${robots.status} (GPTBot blocked: ${gpt}, OAI-SearchBot listed: ${/OAI-SearchBot/i.test(robots.text)}); sitemap ${urls.length} URLs; `
      + `missing templates: ${missing.join(", ") || "none"}; private URLs: ${privateUrls.join(", ") || "none"}`);
});

await check("SEO-03", async () => {
  const rows = [];
  let ok = true;
  for (const path of ["/dashboard", "/checkout", "/masuk", "/daftar", "/editor/00000000-0000-0000-0000-000000000000"]) {
    const page = await get(site + path);
    const robots = meta(page.text, "robots") ?? page.headers.get("x-robots-tag") ?? "";
    if (!/noindex/.test(robots)) ok = false;
    rows.push(`${path}: ${page.status} robots "${robots || "-"}"`);
  }
  return pass(ok, rows.join("; "));
});

await check("SEO-04", async () => {
  const notes = [];
  let ok = true;
  for (const path of ["/", "/template/" + templates[0], "/faq"]) {
    const blocks = jsonLd((await get(site + path)).text);
    const text = JSON.stringify(blocks);
    if (/aggregateRating|"review"/i.test(text)) { ok = false; notes.push(path + ": rating/review markup"); }
    const offers = [...text.matchAll(/"price":"?(\d+)"?[^}]*?"priceCurrency":"(\w+)"/g)].map(match => match[1] + " " + match[2]);
    notes.push(`${path}: ${blocks.length} JSON-LD block(s) parsed, types ${[...new Set(blocks.flatMap(block => [block["@type"], ...(block["@graph"] ?? []).map(node => node["@type"])]).filter(Boolean))].join("/")}`
      + (offers.length ? `, offers ${offers.join(", ")}` : ""));
    if (offers.some(offer => !offer.endsWith("IDR"))) ok = false;
  }
  const detail = (await json(api + "/api/catalog/templates/" + templates[0])).body.data;
  notes.push(`API prices for ${templates[0]}: ${(detail?.bundles ?? []).map(bundle => bundle.price).join(", ")}`);
  const og = await get(site + "/template/" + templates[0]);
  notes.push(`og:title ${Boolean(meta(og.text, "og:title"))}, og:image ${Boolean(meta(og.text, "og:image"))}`);
  return pass(ok, notes.join(" | "));
});

// ---------- published invitation ----------
if (invitation) {
  await check("PUB-13", async () => {
    const page = await get(site + "/" + invitation);
    const robots = meta(page.text, "robots") ?? "";
    const header = page.headers.get("x-robots-tag") ?? "";
    const inSitemap = sitemap.includes("/" + invitation + "<");
    const phone = /(\+?62|0)8\d{8,11}/.test(page.text.replace(/<[^>]+>/g, " "));
    return pass(page.status === 200 && /noindex/.test(robots + header) && !inSitemap,
      `GET /${invitation} ${page.status}; robots meta "${robots}", X-Robots-Tag "${header || "-"}"; in sitemap: ${inSitemap}; `
        + `cache-control ${page.headers.get("cache-control")}; phone-like number in visible text: ${phone}`);
  });
  await check("PUB-06", async () => {
    const page = await get(site + "/" + invitation);
    const leaks = /\/api\/review\/|\/api\/preview\/|temuakuadmin|token=ey[^"']*role/i.test(page.text.replace(/\/storage\/v1\/object\/sign\/[^"']+/g, ""));
    return pass(page.status === 200 && !leaks, `public URL ${site}/${invitation} answers ${page.status}; admin host or preview/review token in page: ${leaks}`);
  });
}

// ---------- secrets in client bundles ----------
await check("SEC-01", async () => {
  const scripts = new Set();
  for (const path of ["/", "/template", "/template/" + templates[0], "/checkout", "/dashboard", "/masuk"]) {
    const page = await get(site + path);
    for (const match of page.text.matchAll(/<script[^>]+src="([^"]+\.js[^"]*)"/g)) scripts.add(new URL(match[1], site).href);
  }
  const patterns = [/SB-Mid-server-[\w-]+/, /Mid-server-[\w-]{10,}/, /sb_secret_[\w-]+/, /postgres(?:ql)?:\/\/[^"'\s]+/, /-----BEGIN [A-Z ]*PRIVATE KEY-----/,
    /CRON_SECRET|SUPABASE_SECRET_KEY|MIDTRANS_SERVER_KEY|DATABASE_URL/];
  const findings = [];
  let jwtRoles = new Set();
  for (const url of scripts) {
    const text = (await get(url)).text;
    for (const pattern of patterns) if (pattern.test(text)) findings.push(url.split("/").pop() + " ~ " + pattern.source.slice(0, 24));
    for (const match of text.matchAll(/eyJ[\w-]+\.(eyJ[\w-]+)\.[\w-]+/g)) {
      try { jwtRoles.add(JSON.parse(Buffer.from(match[1], "base64url").toString()).role ?? "?"); } catch { /* not a JWT */ }
    }
  }
  const serviceRole = jwtRoles.has("service_role");
  return pass(!findings.length && !serviceRole,
    `${scripts.size} client scripts scanned; secret patterns: ${findings.join("; ") || "none"}; embedded JWT roles: ${[...jwtRoles].join(", ") || "none"}`
      + " (anon/publishable keys are public by design)");
});

// ---------- browser cases ----------
const executablePath = findBrowser();
if (!executablePath) {
  for (const id of ["WEB-02", "WEB-03", "WEB-04-ui", "WEB-10", "PUB-04", "PUB-05", "PERF-01"]) record(id, "BLOCKED", "no local Chrome/Edge");
} else {
  const browser = await puppeteer.launch({ executablePath, headless: true, args: ["--no-first-run", "--no-default-browser-check"] });
  try {
    const open = async (url, width, height = 900, mobile = width < 768) => {
      const context = await browser.createBrowserContext();
      const page = await context.newPage();
      const errors = [];
      page.on("pageerror", error => errors.push("pageerror: " + error.message.slice(0, 160)));
      page.on("console", message => { if (message.type() === "error") errors.push("console: " + message.text().slice(0, 160)); });
      await page.setViewport({ width, height, isMobile: mobile, hasTouch: mobile, deviceScaleFactor: 1 });
      const response = await page.goto(url, { waitUntil: "networkidle2", timeout: 60000 });
      return { context, page, errors, status: response?.status() };
    };

    await check("WEB-02", async () => {
      const rows = [];
      let ok = true;
      for (const path of ["/", "/template", "/template/" + templates[0], "/template/" + templates[0] + "/preview", "/faq", "/tentang"]) {
        for (const width of [320, 390, 768, 1440]) {
          const { context, page, errors, status } = await open(site + path, width);
          const overflow = await page.evaluate(() => {
            const limit = document.documentElement.clientWidth;
            const wide = [...document.querySelectorAll("body *")].filter(element => {
              const box = element.getBoundingClientRect();
              const style = getComputedStyle(element);
              // Content inside a horizontally scrollable strip (filter chips, sliders) may extend past the edge by design.
              let scroller = element.parentElement;
              while (scroller && !["auto", "scroll", "hidden", "clip"].includes(getComputedStyle(scroller).overflowX)) scroller = scroller.parentElement;
              return box.width > 0 && box.right > limit + 1 && style.position !== "fixed"
                && (!scroller || scroller === document.body || scroller === document.documentElement) && !element.closest("[aria-hidden=true]");
            }).slice(0, 3).map(element => element.tagName.toLowerCase() + (element.className && typeof element.className === "string" ? "." + element.className.trim().split(/\s+/)[0] : ""));
            return { scroll: document.documentElement.scrollWidth, client: limit, wide };
          });
          const horizontal = overflow.scroll > overflow.client + 1;
          if (status !== 200 || horizontal || errors.some(error => error.startsWith("pageerror"))) ok = false;
          if (horizontal || overflow.wide.length || errors.length || status !== 200) rows.push(`${path}@${width}: ${status}, scroll ${overflow.scroll}/${overflow.client}`
            + (overflow.wide.length ? ", past edge: " + overflow.wide.join(" ") : "") + (errors.length ? ", " + errors.slice(0, 2).join(" ; ") : ""));
          if (out) await page.screenshot({ path: join(out, `web02${path.replace(/\//g, "_") || "_home"}_${width}.png`), fullPage: true });
          await context.close();
        }
      }
      return pass(ok, "6 pages × 320/390/768/1440: " + (rows.length ? rows.join(" | ") : "no horizontal scroll, nothing past the right edge, no page errors"));
    });

    await check("WEB-03", async () => {
      const rows = [];
      let ok = true;
      const { context, page } = await open(site + "/", 390, 844);
      const items = await page.$$eval(".mobile-bottom-nav a, .mobile-bottom-nav button", nodes => nodes.map(node => ({
        label: node.textContent.trim().replace(/\s+/g, " ").replace(/\d+\+?$/, "").trim(), href: node.getAttribute("href") })));
      await context.close();
      for (const [index, item] of items.entries()) {
        const session = await open(site + "/", 390, 844);
        const target = (await session.page.$$(".mobile-bottom-nav a, .mobile-bottom-nav button"))[index];
        await target.click();
        await new Promise(resolve => setTimeout(resolve, 1500));
        const url = session.page.url().replace(site, "") || "/";
        const dialog = await session.page.$$eval("dialog[open],[role=dialog]", nodes => nodes.some(node => node.getClientRects().length > 0)).catch(() => false);
        rows.push(`${item.label} → ${url}${dialog ? " (login dialog)" : ""}`);
        if (/^beranda$/i.test(item.label) && url !== "/") ok = false;
        if (/^template$/i.test(item.label) && !url.startsWith("/template")) ok = false;
        if (/^(undangan|riwayat|profil)$/i.test(item.label) && !dialog && !/masuk|dashboard/.test(url)) ok = false;
        await session.context.close();
      }
      return pass(ok && items.length >= 4, `${items.length} bottom-nav items as anonymous visitor: ` + rows.join("; "));
    });

    await check("WEB-04-ui", async () => {
      const { context, page } = await open(site + "/", 1440);
      // The page holds one gallery per layout; only the visible one counts.
      const galleries = await page.$$eval(".coverflow", nodes => nodes.map(node => ({ visible: node.getClientRects().length > 0, cards: node.querySelectorAll(".coverflow-card").length })));
      const cards = galleries.filter(gallery => gallery.visible).map(gallery => gallery.cards);
      let next = null;
      for (const button of await page.$$("[aria-label='Template berikutnya']")) if (!next && await button.boundingBox()) next = button;
      const seen = [];
      for (let step = 0; step < 8; step += 1) {
        seen.push(await page.$$eval(".coverflow-range", nodes => nodes.find(node => node.getClientRects().length)?.getAttribute("aria-valuetext") ?? null));
        await next?.click();
        await new Promise(resolve => setTimeout(resolve, 600));
      }
      await context.close();
      const distinct = new Set(seen.slice(0, 7)).size;
      return pass(cards.length === 1 && cards[0] === 7 && distinct === 7 && seen[7] === seen[0],
        `visible galleries ${cards.length} with ${cards.join("/")} cards (${galleries.length - cards.length} hidden layout variant); next arrow visited ${distinct} distinct slides then wrapped to "${seen[7]}"`);
    });

    await check("WEB-07-assets", async () => {
      const rows = [];
      let ok = true;
      for (const slug of templates) {
        const { context, page, errors, status } = await open(api + "/api/catalog/templates/" + slug + "/preview", 390, 844);
        const images = await page.evaluate(async () => {
          const list = [...document.querySelectorAll("img")];
          list.forEach(image => { image.loading = "eager"; });
          await Promise.all(list.map(image => image.complete ? null : new Promise(resolve => { image.onload = image.onerror = resolve; setTimeout(resolve, 15000); })));
          const backgrounds = [...document.querySelectorAll("*")].map(element => getComputedStyle(element).backgroundImage).filter(value => value.startsWith("url(")).length;
          return { total: list.length, broken: list.filter(image => !image.naturalWidth).map(image => image.src.split("/").pop().slice(0, 40)), backgrounds };
        });
        if (status !== 200 || images.broken.length || errors.some(error => error.startsWith("pageerror"))) ok = false;
        rows.push(`${slug}: ${status}, img ${images.total - images.broken.length}/${images.total}${images.broken.length ? " broken " + images.broken.join(",") : ""}, css backgrounds ${images.backgrounds}, page errors ${errors.filter(error => error.startsWith("pageerror")).length}`);
        await context.close();
      }
      return pass(ok, "demo previews in a browser: " + rows.join("; "));
    });

    await check("WA-01", async () => {
      const rows = [];
      let ok = true;
      for (const slug of templates.slice(0, 3)) {
        const { context, page } = await open(site + "/template/" + slug, 390, 844);
        const href = await page.$$eval("a[href*='wa.me/']", nodes => nodes.map(node => node.href).find(link => /text=/.test(link)) ?? null);
        await context.close();
        const url = href ? new URL(href) : null;
        const number = url?.pathname.replace(/\//g, "") ?? "";
        const text = url?.searchParams.get("text") ?? "";
        const detail = (await json(api + "/api/catalog/templates/" + slug)).body.data;
        const bundle = detail?.bundles?.[0];
        const price = bundle ? Number(bundle.price).toLocaleString("id-ID") : "?";
        const fields = { name: text.includes(detail?.name ?? "\u0000"), bundle: text.includes(bundle?.name ?? "\u0000"), price: text.includes(price),
          days: new RegExp(String(bundle?.durationDays ?? "\u0000") + "\\s*hari").test(text), photos: new RegExp("foto:\\s*" + String(bundle?.maxPhotos ?? "\u0000") + "\\b", "i").test(text),
          link: text.includes(site + "/template/" + slug) };
        if (!/^62\d{8,13}$/.test(number) || Object.values(fields).some(value => !value)) ok = false;
        rows.push(`${slug}: number ${number.slice(0, 5)}…, fields ${Object.entries(fields).map(([key, value]) => key + (value ? "✓" : "✗")).join(" ")}`);
      }
      return pass(ok, "Pesan via WhatsApp link (not opened, nothing sent): " + rows.join("; "));
    });

    await check("WEB-10", async () => {
      const rows = [];
      let ok = true;
      for (const path of ["/", "/template", "/template/" + templates[0], "/faq"]) {
        const { context, page } = await open(site + path, 1440);
        const audit = await page.evaluate(() => {
          const name = element => (element.getAttribute("aria-label") || element.getAttribute("title") || element.textContent || element.querySelector("img[alt]")?.alt || "").trim();
          const visible = element => element.getClientRects().length > 0 && !element.closest("[aria-hidden=true]");
          return {
            lang: document.documentElement.lang,
            unnamed: [...document.querySelectorAll("a[href],button")].filter(element => visible(element) && element.tabIndex >= 0 && !name(element)).length,
            noAlt: [...document.querySelectorAll("img")].filter(element => visible(element) && !element.hasAttribute("alt")).length,
            unlabeled: [...document.querySelectorAll("input:not([type=hidden]),select,textarea")].filter(element => visible(element)
              && !element.labels?.length && !element.getAttribute("aria-label") && !element.getAttribute("aria-labelledby")).length,
            zoomBlocked: /user-scalable=no|maximum-scale=1(?:\.0)?\b/.test(document.querySelector("meta[name=viewport]")?.content ?? ""),
          };
        });
        if (!audit.lang || audit.unnamed || audit.noAlt || audit.unlabeled || audit.zoomBlocked) ok = false;
        rows.push(`${path}: lang ${audit.lang}, unnamed controls ${audit.unnamed}, img without alt ${audit.noAlt}, unlabeled inputs ${audit.unlabeled}, zoom blocked ${audit.zoomBlocked}`);
        await context.close();
      }
      return { result: ok ? "PASS" : "FAIL", actual: "automated basics only (contrast and screen reader not covered): " + rows.join(" | ") };
    });

    if (invitation) {
      await check("PUB-04", async () => {
        const rows = [];
        let ok = true;
        for (const width of [390, 1440]) {
          const { context, page, errors, status } = await open(site + "/" + invitation, width);
          const images = await page.evaluate(async () => {
            const list = [...document.querySelectorAll("img")];
            list.forEach(image => { image.loading = "eager"; });
            await Promise.all(list.map(image => image.complete ? null : new Promise(resolve => { image.onload = image.onerror = resolve; setTimeout(resolve, 15000); })));
            return { total: list.length, broken: list.filter(image => !image.naturalWidth).length };
          });
          const login = /masuk|login|kata sandi/i.test(await page.evaluate(() => document.body.innerText.slice(0, 400)));
          if (status !== 200 || images.broken || login) ok = false;
          rows.push(`${width}px: ${status}, images ${images.total - images.broken}/${images.total} loaded, login prompt ${login}, errors ${errors.length}`);
          await context.close();
        }
        return pass(ok, `fresh browser context, no account: ${rows.join("; ")}`);
      });
      await check("PUB-05", async () => {
        const { context, page } = await open(site + "/" + invitation, 390, 844);
        const facts = await page.evaluate(() => ({
          sections: document.querySelectorAll("section").length,
          maps: [...document.querySelectorAll("a[href*='google.com/maps'],a[href*='goo.gl/maps'],a[href*='maps.app']")].map(link => link.href.slice(0, 60)),
          audio: [...document.querySelectorAll("audio")].map(audio => ({ autoplay: audio.autoplay, src: Boolean(audio.currentSrc || audio.src || audio.querySelector("source")) })),
          countdown: /hari|jam|menit|detik/i.test(document.body.innerText),
        }));
        await context.close();
        return { result: "BLOCKED", actual: `structure only (content correctness needs the customer's data sheet): ${facts.sections} sections, `
          + `map links ${facts.maps.length}, audio ${JSON.stringify(facts.audio)}, countdown words ${facts.countdown}` };
      });
    }

    await check("PERF-01", async () => {
      const rows = [];
      let ok = true;
      for (const path of ["/", "/template", "/template/" + templates[0]]) {
        const context = await browser.createBrowserContext();
        const page = await context.newPage();
        const errors = [];
        page.on("pageerror", error => errors.push(error.message));
        await page.setViewport({ width: 390, height: 844, isMobile: true, hasTouch: true });
        const client = await page.createCDPSession();
        await client.send("Network.enable");
        await client.send("Network.emulateNetworkConditions", { offline: false, latency: 150, downloadThroughput: 1.6 * 1024 * 1024 / 8, uploadThroughput: 750 * 1024 / 8 });
        await client.send("Emulation.setCPUThrottlingRate", { rate: 4 });
        await page.evaluateOnNewDocument(() => {
          window.__uat = { lcp: 0, cls: 0 };
          new PerformanceObserver(list => { for (const entry of list.getEntries()) window.__uat.lcp = entry.startTime; }).observe({ type: "largest-contentful-paint", buffered: true });
          new PerformanceObserver(list => { for (const entry of list.getEntries()) if (!entry.hadRecentInput) window.__uat.cls += entry.value; }).observe({ type: "layout-shift", buffered: true });
        });
        const started = Date.now();
        const response = await page.goto(site + path, { waitUntil: "load", timeout: 90000 });
        await new Promise(resolve => setTimeout(resolve, 2500));
        const metrics = await page.evaluate(() => window.__uat);
        const cta = await page.evaluate(() => [...document.querySelectorAll("a.button,button.button,.button,a[href^='/template/']")].some(element => {
          const box = element.getBoundingClientRect(); return box.width > 0 && box.height >= 32;
        }));
        if (response?.status() !== 200 || errors.length || !cta) ok = false;
        rows.push(`${path}: load ${Date.now() - started} ms, LCP ${Math.round(metrics.lcp)} ms, CLS ${metrics.cls.toFixed(3)}, errors ${errors.length}, CTA visible ${cta}`);
        await context.close();
      }
      return pass(ok, "lab only, 390px, 1.6 Mbps/150 ms, CPU ×4: " + rows.join(" | "));
    });
  } finally {
    await browser.close();
  }
}

if (out) writeFileSync(join(out, "public-uat-results.json"), JSON.stringify({ site, api, invitation, at: new Date().toISOString(), results }, null, 2));
const failed = results.filter(row => row.result === "FAIL").length;
console.error(`done: ${results.length} checks, ${failed} FAIL`);
