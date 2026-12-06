// "Template dasar": a complete single-file wedding invitation that passes the one-file HTML import as is. Admins copy
// or download it from the import step, edit text, colours and layout, and import it back. Every placeholder below is
// one the importer understands; the comment block at the top of the file explains them (comments are dropped on import).
export const starterTemplateFilename = "template-dasar.html";

const designImage = (label, width, height, fill) => "data:image/svg+xml," + encodeURIComponent(
  "<svg xmlns='http://www.w3.org/2000/svg' width='" + width + "' height='" + height + "'><rect width='100%' height='100%' fill='" + fill +
  "'/><text x='50%' y='50%' font-family='Georgia,serif' font-size='" + Math.round(width / 22) + "' fill='#6b5f4b' text-anchor='middle' " +
  "dominant-baseline='middle'>" + label + "</text></svg>");

export const starterTemplateHtml = `<!doctype html>
<html lang="id">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Template Dasar Temuaku</title>
<!--
  TEMPLATE DASAR TEMUAKU — satu file HTML, siap diimpor di Admin › Template › Impor dari 1 file HTML.

  ATURAN SINGKAT
  1. Setiap <section data-section="nama"> menjadi satu section (maksimal 12). Nama: huruf kecil, angka, tanda minus.
  2. Teks isian pembeli ditulis {{nama_field}} (huruf kecil, angka, garis bawah). Jenisnya ditebak dari nama:
       mengandung date / tanggal / waktu        -> tanggal + jam   (contoh {{event_date}}, {{reception_date}})
       mengandung location / lokasi / alamat    -> lokasi + Maps   (contoh {{event_location}})
       berakhiran _text atau mengandung story / cerita / kisah / pesan -> teks panjang (contoh {{love_story}}, {{quote_text}})
       lainnya                                   -> teks pendek     (contoh {{groom_name}})
     {{event_date_iso}} khusus untuk atribut datetime pada <time>.
  3. Gambar desain (maks. 3, diunggah admin di tahap Gambar): <img> biasa; src di file ini hanya kotak contoh.
     Foto dari pembeli: <img src="{{groom_photo}}" alt="...">.
  4. Tautan Google Maps: <a href="{{maps_url}}">, diisi dari {{event_location}}.
  5. Komponen (diaktifkan oleh sistem, tanpa JavaScript sendiri):
       data-component="opening"       + <button data-action="open-invitation">  -> tombol Buka Undangan
       data-component="countdown"     -> hitung mundur ke {{event_date}} (pasang pada span/div/time, bukan p)
       data-component="gallery"       -> galeri foto pembeli (field gallery_photos)
       data-component="music_player"  + <button data-action="toggle-music">     -> musik latar (field music)
       data-component="animations"    -> animasi muncul perlahan
  6. Tidak didukung (akan dihapus otomatis): <script>, <iframe>, <svg>, <form>/<input>, <video>, tautan ke situs lain,
     gambar lewat CSS (background-image/url()), @import dan font dari Google Fonts. Font khusus diunggah sebagai WOFF2
     di tahap Konfigurasi.
  7. Bila perlu, ubah jenis field (mis. text -> textarea) atau label di Manifest JSON tahap Konfigurasi.
-->
<style>
  :root {
    --paper: #fbf7f0;
    --paper-deep: #f1e8da;
    --ink: #3d3a33;
    --muted: #7a7163;
    --accent: #8a6d3b;
    --sage: #66775a;
    --line: #e2d6c2;
    --heading: "Georgia", "Times New Roman", serif;
    --body: "Segoe UI", "Helvetica Neue", Arial, sans-serif;
  }
  * { box-sizing: border-box; }
  /* Foto pembeli yang belum diunggah disembunyikan sistem dengan atribut hidden: jangan ditimpa display lain. */
  [hidden] { display: none !important; }
  body { margin: 0; background: var(--paper-deep); color: var(--ink); font-family: var(--body); line-height: 1.65; }
  .undangan { max-width: 480px; margin: 0 auto; background: var(--paper); }
  section { padding: 64px 28px; text-align: center; border-bottom: 1px solid var(--line); }
  h1, h2, h3 { font-family: var(--heading); font-weight: 400; margin: 0; color: var(--ink); }
  h1 { font-size: 2.6rem; line-height: 1.15; }
  h2 { font-size: 1.9rem; margin-bottom: 18px; }
  h3 { font-size: 1.4rem; }
  p { margin: 0 0 12px; }
  .label { display: block; margin-bottom: 10px; font-size: .78rem; letter-spacing: .22em; text-transform: uppercase; color: var(--muted); }
  .ornamen { width: 72px; height: 1px; margin: 22px auto; border: 0; background: var(--accent); }
  .tombol { display: inline-block; margin-top: 18px; padding: 12px 26px; border: 1px solid var(--accent); border-radius: 999px;
    background: var(--accent); color: #fff; font: 600 .95rem var(--body); text-decoration: none; cursor: pointer; }
  .tombol--garis { background: transparent; color: var(--accent); }

  /* Cover */
  .cover { position: relative; padding-top: 48px; }
  .cover__foto { display: block; width: 100%; aspect-ratio: 4 / 5; object-fit: cover; border-radius: 200px 200px 16px 16px; }
  .cover__isi { margin-top: 28px; }
  .cover__tamu { margin-top: 18px; color: var(--muted); font-size: .95rem; }

  /* Ayat */
  .ayat blockquote { margin: 0; font-family: var(--heading); font-size: 1.1rem; font-style: italic; color: var(--muted); }
  .ayat small { display: block; margin-top: 12px; color: var(--accent); }

  /* Mempelai */
  .mempelai__orang { margin: 28px 0; }
  .mempelai__foto { display: block; width: 180px; height: 180px; margin: 0 auto 16px; border-radius: 50%; object-fit: cover;
    background: var(--paper-deep); border: 4px solid #fff; box-shadow: 0 6px 18px #3d3a331f; }
  .mempelai__orangtua { color: var(--muted); font-size: .92rem; }
  .mempelai__dan { font-family: var(--heading); font-size: 2.4rem; color: var(--accent); }

  /* Hitung mundur */
  .hitung { background: var(--sage); color: #fff; }
  .hitung h2, .hitung .label { color: #fff; }
  .hitung__angka { font-family: var(--heading); font-size: 1.35rem; }

  /* Acara */
  .acara__kartu { margin: 18px 0; padding: 26px 20px; border: 1px solid var(--line); border-radius: 18px; background: #fff; }
  .acara__kartu h3 { margin-bottom: 10px; color: var(--accent); }

  /* Galeri: sistem menambahkan grid foto di dalam elemen data-component="gallery". */
  .galeri [data-component="gallery"] img { width: 100%; aspect-ratio: 1; object-fit: cover; border-radius: 12px; }

  /* Cerita */
  .cerita p { white-space: pre-line; text-align: left; }

  /* Amplop digital */
  .amplop__kartu { margin-top: 12px; padding: 22px; border-radius: 18px; background: var(--paper-deep); }
  .amplop__rekening { font-family: var(--heading); font-size: 1.4rem; letter-spacing: .06em; }

  /* Penutup */
  .penutup__foto { display: block; width: 100%; aspect-ratio: 3 / 2; object-fit: cover; border-radius: 16px; margin-bottom: 26px; }

  /* Musik: tombol melayang, hanya tampil bila pembeli mengunggah musik. */
  .musik { position: fixed; right: 18px; bottom: 18px; z-index: 10; }
  .musik button { width: 48px; height: 48px; border: 0; border-radius: 50%; background: var(--accent); color: #fff; font-size: 1.2rem; cursor: pointer;
    box-shadow: 0 6px 16px #3d3a3340; }
  .musik audio { display: none; }
  .musik:not(:has(audio)) { display: none; }

  @media (min-width: 720px) {
    section { padding: 80px 48px; }
  }
</style>
</head>
<body>
<div class="undangan">

  <section data-section="cover" class="cover">
    <div data-component="opening">
      <img class="cover__foto" src="${designImage("Foto cover", 800, 1000, "#d9cfbf")}" alt="Foto cover" width="800" height="1000">
      <div class="cover__isi">
        <span class="label">Undangan Pernikahan</span>
        <h1>{{mempelai}}</h1>
        <p><time datetime="{{event_date_iso}}">{{event_date}}</time></p>
        <p class="cover__tamu">Kami mengundang Anda untuk hadir di hari bahagia kami.</p>
        <button class="tombol" data-action="open-invitation">Buka Undangan</button>
      </div>
    </div>
    <div class="musik" data-component="music_player">
      <button data-action="toggle-music" aria-label="Putar atau jeda musik">♪</button>
    </div>
  </section>

  <section data-section="ayat" class="ayat">
    <div data-component="animations">
      <blockquote>{{quote_text}}</blockquote>
      <small>{{quote_source}}</small>
    </div>
  </section>

  <section data-section="mempelai" class="mempelai">
    <span class="label">Mempelai</span>
    <h2>Bismillah, kami yang berbahagia</h2>
    <div class="mempelai__orang" data-component="animations">
      <img class="mempelai__foto" src="{{groom_photo}}" alt="Foto mempelai pria" width="180" height="180">
      <h3>{{groom_name}}</h3>
      <p class="mempelai__orangtua">{{groom_parents}}</p>
    </div>
    <p class="mempelai__dan">&amp;</p>
    <div class="mempelai__orang" data-component="animations">
      <img class="mempelai__foto" src="{{bride_photo}}" alt="Foto mempelai wanita" width="180" height="180">
      <h3>{{bride_name}}</h3>
      <p class="mempelai__orangtua">{{bride_parents}}</p>
    </div>
  </section>

  <section data-section="hitung-mundur" class="hitung">
    <span class="label">Menuju hari bahagia</span>
    <h2>Hitung Mundur</h2>
    <p class="hitung__angka"><span data-component="countdown">{{event_date}}</span></p>
  </section>

  <section data-section="acara" class="acara">
    <span class="label">Waktu &amp; tempat</span>
    <h2>Rangkaian Acara</h2>
    <div class="acara__kartu" data-component="animations">
      <h3>Akad Nikah</h3>
      <p><time datetime="{{event_date_iso}}">{{event_date}}</time></p>
      <p>{{event_location}}</p>
    </div>
    <div class="acara__kartu" data-component="animations">
      <h3>Resepsi</h3>
      <p>{{reception_date}}</p>
      <p>{{reception_location}}</p>
    </div>
    <a class="tombol" href="{{maps_url}}">Buka Google Maps</a>
  </section>

  <section data-section="galeri" class="galeri">
    <span class="label">Momen kami</span>
    <h2>Galeri</h2>
    <div data-component="gallery"></div>
  </section>

  <section data-section="cerita" class="cerita">
    <span class="label">Perjalanan kami</span>
    <h2>Cerita Cinta</h2>
    <p>{{love_story}}</p>
  </section>

  <section data-section="amplop" class="amplop">
    <span class="label">Tanda kasih</span>
    <h2>Amplop Digital</h2>
    <p>Doa restu Anda adalah hadiah terindah. Bila ingin memberi tanda kasih, dapat melalui:</p>
    <div class="amplop__kartu">
      <p><strong>{{bank_name}}</strong></p>
      <p class="amplop__rekening">{{account_number}}</p>
      <p>a.n. {{account_holder}}</p>
    </div>
  </section>

  <section data-section="penutup" class="penutup">
    <img class="penutup__foto" src="${designImage("Foto penutup", 900, 600, "#e4dccd")}" alt="Foto penutup" width="900" height="600">
    <h2>Terima Kasih</h2>
    <p>Merupakan suatu kehormatan dan kebahagiaan bagi kami apabila Bapak/Ibu/Saudara/i berkenan hadir dan memberikan doa restu.</p>
    <hr class="ornamen">
    <h3>{{mempelai}}</h3>
  </section>

</div>
</body>
</html>
`;
