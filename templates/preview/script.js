// Developer preview: reads ../catalog.json (written by tools/build.mjs and tools/qa.mjs) and shows every template
// with search, a category filter, palette swatches, QA status and a mobile / tablet / desktop frame.
// Serve with: node templates/tools/serve.mjs  →  http://localhost:4610/preview/
const $ = selector => document.querySelector(selector);
const grid = $("#grid"), empty = $("#empty"), filters = $("#filters"), query = $("#q");
const viewer = $("#viewer"), device = $("#device"), frame = $("#frame"), info = $("#info");
const state = { templates: [], category: "Semua", current: null, frame: "mobile", doc: "index.html" };

const kb = bytes => Math.round(bytes / 1024) + " KB";
const text = value => document.createTextNode(String(value ?? ""));
function el(tag, attributes = {}, ...children) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(attributes)) {
    if (key === "style") node.style.cssText = value;
    else node.setAttribute(key, value);
  }
  for (const child of children) node.append(child instanceof Node ? child : text(child));
  return node;
}

function statusOf(item) {
  if (item.status !== "built") return { label: "Belum dibangun", ok: false };
  if (!item.qa) return { label: "Dibangun · QA belum dijalankan", ok: false };
  return item.qa.pass ? { label: "Lulus QA", ok: true } : { label: "QA gagal", ok: false };
}

function matches(item) {
  if (state.category !== "Semua" && item.category !== state.category) return false;
  const q = query.value.trim().toLowerCase();
  if (!q) return true;
  return [item.name, item.category, item.style, item.description, item.slug, Object.values(item.fonts ?? {}).join(" ")].join(" ").toLowerCase().includes(q);
}

function renderFilters() {
  const counts = new Map([["Semua", state.templates.length]]);
  for (const item of state.templates) counts.set(item.category, (counts.get(item.category) ?? 0) + 1);
  filters.replaceChildren(...[...counts].map(([name, count]) => {
    const button = el("button", { type: "button", "aria-pressed": String(name === state.category) }, name, el("small", {}, count));
    button.addEventListener("click", () => { state.category = name; renderFilters(); renderGrid(); });
    return button;
  }));
}

function renderGrid() {
  const tpl = $("#card-tpl");
  const items = state.templates.filter(matches);
  grid.replaceChildren(...items.map(item => {
    const node = tpl.content.firstElementChild.cloneNode(true);
    const status = statusOf(item);
    node.dataset.slug = item.slug;
    if (state.current?.slug === item.slug) node.setAttribute("aria-current", "true");
    node.querySelector("img").src = "../" + item.thumbnail;
    node.querySelector("img").alt = "Tampilan pertama " + item.name;
    node.querySelector(".card__num").textContent = "#" + String(item.number).padStart(2, "0");
    const badge = node.querySelector(".status");
    badge.textContent = (status.ok ? "● " : "○ ") + status.label;
    badge.classList.add(status.ok ? "status--ok" : "status--bad");
    node.querySelector(".card__name").textContent = item.name;
    node.querySelector(".card__cat").textContent = item.category;
    node.querySelector(".swatches").replaceChildren(...Object.entries(item.palette ?? {}).map(([name, color]) => el("i", { title: name + " " + color, style: "background:" + color })));
    node.querySelector(".card__meta").textContent = item.qa ? "LCP " + item.qa.lcpMs + " ms · CLS " + item.qa.cls + " · " + kb(item.qa.initialTransferBytes) : (item.fonts?.display ?? "");
    node.querySelector(".card__hit").addEventListener("click", () => open(item));
    return node;
  }));
  empty.hidden = items.length > 0;
  const passed = state.templates.filter(item => statusOf(item).ok).length;
  $("#summary").textContent = state.templates.length + " template · " + passed + " lulus QA · " + items.length + " ditampilkan";
}

