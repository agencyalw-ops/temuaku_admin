import assert from "node:assert/strict";
import { test } from "node:test";
import { importTemplateHtml } from "../src/lib/server/templates/import.mjs";
import { validateCss, validateHtml } from "../src/lib/server/storage/verify.mjs";
import { parseManifest, previewContext } from "../src/lib/server/templates/engine/manifest.mjs";
import { renderDocument } from "../src/lib/server/templates/engine/render.mjs";
import { starterTemplateHtml } from "../src/lib/admin/starter-template.mjs";

function valid(html, options) {
  const result = importTemplateHtml(html, options);
  assert.equal(result.valid, true, result.issues.join("; "));
  for (const section of result.sections) validateHtml(section.html);
  validateCss(result.css);
  return result;
}

test("a file that follows the standard is split, kept, and only lightly adjusted", () => {
  const result = valid(`<style>.senja-section{padding:2rem}</style>
    <section data-section="cover" class="senja-section"><img src="{{image_1}}" alt="Sampul"><h1>{{groom_name}} &amp; {{bride_name}}</h1></section>
    <section data-section="gallery" class="senja-section"><h2>Momen</h2><div data-component="gallery"></div></section>
    <section data-section="closing" class="senja-section"><div data-component="music_player"></div>
      <div data-component="countdown"></div><a class="senja-button" href="{{maps_url}}" target="_blank" rel="noopener noreferrer">Peta</a></section>`);
  assert.deepEqual(result.sections.map(row => [row.key, row.type]), [["cover", "COVER"], ["gallery", "GALLERY"], ["closing", "CLOSING"]]);
  assert.equal(result.sections[1].name, "Momen");
  assert.deepEqual(result.images, [{ slot: 1, source: null, alt: "Sampul", uses: 1, existing: true, label: "Sampul", section: "cover" }]);
  assert.deepEqual(result.components, ["countdown", "gallery", "music_player", "google_maps"]);
  assert.deepEqual(result.fields.map(row => [row.key, row.type]),
    [["groom_name", "text"], ["bride_name", "text"], ["event_location", "location"], ["event_date", "datetime"],
      ["gallery_photos", "images"], ["music", "audio"]]);
  assert.equal(result.css, ".senja-section{padding:2rem}");
  assert.deepEqual(result.changes, ["Atribut tidak didukung dihapus: target, rel."]);
});

test("images without a URL are mapped to free slots; reused sources share one slot", () => {
  const result = valid(`<section><img src="{{image_2}}" alt="a"><img alt="b"><img src="hero.jpg" alt="c"><img src="hero.jpg">
    <img src="{{bride_photo}}" alt="Foto"></section>`);
  assert.deepEqual(result.images.map(row => [row.slot, row.source, row.uses, row.existing]),
    [[1, null, 1, false], [2, null, 1, true], [3, "hero.jpg", 2, false]]);
  assert.match(result.sections[0].html, /<img alt="b" src="\{\{image_1\}\}">/);
  assert.deepEqual(result.fields, [{ key: "bride_photo", type: "image", label: "Foto mempelai wanita", required: false }]);
  const crowded = importTemplateHtml("<section>" + "abcd".split("").map(name => `<img src="${name}.png">`).join("") + "</section>");
  assert.equal(crowded.valid, false);
});

test("a body without section markers stays one section, wrappers included", () => {
  const result = valid(`<!doctype html><html><head><title>Satu</title></head><body><div class="wrap"><h1>Halo</h1><p>Isi</p></div></body></html>`);
  assert.equal(result.title, "Satu");
  assert.equal(result.sections.length, 1);
  assert.match(result.sections[0].html, /^<div class="wrap" data-section="section-1">/);
  assert.ok(result.changes.some(text => text.includes("CSS")));
});

test("stray blocks outside sections become their own sections and keys are unique", () => {
  const result = valid(`<nav><a href="#cover">Atas</a></nav><main class="wrapper"><section id="cover">A</section><section id="cover">B</section></main>
    <footer>Terima kasih</footer>`);
  assert.deepEqual(result.sections.map(row => row.key), ["nav", "cover", "cover-2", "footer"]);
  assert.ok(result.changes.some(text => text.includes("<main.wrapper>")));
  const limited = importTemplateHtml("<section>a</section><section>b</section><section>c</section>", { maxSections: 2 });
  assert.equal(limited.valid, false);
  assert.match(limited.issues[0], /melebihi batas 2/);
});

