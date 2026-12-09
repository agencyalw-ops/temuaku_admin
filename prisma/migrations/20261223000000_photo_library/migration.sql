-- Photo library ("Foto Dasar"): shared folders of base photos for templates. Until now every template version stored
-- its own copy of the couple photo for design image slots 1–3 and for the sample photos of groom_photo/bride_photo
-- (one photo copied up to four times per version). A template now picks one folder; a folder photo replaces the
-- version's own copy for the same role in previews, the demo, the catalog card and invitations that keep the default.
--
-- Objects are content-addressed in the public template-images bucket (photo-library/<sha256 prefix>.webp), so the
-- same photo used for several roles or folders is stored once. Changing a folder photo updates every template that
-- uses the folder, published ones included (owner decision 2026-12-09).
--
-- Rollback (only while no version relies on a folder for a design slot):
--   ALTER TABLE public.templates DROP COLUMN photo_folder_id;
--   DROP FUNCTION public.version_thumbnail_key(uuid);
--   DROP TRIGGER lock_image_version ON public.template_images; DROP TRIGGER lock_asset_version ON public.template_assets;
--   CREATE TRIGGER lock_image_version ... / lock_asset_version ... EXECUTE FUNCTION public.lock_editable_version();
--   DROP FUNCTION public.lock_photo_version();
--   ALTER TABLE public.template_versions ADD CONSTRAINT template_versions_id_thumbnail_slot_fkey ... (as in 20261204);
--   DROP TABLE public.photo_folder_items; DROP TABLE public.photo_folders;
--   then delete the photo-library/ objects in template-images.

CREATE TABLE public.photo_folders (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL CHECK (name = btrim(name) AND char_length(name) BETWEEN 1 AND 80),
  created_by uuid NOT NULL REFERENCES public.profiles (id) ON DELETE RESTRICT,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE UNIQUE INDEX photo_folders_name_key ON public.photo_folders (lower(name));

CREATE TABLE public.photo_folder_items (
  folder_id uuid NOT NULL REFERENCES public.photo_folders (id) ON DELETE RESTRICT,
  role text NOT NULL CHECK (role IN ('groom_photo', 'bride_photo', 'image_1', 'image_2', 'image_3')),
  bucket text NOT NULL CHECK (bucket = 'template-images'),
  object_key text NOT NULL CHECK (object_key ~ '^photo-library/[0-9a-f]{32}\.webp$'),
  mime_type text NOT NULL CHECK (mime_type = 'image/webp'),
  file_size bigint NOT NULL CHECK (file_size > 0),
  width integer NOT NULL CHECK (width > 0),
  height integer NOT NULL CHECK (height > 0),
  checksum text NOT NULL CHECK (checksum ~ '^[0-9a-f]{64}$'),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (folder_id, role),
  -- The key is derived from the checksum: one object per distinct photo.
  CHECK (object_key = 'photo-library/' || left(checksum, 32) || '.webp')
);
CREATE INDEX photo_folder_items_object_idx ON public.photo_folder_items (object_key);

ALTER TABLE public.templates ADD COLUMN photo_folder_id uuid REFERENCES public.photo_folders (id) ON DELETE RESTRICT;
CREATE INDEX templates_photo_folder_idx ON public.templates (photo_folder_id) WHERE photo_folder_id IS NOT NULL;

-- Server-only tables: no client grants (deny by default), like the other backend tables.
ALTER TABLE public.photo_folders ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.photo_folder_items ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.photo_folders, public.photo_folder_items FROM PUBLIC, anon, authenticated;

-- The thumbnail may now come from the folder (role image_<thumbnail_slot>), so it no longer needs a template_images
-- row. The application checks that the thumbnail slot has an image (own or folder) before a version becomes READY.
ALTER TABLE public.template_versions DROP CONSTRAINT template_versions_id_thumbnail_slot_fkey;

-- Published template content stays immutable, with one exception: a published version's own copy of a photo may be
-- deleted when its template's photo folder provides that role (template_images slot N -> image_N, SAMPLE_PHOTO
-- samples/<field>.webp -> <field>). Everything else keeps the rules of lock_editable_version.
DROP TRIGGER lock_image_version ON public.template_images;
DROP TRIGGER lock_asset_version ON public.template_assets;

CREATE FUNCTION public.lock_photo_version() RETURNS trigger
LANGUAGE plpgsql SET search_path = ''
AS $fn$
DECLARE
  covered boolean := false;
  version_ids uuid[];
  parent_status public."VersionStatus";
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF TG_TABLE_NAME = 'template_images' THEN
      SELECT EXISTS (
        SELECT 1 FROM public.template_versions v
        JOIN public.templates t ON t.id = v.template_id
        JOIN public.photo_folder_items p ON p.folder_id = t.photo_folder_id
          AND p.role = 'image_' || (to_jsonb(OLD) ->> 'slot')
        WHERE v.id = OLD.template_version_id
      ) INTO covered;
    ELSIF to_jsonb(OLD) ->> 'asset_type' = 'SAMPLE_PHOTO' THEN
      SELECT EXISTS (
        SELECT 1 FROM public.template_versions v
        JOIN public.templates t ON t.id = v.template_id
        JOIN public.photo_folder_items p ON p.folder_id = t.photo_folder_id
          AND p.role = substring(to_jsonb(OLD) ->> 'object_key' FROM '/samples/([a-z][a-z0-9_]*)\.webp$')
        WHERE v.id = OLD.template_version_id
      ) INTO covered;
    END IF;
    IF covered THEN
      RETURN OLD;
    END IF;
  END IF;
  version_ids := CASE TG_OP
    WHEN 'INSERT' THEN ARRAY[NEW.template_version_id]
    WHEN 'DELETE' THEN ARRAY[OLD.template_version_id]
    ELSE ARRAY[OLD.template_version_id, NEW.template_version_id]
  END;
  FOR parent_status IN
    SELECT status FROM public.template_versions WHERE id = ANY(version_ids) ORDER BY id FOR UPDATE
  LOOP
    IF parent_status IN ('PUBLISHED', 'RETIRED') THEN
      RAISE EXCEPTION 'Published template content is immutable' USING ERRCODE = '23514';
    END IF;
  END LOOP;
  RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
END
$fn$;

CREATE TRIGGER lock_image_version BEFORE INSERT OR UPDATE OR DELETE ON public.template_images
  FOR EACH ROW EXECUTE FUNCTION public.lock_photo_version();
CREATE TRIGGER lock_asset_version BEFORE INSERT OR UPDATE OR DELETE ON public.template_assets
  FOR EACH ROW EXECUTE FUNCTION public.lock_photo_version();

-- Object key of a version's catalog thumbnail: the folder photo for image_<thumbnail_slot>, else the version's own
-- image. Used by the admin lists, the public catalog and the cart.
CREATE FUNCTION public.version_thumbnail_key(version_id uuid) RETURNS text
LANGUAGE sql STABLE SET search_path = ''
AS $fn$
  SELECT coalesce(
    (SELECT p.object_key FROM public.template_versions v
       JOIN public.templates t ON t.id = v.template_id
       JOIN public.photo_folder_items p ON p.folder_id = t.photo_folder_id AND p.role = 'image_' || v.thumbnail_slot
     WHERE v.id = version_id),
    (SELECT i.object_key FROM public.template_versions v
       JOIN public.template_images i ON i.template_version_id = v.id AND i.slot = v.thumbnail_slot AND i.bucket = 'template-images'
     WHERE v.id = version_id))
$fn$;
REVOKE ALL ON FUNCTION public.version_thumbnail_key(uuid) FROM PUBLIC, anon, authenticated;
