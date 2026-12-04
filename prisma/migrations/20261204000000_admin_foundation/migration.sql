BEGIN;
SET LOCAL search_path = public;

-- CreateSchema
CREATE SCHEMA IF NOT EXISTS "public";

-- CreateEnum
CREATE TYPE "ProfileRole" AS ENUM ('USER', 'SUPER_ADMIN');

-- CreateEnum
CREATE TYPE "ProfileStatus" AS ENUM ('ACTIVE', 'SUSPENDED');

-- CreateEnum
CREATE TYPE "TemplateStatus" AS ENUM ('DRAFT', 'PUBLISHED', 'ARCHIVED', 'REMOVED');

-- CreateEnum
CREATE TYPE "VersionStatus" AS ENUM ('DRAFT', 'VALIDATING', 'READY', 'PUBLISHED', 'FAILED', 'RETIRED');

-- CreateEnum
CREATE TYPE "SectionType" AS ENUM ('COVER', 'COUPLE', 'EVENT', 'COUNTDOWN', 'GALLERY', 'LOCATION', 'STORY', 'CLOSING', 'CUSTOM');

-- CreateEnum
CREATE TYPE "UploadStatus" AS ENUM ('OPEN', 'FINALIZING', 'COMPLETED', 'FAILED', 'EXPIRED');

-- CreateEnum
CREATE TYPE "StorageJobStatus" AS ENUM ('PENDING', 'RUNNING', 'COMPLETED', 'FAILED');

-- CreateTable
CREATE TABLE "profiles" (
    "id" UUID NOT NULL,
    "full_name" TEXT NOT NULL,
    "email" TEXT NOT NULL,
    "avatar_url" TEXT,
    "role" "ProfileRole" NOT NULL DEFAULT 'USER',
    "status" "ProfileStatus" NOT NULL DEFAULT 'ACTIVE',
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "profiles_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "categories" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "name" TEXT NOT NULL,
    "slug" TEXT NOT NULL,
    "description" TEXT,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "sort_order" INTEGER NOT NULL DEFAULT 0,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "categories_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "templates" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "category_id" UUID NOT NULL,
    "created_by" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "slug" TEXT NOT NULL,
    "description" TEXT NOT NULL,
    "current_version_id" UUID,
    "status" "TemplateStatus" NOT NULL DEFAULT 'DRAFT',
    "published_at" TIMESTAMPTZ(6),
    "archived_at" TIMESTAMPTZ(6),
    "removed_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "templates_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "template_versions" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "template_id" UUID NOT NULL,
    "version" INTEGER NOT NULL,
    "css_key" TEXT,
    "manifest_key" TEXT,
    "manifest" JSONB,
    "thumbnail_slot" SMALLINT,
    "checksum" TEXT,
    "release_notes" TEXT,
    "status" "VersionStatus" NOT NULL DEFAULT 'DRAFT',
    "created_by" UUID NOT NULL,
    "published_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "template_versions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "template_sections" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "template_version_id" UUID NOT NULL,
    "section_key" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "section_type" "SectionType" NOT NULL,
    "html_key" TEXT NOT NULL,
    "sort_order" INTEGER NOT NULL,
    "is_required" BOOLEAN NOT NULL DEFAULT false,
    "is_enabled" BOOLEAN NOT NULL DEFAULT true,
    "checksum" TEXT,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "template_sections_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "template_images" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "template_version_id" UUID NOT NULL,
    "slot" SMALLINT NOT NULL,
    "name" TEXT NOT NULL,
    "bucket" TEXT NOT NULL,
    "object_key" TEXT NOT NULL,
    "mime_type" TEXT NOT NULL,
    "file_size" BIGINT NOT NULL,
    "width" INTEGER NOT NULL,
    "height" INTEGER NOT NULL,
    "checksum" TEXT NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "template_images_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "template_assets" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "template_version_id" UUID NOT NULL,
    "bucket" TEXT NOT NULL,
    "object_key" TEXT NOT NULL,
    "asset_type" TEXT NOT NULL,
    "mime_type" TEXT NOT NULL,
    "file_size" BIGINT NOT NULL,
    "checksum" TEXT NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "template_assets_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "bundles" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "name" TEXT NOT NULL,
    "slug" TEXT NOT NULL,
    "description" TEXT NOT NULL,
    "price" BIGINT NOT NULL,
    "duration_days" INTEGER NOT NULL,
    "activation_window_days" INTEGER NOT NULL,
    "max_photos" INTEGER NOT NULL,
    "max_music_size" BIGINT NOT NULL,
    "extension_price" BIGINT,
    "extension_enabled" BOOLEAN NOT NULL DEFAULT false,
    "features" JSONB NOT NULL,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "bundles_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "template_bundles" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "template_id" UUID NOT NULL,
    "bundle_id" UUID NOT NULL,
    "price_override" BIGINT,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "template_bundles_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "featured_collection" (
    "position" SMALLINT NOT NULL,
    "template_id" UUID NOT NULL,
    "updated_by" UUID NOT NULL,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "featured_collection_pkey" PRIMARY KEY ("position")
);

