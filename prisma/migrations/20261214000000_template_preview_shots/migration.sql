-- Catalog card images: a mobile screenshot (390x844 CSS px at 2x) of the public demo of a published template version.
-- Written by the preview-shot service (after publish, the worker step "previews" and `npm run previews:generate`),
-- read by the public catalog as previewImageUrl. The object lives in the public template-images bucket under
-- previews/; versions without a row fall back to the admin-chosen thumbnail image.
-- Rollback: DROP TABLE public.template_preview_shots; then delete the previews/ objects in template-images.
CREATE TABLE public.template_preview_shots (
  template_version_id uuid PRIMARY KEY REFERENCES public.template_versions (id) ON DELETE RESTRICT,
  object_key text NOT NULL UNIQUE CHECK (object_key LIKE 'previews/%.webp'),
  width integer NOT NULL CHECK (width > 0),
  height integer NOT NULL CHECK (height > 0),
  checksum text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);

-- Server-only table: no client grants (deny by default), like the other backend tables.
ALTER TABLE public.template_preview_shots ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.template_preview_shots FROM PUBLIC, anon, authenticated;
