BEGIN;

ALTER TABLE public.template_versions
  ADD COLUMN css_checksum text,
  ADD COLUMN manifest_checksum text,
  ADD CONSTRAINT template_versions_css_checksum_check CHECK (css_checksum ~ '^[0-9a-f]{64}$'),
  ADD CONSTRAINT template_versions_manifest_checksum_check CHECK (manifest_checksum ~ '^[0-9a-f]{64}$');

COMMIT;