-- CreateTable
CREATE TABLE "featured_collection_state" (
    "singleton" BOOLEAN NOT NULL DEFAULT true,
    "active" BOOLEAN NOT NULL DEFAULT false,
    "revision" BIGINT NOT NULL DEFAULT 0,

    CONSTRAINT "featured_collection_state_pkey" PRIMARY KEY ("singleton")
);

-- CreateTable
CREATE TABLE "upload_sessions" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "template_version_id" UUID NOT NULL,
    "actor_id" UUID NOT NULL,
    "status" "UploadStatus" NOT NULL DEFAULT 'OPEN',
    "expires_at" TIMESTAMPTZ(6) NOT NULL,
    "idempotency_key" TEXT NOT NULL,
    "planned_objects" JSONB NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "upload_sessions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "storage_jobs" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "job_type" TEXT NOT NULL,
    "bucket" TEXT NOT NULL,
    "object_key" TEXT NOT NULL,
    "status" "StorageJobStatus" NOT NULL DEFAULT 'PENDING',
    "retry_count" INTEGER NOT NULL DEFAULT 0,
    "next_attempt_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "last_error" TEXT,
    "completed_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "storage_jobs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "audit_logs" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "actor_id" UUID NOT NULL,
    "action" TEXT NOT NULL,
    "resource_type" TEXT NOT NULL,
    "resource_id" TEXT NOT NULL,
    "previous_values" JSONB,
    "new_values" JSONB,
    "reason" TEXT,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "audit_logs_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "categories_slug_key" ON "categories"("slug");

-- CreateIndex
CREATE UNIQUE INDEX "templates_slug_key" ON "templates"("slug");

-- CreateIndex
CREATE INDEX "templates_status_category_id_idx" ON "templates"("status", "category_id");

-- CreateIndex
CREATE INDEX "templates_category_id_idx" ON "templates"("category_id");

-- CreateIndex
CREATE INDEX "templates_created_by_idx" ON "templates"("created_by");

-- CreateIndex
CREATE UNIQUE INDEX "templates_id_current_version_id_key" ON "templates"("id", "current_version_id");

-- CreateIndex
CREATE INDEX "template_versions_template_id_status_idx" ON "template_versions"("template_id", "status");

-- CreateIndex
CREATE INDEX "template_versions_created_by_idx" ON "template_versions"("created_by");

-- CreateIndex
CREATE UNIQUE INDEX "template_versions_template_id_version_key" ON "template_versions"("template_id", "version");

