BEGIN;
SET LOCAL search_path = public;

-- Assisted Order PRD v1.4 (stage 2b): an admin fills in and uploads media for the invitation of a WhatsApp order,
-- through the same verified upload pipeline and limits as the customer editor.
-- Customer media keys are {ownerId}/{invitationId}/photos|music/{fileId} and the renderer only signs keys of that
-- shape. A guest invitation has no account, so its owner segment is the order contact (one contact per order); an
-- invitation with an account keeps the account id. The contact is never an account and never signs in.

-- Owner segment of media keys for an invitation: the account, otherwise the contact of its WhatsApp order.
CREATE FUNCTION public.invitation_media_owner(invitation uuid) RETURNS uuid
LANGUAGE sql STABLE SET search_path = ''
AS $fn$
  SELECT coalesce(i.user_id, m.contact_id)
  FROM public.invitations i LEFT JOIN public.manual_orders m ON m.order_id = i.initial_order_id
  WHERE i.id = invitation
$fn$;

CREATE OR REPLACE FUNCTION public.guard_invitation_media() RETURNS trigger
LANGUAGE plpgsql SET search_path = ''
AS $fn$
DECLARE
  target public.invitations%ROWTYPE;
  purchase public.orders%ROWTYPE;
  owner uuid;
  used integer;
BEGIN
  IF TG_OP = 'UPDATE' THEN
    RAISE EXCEPTION 'Invitation media rows are immutable' USING ERRCODE = '23514';
  END IF;
  SELECT * INTO target FROM public.invitations WHERE id = NEW.invitation_id FOR UPDATE;
  IF target.status NOT IN ('DRAFT', 'ACTIVE') OR target.deleted_at IS NOT NULL THEN
    RAISE EXCEPTION 'Media can only be added to an editable invitation' USING ERRCODE = '23514';
  END IF;
  owner := public.invitation_media_owner(target.id);
  IF owner IS NULL OR NEW.object_key NOT LIKE owner::text || '/' || target.id::text || '/%' THEN
    RAISE EXCEPTION 'Media key must belong to the invitation owner' USING ERRCODE = '23514';
  END IF;
  SELECT * INTO purchase FROM public.orders WHERE id = target.initial_order_id;
  SELECT count(*) INTO used FROM public.invitation_media WHERE invitation_id = NEW.invitation_id AND media_type = NEW.media_type;
  IF NEW.media_type = 'PHOTO' AND used >= purchase.max_photos_snapshot THEN
    RAISE EXCEPTION 'Photo limit of % reached for this invitation', purchase.max_photos_snapshot USING ERRCODE = '23514';
  END IF;
  IF NEW.media_type = 'MUSIC' AND (used >= 1 OR NEW.file_size > purchase.max_music_size_snapshot) THEN
    RAISE EXCEPTION 'Music is limited to one file within the purchased size' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END
$fn$;

-- Upload reservations are made either by the owning customer (user_id) or by an admin for a WhatsApp order
-- (admin_id), never both.
ALTER TABLE public.customer_media_uploads ALTER COLUMN user_id DROP NOT NULL;
ALTER TABLE public.customer_media_uploads ADD COLUMN admin_id uuid;
ALTER TABLE public.customer_media_uploads
  ADD CONSTRAINT customer_media_uploads_admin_id_fkey FOREIGN KEY (admin_id) REFERENCES public.profiles(id) ON DELETE RESTRICT,
  ADD CONSTRAINT customer_media_uploads_uploader_check CHECK ((user_id IS NULL) <> (admin_id IS NULL)),
  DROP CONSTRAINT customer_media_uploads_key_check,
  ADD CONSTRAINT customer_media_uploads_key_check CHECK (
    object_key LIKE '%/' || invitation_id::text || '/%'
    AND (user_id IS NULL OR object_key LIKE user_id::text || '/' || invitation_id::text || '/%')
    AND staging_key LIKE 'customer/' || id::text || '/%');

CREATE OR REPLACE FUNCTION public.guard_customer_media_upload() RETURNS trigger
LANGUAGE plpgsql SET search_path = ''
AS $fn$
DECLARE
  target public.invitations%ROWTYPE;
  purchase public.orders%ROWTYPE;
  used integer;
BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF (NEW.invitation_id, NEW.user_id, NEW.admin_id, NEW.slot_key, NEW.media_type, NEW.object_key, NEW.staging_key, NEW.replace_media_id, NEW.declared_size)
       IS DISTINCT FROM (OLD.invitation_id, OLD.user_id, OLD.admin_id, OLD.slot_key, OLD.media_type, OLD.object_key, OLD.staging_key, OLD.replace_media_id, OLD.declared_size) THEN
      RAISE EXCEPTION 'Upload reservations are immutable' USING ERRCODE = '23514';
    END IF;
    IF OLD.status <> 'PENDING' AND NEW.status <> OLD.status THEN
      RAISE EXCEPTION 'Closed upload reservations are final' USING ERRCODE = '23514';
    END IF;
    RETURN NEW;
  END IF;
  -- Same lock as guard_invitation_media: the invitation row serializes quota checks.
  SELECT * INTO target FROM public.invitations WHERE id = NEW.invitation_id FOR UPDATE;
  IF NEW.admin_id IS NULL THEN
    IF target.user_id IS DISTINCT FROM NEW.user_id THEN
      RAISE EXCEPTION 'Upload must belong to the invitation owner' USING ERRCODE = '23514';
    END IF;
  ELSE
    PERFORM 1 FROM public.profiles WHERE id = NEW.admin_id AND role = 'SUPER_ADMIN' AND status = 'ACTIVE';
    IF NOT FOUND THEN RAISE EXCEPTION 'Admin privileges required' USING ERRCODE = '42501'; END IF;
    PERFORM 1 FROM public.manual_orders WHERE order_id = target.initial_order_id;
    IF NOT FOUND THEN RAISE EXCEPTION 'Admins upload media only for WhatsApp orders' USING ERRCODE = '23514'; END IF;
    IF NEW.object_key NOT LIKE public.invitation_media_owner(target.id)::text || '/' || target.id::text || '/%' THEN
      RAISE EXCEPTION 'Media key must belong to the invitation owner' USING ERRCODE = '23514';
    END IF;
  END IF;
  IF target.status NOT IN ('DRAFT', 'ACTIVE') OR target.deleted_at IS NOT NULL THEN
    RAISE EXCEPTION 'Media can only be added to an editable invitation' USING ERRCODE = '23514';
  END IF;
  IF NEW.status <> 'PENDING' OR NEW.expires_at <= clock_timestamp() THEN
    RAISE EXCEPTION 'A new upload reservation must be pending' USING ERRCODE = '23514';
  END IF;
  SELECT * INTO purchase FROM public.orders WHERE id = target.initial_order_id;
  IF NEW.media_type = 'MUSIC' AND NEW.declared_size > purchase.max_music_size_snapshot THEN
    RAISE EXCEPTION 'Music is limited to one file within the purchased size' USING ERRCODE = '23514';
  END IF;
  IF NEW.replace_media_id IS NOT NULL THEN
    PERFORM 1 FROM public.invitation_media WHERE id = NEW.replace_media_id AND invitation_id = NEW.invitation_id
      AND media_type = NEW.media_type;
    IF NOT FOUND THEN RAISE EXCEPTION 'Replaced media must belong to the invitation' USING ERRCODE = '23514'; END IF;
    RETURN NEW;
  END IF;
  SELECT (SELECT count(*) FROM public.invitation_media m WHERE m.invitation_id = NEW.invitation_id AND m.media_type = NEW.media_type)
       + (SELECT count(*) FROM public.customer_media_uploads u WHERE u.invitation_id = NEW.invitation_id
           AND u.media_type = NEW.media_type AND u.status = 'PENDING' AND u.replace_media_id IS NULL AND u.expires_at > clock_timestamp())
    INTO used;
  IF NEW.media_type = 'PHOTO' AND used >= purchase.max_photos_snapshot THEN
    RAISE EXCEPTION 'Photo limit of % reached for this invitation', purchase.max_photos_snapshot USING ERRCODE = '23514';
  END IF;
  IF NEW.media_type = 'MUSIC' AND used >= 1 THEN
    RAISE EXCEPTION 'Music is limited to one file within the purchased size' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END
$fn$;

DO $security$
DECLARE
  procedure_name regprocedure;
BEGIN
  FOR procedure_name IN
    SELECT p.oid::regprocedure FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public' AND p.proname IN ('invitation_media_owner', 'guard_invitation_media', 'guard_customer_media_upload')
  LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon, authenticated', procedure_name);
  END LOOP;
END
$security$;

COMMIT;
