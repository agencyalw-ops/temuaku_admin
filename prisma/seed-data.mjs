import { templateArtwork } from "../src/lib/admin/template-artwork.js";

const categoryNames = ["Modern", "Classic", "Botanical", "Minimalist", "Traditional"];
const sectionFixtures = [
  ["cover", "Sampul", "COVER", true],
  ["couple", "Mempelai", "COUPLE", true],
  ["event", "Acara", "EVENT", true],
  ["location", "Lokasi", "LOCATION", true],
  ["closing", "Penutup", "CLOSING", false],
];

export async function seedDatabase(db, { basic, demoActorId } = {}) {
  await db.query("BEGIN");
  try {
    for (const [order, name] of categoryNames.entries()) {
      await db.query(
        "INSERT INTO public.categories (name, slug, sort_order) VALUES ($1, $2, $3) ON CONFLICT (slug) DO NOTHING",
        [name, name.toLowerCase(), order],
      );
    }
    if (basic) {
      await db.query(
        `INSERT INTO public.bundles (name, slug, description, price, duration_days,
           activation_window_days, max_photos, max_music_size, features)
         VALUES ('Basic', 'basic', 'Undangan digital Basic', $1, 7, $2, 4, $3, '{}')
         ON CONFLICT (slug) DO NOTHING`,
        [basic.price, basic.activationWindow, basic.maxMusicSize],
      );
    }

    if (demoActorId) await seedDemo(db, demoActorId, Boolean(basic));
    await db.query("COMMIT");
  } catch (error) {
    await db.query("ROLLBACK");
    throw error;
  }
}

async function seedDemo(db, actorId, assignBasic) {
  await db.query("SELECT public.require_database_admin($1)", [actorId]);
  await db.query("SELECT 1 FROM public.featured_collection_state WHERE singleton FOR UPDATE");
  const { rows: [featured] } = await db.query(
    `SELECT EXISTS (
       SELECT 1 FROM public.featured_collection f
       JOIN public.templates t ON t.id = f.template_id
       WHERE left(t.slug, 5) <> 'demo-'
     ) AS contains_real_templates`,
  );
  if (featured.contains_real_templates) {
    throw new Error("Project sudah memiliki koleksi non-demo. Gunakan database development terpisah.");
  }

  const templateIds = [];
  for (const artwork of templateArtwork) {
    const published = await seedDemoTemplate(db, actorId, artwork);
    templateIds.push(published.templateId);
    if (assignBasic) {
      await db.query(
        `INSERT INTO public.template_bundles (template_id, bundle_id)
         SELECT $1, id FROM public.bundles WHERE slug = 'basic'
         ON CONFLICT (template_id, bundle_id) DO NOTHING`,
        [published.templateId],
      );
    }
  }
  await db.query("SELECT public.replace_featured_collection($1::uuid[], $2)", [templateIds, actorId]);

  const draft = { slug: "draft-contoh", name: "Draft Contoh", category: "Modern", description: "Data uji untuk urutan section." };
  await seedDemoTemplate(db, actorId, draft, { publish: false });
}

async function seedDemoTemplate(db, actorId, artwork, { publish = true } = {}) {
  const slug = "demo-" + artwork.slug;
  const { rows: [existing] } = await db.query(
    "SELECT id AS template_id, status FROM public.templates WHERE slug = $1",
    [slug],
  );
  if (existing) {
    if (existing.status !== (publish ? "PUBLISHED" : "DRAFT")) {
      throw new Error("Status template demo berubah. Seed tidak menimpa perubahan pada " + slug + ".");
    }
    return { templateId: existing.template_id };
  }

  const { rows: [record] } = await db.query(
    `SELECT result.* FROM public.categories c
     CROSS JOIN LATERAL public.create_template_draft($1, c.id, $3, $4, $5) result
     WHERE c.slug = $2`,
    [actorId, artwork.category.toLowerCase(), artwork.name, slug, artwork.description],
  );
  if (!record) throw new Error("Kategori template demo belum tersedia.");
  const { template_id: templateId, version_id: versionId } = record;
  const demoPrefix = "demo/" + templateId + "/1";

  for (const [index, [key, name, type, required]] of sectionFixtures.entries()) {
    await db.query(
      `INSERT INTO public.template_sections
       (template_version_id, section_key, name, section_type, html_key, sort_order, is_required)
       VALUES ($1, $2, $3, $4, $5, $6, $7)`,
      [versionId, key, name, type, demoPrefix + "/sections/" + key + ".html", index + 1, required],
    );
  }

  if (publish) {
    await db.query(
      `INSERT INTO public.template_images
       (template_version_id, slot, name, bucket, object_key, mime_type, file_size, width, height, checksum)
       VALUES ($1, 1, 'Thumbnail demo', 'template-images', $2, 'image/webp', 1024, 600, 800, 'demo')`,
      [versionId, demoPrefix + "/image-01.webp"],
    );
    await db.query(
      `UPDATE public.template_versions SET css_key = $2, manifest_key = $3, manifest = $4,
       thumbnail_slot = 1, checksum = 'demo', status = 'VALIDATING' WHERE id = $1`,
      [versionId, demoPrefix + "/style.css", demoPrefix + "/manifest.json", JSON.stringify({ demo: true, schemaVersion: 2 })],
    );
    await db.query("UPDATE public.template_versions SET status = 'READY' WHERE id = $1", [versionId]);
    await db.query("UPDATE public.template_versions SET status = 'PUBLISHED', published_at = now() WHERE id = $1", [versionId]);
    await db.query(
      `UPDATE public.templates SET current_version_id = $2, status = 'PUBLISHED', published_at = now()
       WHERE id = $1`,
      [templateId, versionId],
    );
  }
  return { templateId };
}
