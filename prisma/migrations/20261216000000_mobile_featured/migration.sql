-- Mobile Page System PRD v1.0 §5–6: "Template Unggulan" on the mobile homepage, 0–3 templates chosen by admins.
-- Independent of the seven-item featured_collection (The Collection): its rules and triggers are untouched.
-- Saves replace the whole ordered list in one transaction under the state row lock, compare expected revision
-- (optimistic concurrency) and write an audit log (admin API, catalog.mjs updateMobileFeatured).
-- A selected template that later becomes unavailable (archived/removed, no thumbnail, no active bundle) is not
-- deleted here: the public view mobile_featured_catalog omits it and the admin page flags it for removal.
-- Rollback: DROP VIEW public.mobile_featured_catalog; DROP TABLE public.mobile_featured_templates;
--           DROP TABLE public.mobile_featured_state;
CREATE TABLE public.mobile_featured_state (
  singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
  revision bigint NOT NULL DEFAULT 0 CHECK (revision >= 0),
  updated_by uuid REFERENCES public.profiles (id) ON DELETE RESTRICT,
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
INSERT INTO public.mobile_featured_state (singleton) VALUES (true);

CREATE TABLE public.mobile_featured_templates (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  template_id uuid NOT NULL REFERENCES public.templates (id) ON DELETE CASCADE,
  position smallint NOT NULL CHECK (position BETWEEN 1 AND 3),
  updated_by uuid NOT NULL REFERENCES public.profiles (id) ON DELETE RESTRICT,
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CONSTRAINT mobile_featured_templates_template_id_key UNIQUE (template_id),
  CONSTRAINT mobile_featured_templates_position_key UNIQUE (position)
);
CREATE INDEX mobile_featured_templates_updated_by_idx ON public.mobile_featured_templates (updated_by);

-- The state row is permanent: it carries the revision.
CREATE FUNCTION public.guard_mobile_featured_state() RETURNS trigger
LANGUAGE plpgsql SET search_path = ''
AS $fn$
BEGIN
  RAISE EXCEPTION 'The mobile featured state row cannot be deleted' USING ERRCODE = '23514';
END
$fn$;
CREATE TRIGGER guard_mobile_featured_state BEFORE DELETE ON public.mobile_featured_state
  FOR EACH ROW EXECUTE FUNCTION public.guard_mobile_featured_state();
CREATE TRIGGER prevent_truncate BEFORE TRUNCATE ON public.mobile_featured_state
  FOR EACH STATEMENT EXECUTE FUNCTION public.reject_protected_change();
CREATE TRIGGER prevent_truncate BEFORE TRUNCATE ON public.mobile_featured_templates
  FOR EACH STATEMENT EXECUTE FUNCTION public.reject_protected_change();

-- What the public may see: selected templates that are published (current version published), in an active
-- category, with their thumbnail image and at least one active bundle. Anything else is omitted, never padded.
CREATE VIEW public.mobile_featured_catalog WITH (security_barrier = true) AS
  SELECT f.position, c.*
  FROM public.mobile_featured_templates f
  JOIN public.published_catalog c ON c.id = f.template_id
  JOIN public.categories cat ON cat.slug = c.category_slug AND cat.is_active
  JOIN public.template_versions v ON v.id = c.version_id
  WHERE EXISTS (
      SELECT 1 FROM public.template_images i
      WHERE i.template_version_id = v.id AND i.slot = v.thumbnail_slot AND i.bucket = 'template-images'
    )
    AND EXISTS (
      SELECT 1 FROM public.template_bundles tb JOIN public.bundles b ON b.id = tb.bundle_id
      WHERE tb.template_id = c.id AND tb.is_active AND b.is_active
    );

-- Server-only tables and view: no client grants (deny by default), like the other backend tables.
ALTER TABLE public.mobile_featured_state ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.mobile_featured_templates ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.mobile_featured_state, public.mobile_featured_templates, public.mobile_featured_catalog
  FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.guard_mobile_featured_state() FROM PUBLIC, anon, authenticated;
