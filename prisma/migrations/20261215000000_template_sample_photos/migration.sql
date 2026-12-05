-- Sample photos: an admin may upload an example photo for a customer photo field (e.g. {{groom_photo}}). It is shown
-- only in the admin preview, the public demo and the catalog card screenshot; invitations always use the customer's
-- own upload. Stored as template_assets rows (WebP in the public template-images bucket, key
-- {template_id}/{version}/samples/{field}.webp), so they share the version immutability triggers, cloning and cleanup.
ALTER TABLE public.template_assets DROP CONSTRAINT template_assets_metadata_check;
ALTER TABLE public.template_assets ADD CONSTRAINT template_assets_metadata_check CHECK (
  file_size > 0 AND (
    (asset_type = 'FONT' AND mime_type = 'font/woff2' AND bucket = 'template-files')
    OR (asset_type = 'SAMPLE_PHOTO' AND mime_type = 'image/webp' AND bucket = 'template-images'
        AND object_key ~ '/samples/[a-z][a-z0-9_]{0,79}\.webp$')
  )
);