function renderInfo(item) {
  const status = statusOf(item);
  info.replaceChildren(
    el("h3", {}, "Deskripsi"), el("p", {}, item.description),
    el("h3", {}, "Gaya"), el("p", {}, item.style),
    el("h3", {}, "Palet"), el("div", { class: "swatches" }, ...Object.entries(item.palette ?? {}).map(([name, color]) => el("i", { title: name + " " + color, style: "background:" + color }))),
    el("h3", {}, "Huruf"), el("p", {}, Object.entries(item.fonts ?? {}).map(([role, name]) => role + ": " + name).join(" · ")),
    el("h3", {}, "Gerak"), el("p", {}, item.motion),
    el("h3", {}, "Slot foto desain"), el("ul", {}, ...(item.imageSlots ?? []).map(slot => el("li", {}, slot.key + " — " + (slot.label ?? "")))),
    el("h3", {}, "Bagian"), el("p", {}, (item.sections ?? []).join(" → ")),
    el("h3", {}, "Status"),
    el("dl", {},
      el("dt", {}, "QA"), el("dd", {}, status.label + (item.qa ? " (" + item.qa.testedAt + ")" : "")),
      el("dt", {}, "LCP"), el("dd", {}, item.qa ? item.qa.lcpMs + " ms (lab, 390×844)" : "—"),
      el("dt", {}, "CLS"), el("dd", {}, item.qa ? String(item.qa.cls) : "—"),
      el("dt", {}, "Transfer awal"), el("dd", {}, item.qa ? kb(item.qa.initialTransferBytes) : "—"),
      el("dt", {}, "CSS"), el("dd", {}, kb(item.cssBytes ?? 0)),
      el("dt", {}, "Versi"), el("dd", {}, item.version)),
    el("h3", {}, "Berkas"),
    el("ul", {}, el("li", {}, el("a", { href: "../" + item.source, target: "_blank", rel: "noopener" }, "Sumber index.html")),
      el("li", {}, el("a", { href: "../" + item.directory + "/manifest.json", target: "_blank", rel: "noopener" }, "manifest.json")),
      el("li", {}, el("a", { href: "../" + item.directory + "/demo-data.json", target: "_blank", rel: "noopener" }, "demo-data.json"))),
  );
}

function load() {
  const item = state.current;
  if (!item) return;
  const url = "../dist/" + item.directory + "/" + state.doc;
  frame.src = url;
  $("#v-open").href = url;
  device.dataset.frame = state.frame;
  for (const button of viewer.querySelectorAll("[data-frame]")) button.setAttribute("aria-pressed", String(button.dataset.frame === state.frame));
  for (const button of viewer.querySelectorAll("[data-doc]")) button.setAttribute("aria-pressed", String(button.dataset.doc === state.doc));
}

function open(item) {
  state.current = item;
  $("#v-num").textContent = "#" + String(item.number).padStart(2, "0");
  $("#v-name").textContent = item.name;
  $("#v-cat").textContent = item.category;
  renderInfo(item);
  viewer.hidden = false;
  history.replaceState(null, "", "#" + item.slug);
  load();
  renderGrid();
  $("#v-close").focus();
}

function close() {
  viewer.hidden = true;
  frame.removeAttribute("src");
  history.replaceState(null, "", location.pathname);
  grid.querySelector('[data-slug="' + state.current?.slug + '"] .card__hit')?.focus();
}

viewer.addEventListener("click", event => {
  const button = event.target.closest("button");
  if (!button) return;
  if (button.dataset.frame) { state.frame = button.dataset.frame; load(); }
  if (button.dataset.doc) { state.doc = button.dataset.doc; load(); }
});
$("#v-close").addEventListener("click", close);
document.addEventListener("keydown", event => { if (event.key === "Escape" && !viewer.hidden) close(); });
query.addEventListener("input", renderGrid);

fetch("../catalog.json", { cache: "no-store" })
  .then(response => { if (!response.ok) throw new Error("HTTP " + response.status); return response.json(); })
  .then(catalog => {
    state.templates = [...catalog.templates].sort((a, b) => a.number - b.number);
    renderFilters();
    renderGrid();
    const wanted = state.templates.find(item => "#" + item.slug === location.hash);
    if (wanted) open(wanted);
  })
  .catch(error => {
    $("#summary").textContent = "catalog.json tidak terbaca (" + error.message + "). Jalankan: node templates/tools/build.mjs";
  });
