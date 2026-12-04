BEGIN;

-- Server-side scratch state for the template wizard (PRD 07: persist draft and restore after refresh).
-- Kept outside template_versions so saving it never changes the version revision used for publication.
CREATE TABLE public.template_version_editor_states (
  template_version_id uuid PRIMARY KEY REFERENCES public.template_versions(id) ON DELETE CASCADE,
  thumbnail_slot smallint CHECK (thumbnail_slot BETWEEN 1 AND 3),
  manifest_text text CHECK (manifest_text IS NULL OR octet_length(manifest_text) <= 262144),
  updated_by uuid NOT NULL,
  updated_at timestamptz(6) NOT NULL DEFAULT clock_timestamp()
);

ALTER TABLE public.template_version_editor_states ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.template_version_editor_states FROM PUBLIC, anon, authenticated;

COMMIT;