test("unsafe or unsupported content is removed before it can reach Storage", () => {
  const result = valid(`<style>@import url(https://evil.example/x.css); .a{color:red;background-image:url(https://evil.example/x.png)}
    @font-face{font-family:x;src:url(https://evil.example/x.woff2)} @font-face{font-family:y;src:url(assets/lora.woff2)} .b{color:}</style>
    <section onclick="steal()"><a href="javascript:alert(1)">x</a><a href="https://wa.me/62">RSVP</a><iframe src="https://evil.example"></iframe>
    <svg onload="alert(1)"></svg><form action="/x"><input name="p"><label>Nama</label></form><img src="data:image/png;base64,AAAA" srcset="x 2x">
    <p style="color:blue;background:url(https://evil.example/y.png)">teks</p><script>alert(1)</script><!-- catatan --></section>`);
  const html = result.sections[0].html;
  assert.doesNotMatch(html, /onclick|javascript:|wa\.me|iframe|svg|form|input|script|srcset|data:|catatan|evil/);
  assert.match(html, /<a href="#">x<\/a>/);
  assert.match(html, /Nama/);
  assert.match(html, /class="tpl-inline-1"/);
  assert.doesNotMatch(result.css, /evil|@import/);
  assert.match(result.css, /src:url\(assets\/lora\.woff2\)/);
  assert.match(result.css, /\.tpl-inline-1\{color:blue!important\}/);
});

test("problems that cannot be fixed safely are reported instead of guessed", () => {
  const cases = {
    unknownComponent: [`<section><div data-component="slider"></div></section>`, /slider/],
    componentTag: [`<section><p data-component="gallery"></p></section>`, /<p>/],
    badPlaceholder: [`<section>{{Nama Pria}}</section>`, /tidak valid/],
    mapsInText: [`<section>{{maps_url}}</section>`, /href/],
    placeholderInClass: [`<section class="{{theme}}">x</section>`, /atribut class/],
    // A <style> element always ends at the first </style>; a style attribute can still carry it into the CSS.
    closingStyle: [`<section style="--x:&quot;&lt;/style&gt;&quot;">x</section>`, /<\/style>/],
    empty: [`<html><body>   </body></html>`, /tidak memiliki konten/],
    nothing: [``, /kosong/],
  };
  for (const [name, [html, pattern]] of Object.entries(cases)) {
    const result = importTemplateHtml(html);
    assert.equal(result.valid, false, name);
    assert.match(result.issues.join("\n"), pattern, name);
  }
});