-- CreateIndex
CREATE UNIQUE INDEX "template_versions_template_id_id_key" ON "template_versions"("template_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "template_versions_id_thumbnail_slot_key" ON "template_versions"("id", "thumbnail_slot");

-- CreateIndex
CREATE UNIQUE INDEX "template_sections_template_version_id_section_key_key" ON "template_sections"("template_version_id", "section_key");

-- CreateIndex

-- CreateIndex
CREATE UNIQUE INDEX "template_images_template_version_id_slot_key" ON "template_images"("template_version_id", "slot");

-- CreateIndex
CREATE UNIQUE INDEX "template_images_bucket_object_key_key" ON "template_images"("bucket", "object_key");

-- CreateIndex
CREATE UNIQUE INDEX "template_assets_template_version_id_bucket_object_key_key" ON "template_assets"("template_version_id", "bucket", "object_key");

-- CreateIndex
CREATE UNIQUE INDEX "bundles_slug_key" ON "bundles"("slug");

-- CreateIndex
CREATE INDEX "template_bundles_bundle_id_idx" ON "template_bundles"("bundle_id");

-- CreateIndex
CREATE UNIQUE INDEX "template_bundles_template_id_bundle_id_key" ON "template_bundles"("template_id", "bundle_id");

-- CreateIndex
CREATE UNIQUE INDEX "featured_collection_template_id_key" ON "featured_collection"("template_id");

-- CreateIndex
CREATE INDEX "featured_collection_updated_by_idx" ON "featured_collection"("updated_by");

-- CreateIndex
CREATE INDEX "upload_sessions_template_version_id_idx" ON "upload_sessions"("template_version_id");

-- CreateIndex
CREATE INDEX "upload_sessions_status_expires_at_idx" ON "upload_sessions"("status", "expires_at");

-- CreateIndex
CREATE UNIQUE INDEX "upload_sessions_actor_id_idempotency_key_key" ON "upload_sessions"("actor_id", "idempotency_key");

-- CreateIndex
CREATE INDEX "storage_jobs_status_next_attempt_at_idx" ON "storage_jobs"("status", "next_attempt_at");

-- CreateIndex
CREATE INDEX "audit_logs_actor_id_created_at_idx" ON "audit_logs"("actor_id", "created_at");

-- CreateIndex
CREATE INDEX "audit_logs_created_at_idx" ON "audit_logs"("created_at");

-- AddForeignKey
ALTER TABLE "templates" ADD CONSTRAINT "templates_category_id_fkey" FOREIGN KEY ("category_id") REFERENCES "categories"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "templates" ADD CONSTRAINT "templates_created_by_fkey" FOREIGN KEY ("created_by") REFERENCES "profiles"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "templates" ADD CONSTRAINT "templates_id_current_version_id_fkey" FOREIGN KEY ("id", "current_version_id") REFERENCES "template_versions"("template_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "template_versions" ADD CONSTRAINT "template_versions_template_id_fkey" FOREIGN KEY ("template_id") REFERENCES "templates"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "template_versions" ADD CONSTRAINT "template_versions_created_by_fkey" FOREIGN KEY ("created_by") REFERENCES "profiles"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "template_versions" ADD CONSTRAINT "template_versions_id_thumbnail_slot_fkey" FOREIGN KEY ("id", "thumbnail_slot") REFERENCES "template_images"("template_version_id", "slot") ON DELETE NO ACTION ON UPDATE NO ACTION DEFERRABLE INITIALLY DEFERRED;

-- AddForeignKey
ALTER TABLE "template_sections" ADD CONSTRAINT "template_sections_template_version_id_fkey" FOREIGN KEY ("template_version_id") REFERENCES "template_versions"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "template_images" ADD CONSTRAINT "template_images_template_version_id_fkey" FOREIGN KEY ("template_version_id") REFERENCES "template_versions"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "template_assets" ADD CONSTRAINT "template_assets_template_version_id_fkey" FOREIGN KEY ("template_version_id") REFERENCES "template_versions"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "template_bundles" ADD CONSTRAINT "template_bundles_template_id_fkey" FOREIGN KEY ("template_id") REFERENCES "templates"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "template_bundles" ADD CONSTRAINT "template_bundles_bundle_id_fkey" FOREIGN KEY ("bundle_id") REFERENCES "bundles"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "featured_collection" ADD CONSTRAINT "featured_collection_template_id_fkey" FOREIGN KEY ("template_id") REFERENCES "templates"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "featured_collection" ADD CONSTRAINT "featured_collection_updated_by_fkey" FOREIGN KEY ("updated_by") REFERENCES "profiles"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "upload_sessions" ADD CONSTRAINT "upload_sessions_template_version_id_fkey" FOREIGN KEY ("template_version_id") REFERENCES "template_versions"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "upload_sessions" ADD CONSTRAINT "upload_sessions_actor_id_fkey" FOREIGN KEY ("actor_id") REFERENCES "profiles"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "audit_logs" ADD CONSTRAINT "audit_logs_actor_id_fkey" FOREIGN KEY ("actor_id") REFERENCES "profiles"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Cross-schema integrity, deferrable ordering, and constraints Prisma does not represent.
ALTER TABLE public.profiles ADD CONSTRAINT profiles_auth_user_fkey
  FOREIGN KEY (id) REFERENCES auth.users(id) ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE public.categories ADD CONSTRAINT categories_sort_order_check CHECK (sort_order >= 0);
ALTER TABLE public.template_versions
  ADD CONSTRAINT template_versions_version_check CHECK (version >= 1),
  ADD CONSTRAINT template_versions_thumbnail_slot_check CHECK (thumbnail_slot BETWEEN 1 AND 3),
  ADD CONSTRAINT template_versions_manifest_object_check CHECK (jsonb_typeof(manifest) = 'object');
ALTER TABLE public.template_sections
  ADD CONSTRAINT template_sections_sort_order_check CHECK (sort_order >= 1),
  ADD CONSTRAINT template_sections_required_enabled_check CHECK (NOT is_required OR is_enabled),
  ADD CONSTRAINT template_sections_template_version_id_sort_order_key
    UNIQUE (template_version_id, sort_order) DEFERRABLE INITIALLY IMMEDIATE;
ALTER TABLE public.template_images
  ADD CONSTRAINT template_images_slot_check CHECK (slot BETWEEN 1 AND 3),
  ADD CONSTRAINT template_images_metadata_check CHECK (
    mime_type IN ('image/webp', 'image/png', 'image/jpeg') AND file_size > 0 AND width > 0 AND height > 0
  );
ALTER TABLE public.template_assets ADD CONSTRAINT template_assets_metadata_check
  CHECK (asset_type = 'FONT' AND mime_type = 'font/woff2' AND file_size > 0);
ALTER TABLE public.bundles ADD CONSTRAINT bundles_limits_check CHECK (
  price >= 0 AND duration_days > 0 AND activation_window_days >= 0
  AND max_photos >= 0 AND max_music_size >= 0 AND extension_price >= 0
);
ALTER TABLE public.template_bundles ADD CONSTRAINT template_bundles_price_check CHECK (price_override >= 0);
ALTER TABLE public.featured_collection ADD CONSTRAINT featured_collection_position_check CHECK (position BETWEEN 1 AND 7);
ALTER TABLE public.featured_collection_state ADD CONSTRAINT featured_collection_singleton_check CHECK (singleton);
INSERT INTO public.featured_collection_state (singleton) VALUES (true);
ALTER TABLE public.upload_sessions ADD CONSTRAINT upload_sessions_expiry_check CHECK (expires_at > created_at);
ALTER TABLE public.storage_jobs ADD CONSTRAINT storage_jobs_retry_check CHECK (retry_count >= 0);
CREATE UNIQUE INDEX storage_jobs_active_object_key
  ON public.storage_jobs (job_type, bucket, object_key)
  WHERE status IN ('PENDING', 'RUNNING');

CREATE FUNCTION public.enforce_version_lifecycle() RETURNS trigger
LANGUAGE plpgsql SET search_path = ''
AS $fn$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.status <> 'DRAFT' THEN
      RAISE EXCEPTION 'A new template version must be a draft' USING ERRCODE = '23514';
    END IF;
    RETURN NEW;
  END IF;
  IF TG_OP = 'DELETE' THEN
    IF OLD.status IN ('PUBLISHED', 'RETIRED') THEN
      RAISE EXCEPTION 'Published template versions are immutable' USING ERRCODE = '23514';
    END IF;
    RETURN OLD;
  END IF;
  IF OLD.status IN ('PUBLISHED', 'RETIRED') THEN
    IF OLD.status = 'PUBLISHED' AND NEW.status = 'RETIRED'
      AND (to_jsonb(NEW) - 'status' - 'updated_at') = (to_jsonb(OLD) - 'status' - 'updated_at') THEN
      RETURN NEW;
    END IF;
    RAISE EXCEPTION 'Published template versions are immutable' USING ERRCODE = '23514';
  END IF;
  IF OLD.status <> NEW.status AND NOT (
    (OLD.status = 'DRAFT' AND NEW.status = 'VALIDATING')
    OR (OLD.status = 'VALIDATING' AND NEW.status IN ('READY', 'FAILED'))
    OR (OLD.status = 'FAILED' AND NEW.status = 'DRAFT')
    OR (OLD.status = 'READY' AND NEW.status IN ('DRAFT', 'PUBLISHED'))
  ) THEN
    RAISE EXCEPTION 'Invalid template version transition' USING ERRCODE = '23514';
  END IF;
  IF NEW.status = 'PUBLISHED' AND (
    NEW.published_at IS NULL OR NEW.thumbnail_slot IS NULL
    OR nullif(NEW.css_key, '') IS NULL OR nullif(NEW.manifest_key, '') IS NULL
    OR NEW.manifest IS NULL OR nullif(NEW.checksum, '') IS NULL
  ) THEN
    RAISE EXCEPTION 'Published version metadata is incomplete' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END
$fn$;
CREATE TRIGGER enforce_version_lifecycle BEFORE INSERT OR UPDATE OR DELETE ON public.template_versions
  FOR EACH ROW EXECUTE FUNCTION public.enforce_version_lifecycle();

CREATE FUNCTION public.lock_editable_version() RETURNS trigger
LANGUAGE plpgsql SET search_path = ''
AS $fn$
DECLARE
  version_ids uuid[];
  parent_status public."VersionStatus";
BEGIN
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
CREATE TRIGGER lock_section_version BEFORE INSERT OR UPDATE OR DELETE ON public.template_sections
  FOR EACH ROW EXECUTE FUNCTION public.lock_editable_version();
CREATE TRIGGER lock_image_version BEFORE INSERT OR UPDATE OR DELETE ON public.template_images
  FOR EACH ROW EXECUTE FUNCTION public.lock_editable_version();
CREATE TRIGGER lock_asset_version BEFORE INSERT OR UPDATE OR DELETE ON public.template_assets
  FOR EACH ROW EXECUTE FUNCTION public.lock_editable_version();

CREATE FUNCTION public.guard_upload_session() RETURNS trigger
LANGUAGE plpgsql SET search_path = ''
AS $fn$
DECLARE
  parent_status public."VersionStatus";
BEGIN
  IF TG_OP = 'UPDATE' AND (NEW.template_version_id, NEW.actor_id, NEW.idempotency_key) IS DISTINCT FROM
                           (OLD.template_version_id, OLD.actor_id, OLD.idempotency_key) THEN
    RAISE EXCEPTION 'Upload session identity is immutable' USING ERRCODE = '23514';
  END IF;
  SELECT status INTO parent_status FROM public.template_versions
    WHERE id = NEW.template_version_id FOR UPDATE;
  IF parent_status IS DISTINCT FROM 'DRAFT'::public."VersionStatus" AND (
    TG_OP = 'INSERT' OR NEW.planned_objects IS DISTINCT FROM OLD.planned_objects
    OR NEW.expires_at IS DISTINCT FROM OLD.expires_at OR NEW.status = 'OPEN'
  ) THEN
    RAISE EXCEPTION 'Uploads can only be opened or edited for a draft version' USING ERRCODE = '23514';
  END IF;
  IF TG_OP = 'INSERT' AND NEW.status <> 'OPEN' THEN
    RAISE EXCEPTION 'A new upload session must be open' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END
$fn$;
CREATE TRIGGER guard_upload_session BEFORE INSERT OR UPDATE ON public.upload_sessions
  FOR EACH ROW EXECUTE FUNCTION public.guard_upload_session();

CREATE FUNCTION public.check_published_pointer() RETURNS trigger
LANGUAGE plpgsql SET search_path = ''
AS $fn$
DECLARE
  target_template uuid;
BEGIN
  IF TG_TABLE_NAME = 'templates' THEN
    target_template := NEW.id;
  ELSE
    target_template := NEW.template_id;
  END IF;
  IF EXISTS (
    SELECT 1 FROM public.templates t
    LEFT JOIN public.template_versions v ON v.id = t.current_version_id
    WHERE t.id = target_template AND t.status = 'PUBLISHED' AND v.status IS DISTINCT FROM 'PUBLISHED'
  ) THEN
    RAISE EXCEPTION 'Published templates require a published current version' USING ERRCODE = '23514';
  END IF;
  RETURN NULL;
END
$fn$;
CREATE CONSTRAINT TRIGGER check_template_pointer
  AFTER INSERT OR UPDATE OF status, current_version_id ON public.templates
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public.check_published_pointer();
CREATE CONSTRAINT TRIGGER check_version_pointer
  AFTER UPDATE OF status ON public.template_versions
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public.check_published_pointer();

CREATE FUNCTION public.lock_featured_collection() RETURNS trigger
LANGUAGE plpgsql SET search_path = ''
AS $fn$
BEGIN
  UPDATE public.featured_collection_state SET revision = revision + 1 WHERE singleton;
  RETURN NULL;
END
$fn$;
CREATE TRIGGER lock_featured_rows BEFORE INSERT OR UPDATE OR DELETE ON public.featured_collection
  FOR EACH STATEMENT EXECUTE FUNCTION public.lock_featured_collection();
CREATE TRIGGER lock_featured_template_status BEFORE UPDATE OF status, current_version_id OR DELETE ON public.templates
  FOR EACH STATEMENT EXECUTE FUNCTION public.lock_featured_collection();

CREATE TRIGGER lock_current_version_status BEFORE UPDATE OF status ON public.template_versions
  FOR EACH STATEMENT EXECUTE FUNCTION public.lock_featured_collection();

CREATE FUNCTION public.guard_featured_state() RETURNS trigger
LANGUAGE plpgsql SET search_path = ''
AS $fn$
BEGIN
  IF TG_OP = 'DELETE' OR (OLD.active AND NOT NEW.active) THEN
    RAISE EXCEPTION 'The featured collection cannot be deactivated' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END
$fn$;
CREATE TRIGGER guard_featured_state BEFORE UPDATE OR DELETE ON public.featured_collection_state
  FOR EACH ROW EXECUTE FUNCTION public.guard_featured_state();

CREATE FUNCTION public.check_featured_collection() RETURNS trigger
LANGUAGE plpgsql SET search_path = ''
AS $fn$
BEGIN
  IF EXISTS (SELECT 1 FROM public.featured_collection_state WHERE active) THEN
    IF (SELECT count(*) FROM public.featured_collection) <> 7 OR EXISTS (
      SELECT 1 FROM public.featured_collection f
      JOIN public.templates t ON t.id = f.template_id WHERE t.status <> 'PUBLISHED'
    ) THEN
      RAISE EXCEPTION 'The featured collection requires seven distinct published templates' USING ERRCODE = '23514';
    END IF;
  ELSIF EXISTS (SELECT 1 FROM public.featured_collection) THEN
    RAISE EXCEPTION 'Activate the collection with all seven templates in one transaction' USING ERRCODE = '23514';
  END IF;
  RETURN NULL;
END
$fn$;
CREATE CONSTRAINT TRIGGER check_featured_rows AFTER INSERT OR UPDATE OR DELETE ON public.featured_collection
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public.check_featured_collection();
CREATE CONSTRAINT TRIGGER check_featured_status AFTER UPDATE OF status OR DELETE ON public.templates
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public.check_featured_collection();
CREATE CONSTRAINT TRIGGER check_featured_activation AFTER UPDATE OF active ON public.featured_collection_state
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public.check_featured_collection();

CREATE FUNCTION public.require_database_admin(actor uuid) RETURNS void
LANGUAGE plpgsql SET search_path = ''
AS $fn$
BEGIN
  PERFORM 1 FROM public.profiles WHERE id = actor AND role = 'SUPER_ADMIN' AND status = 'ACTIVE' FOR SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'An active administrator is required' USING ERRCODE = '42501';
  END IF;
END
$fn$;

CREATE FUNCTION public.create_template_draft(
  actor uuid, category uuid, template_name text, template_slug text, template_description text
) RETURNS TABLE (template_id uuid, version_id uuid)
LANGUAGE plpgsql SET search_path = ''
AS $fn$
DECLARE
  new_template uuid;
  new_version uuid;
BEGIN
  PERFORM public.require_database_admin(actor);
  PERFORM 1 FROM public.categories WHERE id = category AND is_active FOR SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'An active category is required' USING ERRCODE = '23514';
  END IF;
  IF nullif(btrim(template_name), '') IS NULL
    OR template_slug IS NULL OR template_slug !~ '^[a-z0-9]+(-[a-z0-9]+)*$' THEN
    RAISE EXCEPTION 'A name and a well-formed slug are required' USING ERRCODE = '23514';
  END IF;
  INSERT INTO public.templates (category_id, created_by, name, slug, description)
    VALUES (category, actor, btrim(template_name), template_slug, template_description)
    RETURNING id INTO new_template;
  INSERT INTO public.template_versions (template_id, version, created_by)
    VALUES (new_template, 1, actor) RETURNING id INTO new_version;
  INSERT INTO public.audit_logs (actor_id, action, resource_type, resource_id, new_values)
    VALUES (actor, 'CREATE_DRAFT', 'template', new_template::text, jsonb_build_object('versionId', new_version));
  RETURN QUERY SELECT new_template, new_version;
END
$fn$;

CREATE FUNCTION public.reorder_template_sections(actor uuid, target_version uuid, section_ids uuid[]) RETURNS void
LANGUAGE plpgsql SET search_path = ''
AS $fn$
DECLARE
  old_order uuid[];
  requested_count integer;
BEGIN
  PERFORM public.require_database_admin(actor);
  PERFORM 1 FROM public.template_versions WHERE id = target_version AND status = 'DRAFT' FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Section ordering requires a draft version' USING ERRCODE = '23514';
  END IF;
  SELECT coalesce(array_agg(id ORDER BY sort_order), ARRAY[]::uuid[])
    INTO old_order FROM public.template_sections WHERE template_version_id = target_version;
  requested_count := cardinality(section_ids);
  IF requested_count IS DISTINCT FROM cardinality(old_order)
    OR (SELECT count(DISTINCT id) FROM unnest(section_ids) AS id) <> requested_count
    OR NOT old_order @> section_ids THEN
    RAISE EXCEPTION 'Supply every section of the draft exactly once' USING ERRCODE = '23514';
  END IF;
  IF old_order = section_ids THEN RETURN; END IF;

  SET CONSTRAINTS public.template_sections_template_version_id_sort_order_key DEFERRED;
  UPDATE public.template_sections section
    SET sort_order = desired.position::integer, updated_at = statement_timestamp()
    FROM unnest(section_ids) WITH ORDINALITY AS desired(id, position)
    WHERE section.id = desired.id AND section.template_version_id = target_version;
  SET CONSTRAINTS public.template_sections_template_version_id_sort_order_key IMMEDIATE;

  INSERT INTO public.audit_logs (actor_id, action, resource_type, resource_id, previous_values, new_values)
    VALUES (actor, 'REORDER_SECTIONS', 'template_version', target_version::text, to_jsonb(old_order), to_jsonb(section_ids));
END
$fn$;

CREATE FUNCTION public.replace_featured_collection(ids uuid[], actor uuid) RETURNS void
LANGUAGE plpgsql SET search_path = ''
AS $fn$
DECLARE
  previous_ids uuid[];
BEGIN
  IF cardinality(ids) IS DISTINCT FROM 7 OR (SELECT count(DISTINCT id) FROM unnest(ids) AS id) <> 7 THEN
    RAISE EXCEPTION 'Seven distinct template IDs are required' USING ERRCODE = '23514';
  END IF;
  PERFORM public.require_database_admin(actor);
  UPDATE public.featured_collection_state SET active = true, revision = revision + 1 WHERE singleton;
  SELECT array_agg(template_id ORDER BY position) INTO previous_ids FROM public.featured_collection;
  IF previous_ids = ids THEN RETURN; END IF;
  IF (SELECT count(*) FROM public.templates WHERE id = ANY(ids) AND status = 'PUBLISHED') <> 7 THEN
    RAISE EXCEPTION 'Only published templates can be featured' USING ERRCODE = '23514';
  END IF;
  DELETE FROM public.featured_collection;
  INSERT INTO public.featured_collection (position, template_id, updated_by)
    SELECT position::smallint, id, actor FROM unnest(ids) WITH ORDINALITY AS item(id, position);
  INSERT INTO public.audit_logs (actor_id, action, resource_type, resource_id, previous_values, new_values)
    VALUES (actor, 'REPLACE_FEATURED', 'featured_collection', '1', to_jsonb(previous_ids), to_jsonb(ids));
END
$fn$;

CREATE FUNCTION public.reject_protected_change() RETURNS trigger
LANGUAGE plpgsql SET search_path = ''
AS $fn$
BEGIN
  RAISE EXCEPTION 'Operation forbidden on %', TG_TABLE_NAME USING ERRCODE = '23514';
END
$fn$;
CREATE TRIGGER audit_logs_append_only BEFORE UPDATE OR DELETE OR TRUNCATE ON public.audit_logs
  FOR EACH STATEMENT EXECUTE FUNCTION public.reject_protected_change();
DO $triggers$
DECLARE
  relation_name text;
BEGIN
  FOREACH relation_name IN ARRAY ARRAY[
    'templates', 'template_versions', 'template_sections', 'template_images', 'template_assets',
    'featured_collection', 'featured_collection_state'
  ] LOOP
    EXECUTE format('CREATE TRIGGER prevent_truncate BEFORE TRUNCATE ON public.%I
      FOR EACH STATEMENT EXECUTE FUNCTION public.reject_protected_change()', relation_name);
  END LOOP;
END
$triggers$;

DO $security$
DECLARE
  relation_name text;
  procedure_name regprocedure;
BEGIN
  FOREACH relation_name IN ARRAY ARRAY[
    'profiles', 'categories', 'templates', 'template_versions', 'template_sections',
    'template_images', 'template_assets', 'bundles', 'template_bundles', 'featured_collection',
    'featured_collection_state', 'upload_sessions', 'storage_jobs', 'audit_logs'
  ] LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', relation_name);
    EXECUTE format('REVOKE ALL ON TABLE public.%I FROM PUBLIC, anon, authenticated', relation_name);
  END LOOP;
  FOR procedure_name IN
    SELECT p.oid::regprocedure FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public' AND p.proname IN (
      'enforce_version_lifecycle', 'lock_editable_version', 'guard_upload_session', 'check_published_pointer',
      'lock_featured_collection', 'guard_featured_state', 'check_featured_collection',
      'replace_featured_collection', 'reject_protected_change', 'require_database_admin', 'create_template_draft', 'reorder_template_sections'
    )
  LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon, authenticated', procedure_name);
  END LOOP;
END
$security$;

GRANT SELECT ON TABLE public.profiles TO authenticated;
CREATE POLICY read_own_profile ON public.profiles FOR SELECT TO authenticated USING (id = (SELECT auth.uid()));

CREATE VIEW public.published_catalog WITH (security_barrier = true) AS
  SELECT t.id, t.slug, t.name, t.description, c.slug AS category_slug, v.id AS version_id, t.published_at
  FROM public.templates t
  JOIN public.categories c ON c.id = t.category_id
  JOIN public.template_versions v ON v.template_id = t.id AND v.id = t.current_version_id
  WHERE t.status = 'PUBLISHED' AND v.status = 'PUBLISHED';
CREATE VIEW public.featured_catalog WITH (security_barrier = true) AS
  SELECT f.position, c.*
  FROM public.featured_collection f
  JOIN public.published_catalog c ON c.id = f.template_id
  WHERE EXISTS (SELECT 1 FROM public.featured_collection_state WHERE active);
REVOKE ALL ON TABLE public.published_catalog, public.featured_catalog FROM PUBLIC, anon, authenticated;
GRANT SELECT ON TABLE public.published_catalog, public.featured_catalog TO anon, authenticated;

COMMIT;
