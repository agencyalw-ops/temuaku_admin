-- Advanced Web Performance PRD v2.0 §4/§11.2: catalog cards are 140–250 CSS px wide, the preview shot is 780 px.
-- Each shot gets a 480 px WebP variant (previews/<version>-<checksum>-w480.webp) for phones; the catalog sends both
-- as srcset. New shots store the variant at capture; existing shots are filled by the worker step "previews".
-- Additive and nullable: a shot without a variant keeps serving the full image.
-- Rollback: ALTER TABLE public.template_preview_shots DROP COLUMN small_key, DROP COLUMN small_width;
--           then delete the previews/*-w480.webp objects in template-images.
ALTER TABLE public.template_preview_shots
  ADD COLUMN small_key text UNIQUE CHECK (small_key LIKE 'previews/%.webp'),
  ADD COLUMN small_width integer CHECK (small_width > 0),
  ADD CONSTRAINT template_preview_shots_small_check CHECK ((small_key IS NULL) = (small_width IS NULL));