test("wrappers that scope the CSS stay around every section, ids become classes", () => {
  const result = valid(`<!doctype html><html><head><style>
    .raras{max-width:760px} .raras section{padding:76px 24px} #app .cover{color:red} main.raras > section{margin:0}
    </style></head><body class="theme"><div id="app"><main class="raras" lang="id"><section class="cover" data-section="cover"><h1>A</h1></section>
    <section class="closing" data-section="closing"><p>B</p></section></main></div><footer>Akhir</footer></body></html>`);
  assert.deepEqual(result.sections.map(row => row.key), ["cover", "closing", "footer"]);
  assert.equal(result.sections[0].html,
    `<div class="theme"><div class="tpl-root-app"><main class="raras" lang="id"><section class="cover" data-section="cover"><h1>A</h1></section></main></div></div>`);
  assert.match(result.sections[1].html, /^<div class="theme"><div class="tpl-root-app"><main class="raras" lang="id"><section class="closing"/);
  // Content outside the inner wrappers keeps only the wrappers it was really inside.
  assert.match(result.sections[2].html, /^<div class="theme"><footer data-section="footer">Akhir<\/footer><\/div>$/);
  assert.match(result.css, /\.tpl-root-app \.cover\{color:red\}/);
  assert.doesNotMatch(result.css, /#app/);
  assert.match(result.css, /\.raras section\{padding:76px 24px\}/);
  assert.ok(result.changes.some(text => text.includes("dipertahankan") && text.includes("<main.raras>")));
  // A plain <body> adds no wrapper.
  assert.equal(valid(`<body><section data-section="a"><p>x</p></section></body>`).sections[0].html, `<section data-section="a"><p>x</p></section>`);
});

test("image inputs are named after their section; customer photos after their alt text", () => {
  const result = valid(`<section data-section="cover"><img src="cover.jpg" alt=""><h1>{{groom_name}}</h1></section>
    <section data-section="couple"><img src="{{groom_photo}}" alt="Mempelai pria"><img src="{{best_man_photo}}" alt="Pendamping pria"></section>
    <section data-section="gallery"><img src="art.jpg" alt=""><img src="art2.jpg" alt=""></section>`);
  assert.deepEqual(result.images.map(row => [row.slot, row.label, row.section]),
    [[1, "Foto cover", "cover"], [2, "Foto galeri", "gallery"], [3, "Foto galeri 2", "gallery"]]);
  assert.deepEqual(result.fields.filter(field => field.type === "image").map(field => [field.key, field.label, field.required]),
    [["groom_photo", "Foto mempelai pria", false], ["best_man_photo", "Foto pendamping pria", false]]);
});

test("the starter template (Template dasar) imports without issues and renders with sample values", () => {
  const result = valid(starterTemplateHtml);
  assert.equal(result.title, "Template Dasar Temuaku");
  assert.deepEqual(result.sections.map(row => [row.key, row.type]), [["cover", "COVER"], ["ayat", "CUSTOM"], ["mempelai", "COUPLE"],
    ["hitung-mundur", "COUNTDOWN"], ["acara", "EVENT"], ["galeri", "GALLERY"], ["cerita", "STORY"], ["amplop", "CUSTOM"], ["penutup", "CLOSING"]]);
  assert.deepEqual(result.images.map(row => [row.slot, row.label, row.section]), [[1, "Foto cover", "cover"], [2, "Foto penutup", "penutup"]]);
  assert.deepEqual(result.components, ["opening", "countdown", "gallery", "music_player", "google_maps", "animations"]);
  assert.deepEqual(Object.fromEntries(result.fields.map(row => [row.key, row.type])), {
    mempelai: "text", event_date: "datetime", quote_text: "textarea", quote_source: "text", groom_name: "text", groom_parents: "text",
    bride_name: "text", bride_parents: "text", event_location: "location", reception_date: "datetime", reception_location: "location",
    love_story: "textarea", bank_name: "text", account_number: "text", account_holder: "text", groom_photo: "image", bride_photo: "image",
    gallery_photos: "images", music: "audio",
  });
  assert.equal(result.changes.some(text => /dihapus|diganti/.test(text)), false, result.changes.join("; "));

  const manifest = parseManifest({
    schemaVersion: 2, name: result.title, stylesheet: "style.css", components: result.components, fields: result.fields,
    images: { maxSlots: 3, thumbnailSlot: 1, slots: result.images.map(({ slot, label }) => ({ slot, key: "image_" + slot, filename: "image-0" + slot + ".webp", label })) },
    sections: result.sections.map((row, index) => ({ key: row.key, file: "sections/" + row.key + ".html", order: index + 1, required: false, enabled: true })),
  });
  const origin = "https://storage.test";
  const imageUrls = new Map([["image_1", origin + "/1.webp"], ["image_2", origin + "/2.webp"]]);
  const information = { manifest, css: result.css, imageUrls, sections: result.sections.map(row => ({ ...row, enabled: true })) };
  const { html } = renderDocument(information, { context: previewContext(information), origin, mode: "preview" });
  assert.match(html, /Aditya &amp; Anindya/);
  assert.match(html, /Putra pertama dari Bapak Hartono Wibisono/);
  assert.match(html, /data-countdown-target="2027-01-15T03:00:00.000Z"/);
  assert.match(html, /href="https:\/\/www.google.com\/maps\/search\/\?api=1&amp;query=Gedung\+Kirana%2C\+Jakarta\+Selatan"/);
  assert.match(html, /class="cover__foto"[^>]*src="https:\/\/storage.test\/1.webp"/);
  assert.doesNotMatch(html, /\{\{/);
});
